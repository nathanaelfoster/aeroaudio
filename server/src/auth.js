// server/src/auth.js
const isProd = process.env.NODE_ENV === 'production';
const express = require('express');
const axios = require('axios');

const authRouter = express.Router();

const scopes = [
  'user-read-email',
  'user-read-private',
  'user-top-read',
  'playlist-modify-private',
  'playlist-modify-public'
].join(' ');


// --- /auth/login: redirect to Spotify consent ---
authRouter.get('/login', (req, res) => {
  const { SPOTIFY_CLIENT_ID, SPOTIFY_REDIRECT_URI } = process.env;
  if (!SPOTIFY_CLIENT_ID || !SPOTIFY_REDIRECT_URI) {
    return res.status(500).json({ error: 'missing_env', need: ['SPOTIFY_CLIENT_ID','SPOTIFY_REDIRECT_URI'] });
  }

  const state = Math.random().toString(36).slice(2);

  // Store state in a cookie so a server restart doesn’t break the flow
  res.cookie('oauth_state', state, {
    httpOnly: true,
    sameSite: 'lax',   // good for http://localhost cross-port
    secure: false,     // true only in prod over HTTPS
    path: '/',
    maxAge: 10 * 60 * 1000
  });

  const url = new URL('https://accounts.spotify.com/authorize');
  url.searchParams.set('client_id', SPOTIFY_CLIENT_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', SPOTIFY_REDIRECT_URI);
  url.searchParams.set('scope', scopes);
  url.searchParams.set('state', state);
  url.searchParams.set('show_dialog', 'true');

  console.log('[AUTH /login] state set in cookie:', state);
  res.redirect(url.toString());
});



// --- /auth/callback: exchange code → tokens (dev page prints them) ---
authRouter.get('/callback', async (req, res) => {
  try {
    const { code, state } = req.query;
    const cookieState = req.cookies?.oauth_state;

    if (!state || !cookieState || state !== cookieState) {
      console.error('[AUTH /callback] state mismatch', { state, cookieState });
      return res.status(400).send('Bad state');
    }
    // clear the one-time state cookie
    res.clearCookie('oauth_state', { path: '/' });

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
      client_id: process.env.SPOTIFY_CLIENT_ID,
      client_secret: process.env.SPOTIFY_CLIENT_SECRET
    }).toString();

    const tokenRes = await axios.post(
      'https://accounts.spotify.com/api/token',
      body,
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 }
    );

    const { access_token, refresh_token, expires_in } = tokenRes.data;
    console.log('[AUTH /callback] tokens received', { hasAccess: !!access_token, hasRefresh: !!refresh_token });

    const isProd = process.env.NODE_ENV === 'production';
    const cookieBase = { httpOnly: true, sameSite: 'lax', secure: isProd, path: '/' };
    res.cookie('access_token', access_token, { ...cookieBase, maxAge: (expires_in || 3600) * 1000 });
    res.cookie('refresh_token', refresh_token, { ...cookieBase, maxAge: 30 * 24 * 3600 * 1000 });

    const to = process.env.FRONTEND_ORIGIN || 'http://localhost:3000';
    console.log('[AUTH /callback] cookies set, redirecting →', to);
    return res.redirect(to);
  } catch (e) {
    console.error('[AUTH /callback] error', e.response?.data || e.message);
    return res.status(500).send('Callback error');
  }
});

// --- helper: refresh using a refresh_token ---
async function refreshAccessToken(refresh_token) {
  const r = await axios.post(
    'https://accounts.spotify.com/api/token',
    null,
    {
      params: {
        grant_type: 'refresh_token',
        refresh_token,
        client_id: process.env.SPOTIFY_CLIENT_ID,
        client_secret: process.env.SPOTIFY_CLIENT_SECRET
      },
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 10000
    }
  );
  return {
    access_token: r.data.access_token,
    refresh_token: r.data.refresh_token || refresh_token,
    expires_in: r.data.expires_in,
    token_type: r.data.token_type
  };
}

