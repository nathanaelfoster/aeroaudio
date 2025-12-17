// server/src/index.js

// 1) Load .env FIRST (and point to the right path)
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

// 2) Now it's safe to read env vars
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3000';
const PORT = process.env.PORT || 3001;
console.log('[ENV] SPOTIFY_REDIRECT_URI:', process.env.SPOTIFY_REDIRECT_URI);
console.log('[ENV] FRONTEND_ORIGIN:', FRONTEND_ORIGIN);

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
// calling imports
const { authRouter, requireAuth } = require('./auth');
const { getRecommendations, createPlaylist } = require('./spotify');
const { fetchWeather } = require('./weather');

const app = express();

app.use((req, res, next) => {
  if (req.hostname === 'localhost') {
    const to = `http://127.0.0.1:${PORT}${req.originalUrl}`;
    return res.redirect(to);
  }
  next();
});

// CORS + basics
app.use(cors({ origin: FRONTEND_ORIGIN, credentials: true }));
app.use(cookieParser());

// --- Weather (public) ---
// GET /weather?lat=43.6532&lon=-79.3832
app.get('/weather', async (req, res) => {
  try {
    const lat = Number.parseFloat(req.query.lat);
    const lon = Number.parseFloat(req.query.lon);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res.status(400).json({ error: 'missing_or_invalid_lat_lon' });
    }

    const wx = await fetchWeather(lat, lon);
    return res.json(wx); // your compact { temp_c, precip_mm, ... }
  } catch (e) {
    console.error('GET /weather failed:', {
      message: e.message,
      status: e.statusCode || e.response?.status,
      upstream: e.upstream || e.response?.data,
      stack: e.stack,
    });
    const status = e.statusCode || e.response?.status || 500;
    return res.status(status).json({ error: 'failed_weather', details: e.message });
  }
});

app.use(express.json());

// Simple request logger (no extra deps)
app.use((req, _res, next) => {
  console.log(`[REQ] ${req.method} ${req.originalUrl}`);
  next();
});

app.get('/health', (_req, res) => res.json({ ok: true }));

// Auth routes
app.use('/auth', authRouter);

// --- Recommendations ---
app.get('/recommendations', requireAuth, async (req, res) => {
  try {
    const lat = Number.parseFloat(req.query.lat);
    const lon = Number.parseFloat(req.query.lon);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res.status(400).json({ error: 'missing_or_invalid_lat_lon' });
    }
    if (!req.userTokens?.access_token) {
      return res.status(401).json({ error: 'missing_access_token' });
    }

    const data = await getRecommendations(req.userTokens, { lat, lon });
    return res.json(data);
  } catch (e) {
    console.error('GET /recommendations failed:', {
      message: e.message,
      status: e.statusCode || e.response?.status,
      upstream: e.upstream || e.response?.data,
      stack: e.stack,
    });
    const status = e.statusCode || e.response?.status || 500;
    return res.status(status).json({
      error: 'failed_recommendations',
      details: e.upstream || e.message
    });
  }
});

// --- Create playlist ---
app.post('/playlist/create', requireAuth, async (req, res) => {
  try {
    if (!req.userTokens?.access_token) {
      return res.status(401).json({ error: 'missing_access_token' });
    }

    const { name = 'AeroAudio', tracks = [] } = req.body;

    if (!Array.isArray(tracks)) {
      return res.status(400).json({ error: 'tracks_must_be_array' });
    }

    const out = await createPlaylist(req.userTokens, name, tracks);
    return res.json(out);
  } catch (e) {
    const status = e?.response?.status;
    const data = e?.response?.data;
    console.error('[ERR] POST /playlist/create failed', {
      message: e?.message,
      status,
      data,
      stack: e?.stack,
    });
    if (status === 400) return res.status(400).json({ error: 'upstream_400', details: data });
    if (status === 401) return res.status(401).json({ error: 'upstream_401', details: data });
    return res.status(500).json({ error: 'failed_create_playlist' });
  }
});

app.listen(PORT, () => console.log(`Server running → http://localhost:${PORT}`));