/**
 * Middleware: pulls tokens from Bearer/x-access-token/cookies.
 * If only a refresh token is present, refreshes and sets headers.
 * Sets req.userTokens = { access_token, refresh_token }.
 */
async function requireAuth(req, res, next) {
  try {
    const authz = req.headers['authorization'];
    const fromBearer = authz?.startsWith('Bearer ')
      ? authz.slice('Bearer '.length).trim()
      : null;
    const fromHeader = req.headers['x-access-token'];
    const fromCookie = req.cookies?.access_token;
    let access_token = fromBearer || fromHeader || fromCookie;

    const headerRefresh = req.headers['x-refresh-token'];
    const cookieRefresh = req.cookies?.refresh_token;
    let refresh_token = headerRefresh || cookieRefresh;

    if (!access_token && refresh_token) {
      try {
        const refreshed = await refreshAccessToken(refresh_token);
        access_token = refreshed.access_token;
        refresh_token = refreshed.refresh_token;
        res.set('x-access-token', access_token);
        res.set('x-refresh-token', refresh_token);
        // persist refreshed tokens to cookies so the browser has them next time
        const isProd = process.env.NODE_ENV === 'production';
        const cookieBase = { httpOnly: true, sameSite: 'lax', secure: isProd, path: '/' };
        res.cookie('access_token', access_token, { ...cookieBase, maxAge: (refreshed.expires_in || 3600) * 1000 });
        res.cookie('refresh_token', refresh_token, { ...cookieBase, maxAge: 30 * 24 * 3600 * 1000 });
        // still expose in headers for XHR tooling if you want
        res.set('x-access-token', access_token);
        res.set('x-refresh-token', refresh_token);

      } catch (e) {
        console.error('[requireAuth] refresh failed:', e.response?.data || e.message);
        return res.status(401).json({ error: 'token_refresh_failed' });
      }
    }

    if (!access_token) {
      return res.status(401).json({ error: 'unauthorized_missing_token' });
    }

    req.userTokens = { access_token, refresh_token };
    next();
  } catch (e) {
    console.error('[requireAuth] error:', e.message);
    res.status(500).json({ error: 'auth_middleware_error' });
  }
}

authRouter.get('/me', (req, res) => {
  res.json({
    ok: true,
    hasAccess: Boolean(req.cookies?.access_token),
    hasRefresh: Boolean(req.cookies?.refresh_token)
  });
});

// Public: are we connected? (checks cookies only)
authRouter.get('/status', (req, res) => {
  res.json({
    connected: Boolean(req.cookies?.refresh_token || req.cookies?.access_token)
  });
});

// Protected: prove tokens work + get display name
const axios2 = require('axios');
authRouter.get('/whoami', requireAuth, async (req, res) => {
  const api = axios2.create({
    baseURL: 'https://api.spotify.com/v1',
    headers: { Authorization: `Bearer ${req.userTokens.access_token}` }
  });
  const me = await api.get('/me').then(r => r.data);
  res.json({ connected: true, name: me.display_name || me.id });
});

// start temp
authRouter.get('/test-set', (req, res) => {
  res.cookie('access_token', 'TEST123', {
    httpOnly: true, sameSite: 'lax', secure: false, path: '/', maxAge: 10 * 60 * 1000
  });
  res.cookie('refresh_token', 'TEST_REFRESH', {
    httpOnly: true, sameSite: 'lax', secure: false, path: '/', maxAge: 30 * 24 * 3600 * 1000
  });
  res.send('set');
});

authRouter.get('/test-read', (req, res) => {
  res.json({
    cookieHeader: req.headers.cookie || null,
    hasAccess: Boolean(req.cookies?.access_token),
    hasRefresh: Boolean(req.cookies?.refresh_token)
  });
});
// end temp 


authRouter.get('/health', (_req, res) => res.json({ ok: true, auth: true }));

module.exports = { authRouter, requireAuth };
