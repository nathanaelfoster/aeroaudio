const axios = require('axios');
const SP = 'https://api.spotify.com/v1';
const { fetchWeather } = require('./weather');

// Make an auth'd axios client
function sp(tokens) {
  return axios.create({
    baseURL: SP,
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    timeout: 12000
  });
}

// ---- Helpers ----

// weather → audio targets (tweak as you like)
function mapWeatherToTargets(wx) {
  const t = wx?.temp_c ?? 20;
  const clouds = wx?.cloud_pct ?? 40;
  const precip = wx?.precip_mm ?? 0;

  let target_energy = 0.5, target_valence = 0.5, target_tempo = 110, target_danceability = 0.5;

  if (t >= 24 && clouds < 30 && precip < 0.5) {        // warm & sunny
    target_energy = 0.8; target_valence = 0.8; target_tempo = 124; target_danceability = 0.7;
  } else if (precip >= 1 || clouds > 70) {              // rainy/overcast
    target_energy = 0.35; target_valence = 0.35; target_tempo = 92; target_danceability = 0.4;
  } else if (t <= 5) {                                  // cold
    target_energy = 0.55; target_valence = 0.45; target_tempo = 105; target_danceability = 0.5;
  }

  return { target_energy, target_valence, target_tempo, target_danceability };
}

// choose seed genres based on weather (fallback to user's taste hints if you like)
function pickSeedGenres(wx) {
  const t = wx?.temp_c ?? 20;
  const clouds = wx?.cloud_pct ?? 40;
  const precip = wx?.precip_mm ?? 0;

  if (t >= 24 && clouds < 30 && precip < 0.5) return 'dance,house,pop';
  if (precip >= 1 || clouds > 70)              return 'lo-fi,ambient,indie';
  if (t <= 5)                                   return 'alt-rock,indie,acoustic';
  return 'pop,indie,hip-hop';
}

// Get the user's country (for market-aware endpoints)
async function getUserCountry(tokens) {
  const api = sp(tokens);
  try {
    const me = await api.get('/me');           // requires user-read-private (you have it)
    return me.data?.country || 'US';
  } catch {
    return 'US';
  }
}
// Get user top artists/tracks (IDs + names). Needs user-top-read; if missing, returns empty arrays.
async function getTopSeeds(tokens) {
  const api = sp(tokens);
  try {
    const [topArtists, topTracks] = await Promise.all([
      api.get('/me/top/artists', { params: { limit: 5, time_range: 'medium_term' } }),
      api.get('/me/top/tracks',  { params: { limit: 5, time_range: 'medium_term' } })
    ]);
    return {
      artistIds: (topArtists.data.items || []).map(a => a.id),
      artistNames: (topArtists.data.items || []).map(a => a.name),
      tracksText: (topTracks.data.items  || []).map(
        t => t.name + ' ' + t.artists.map(a => a.name).join(' ')
      )
    };
  } catch {
    return { artistIds: [], artistNames: [], tracksText: [] };
  }
}

// Fetch an artist's top tracks (requires a MARKET ISO code, not "from_token")
async function getArtistTopTracks(tokens, artistId, marketISO) {
  const api = sp(tokens);
  const resp = await api.get(`/artists/${artistId}/top-tracks`, { params: { market: marketISO } });
  return resp.data?.tracks || [];
}

// Simple search query builder
function buildSearchQ({ genre, artistNames = [], yearFrom = 2018, yearTo = 2025 }) {
  const parts = [];
  if (genre) parts.push(`genre:"${genre}"`);
  // keep query short: add up to two artist hints
  artistNames.slice(0, 2).forEach(n => parts.push(`artist:"${n}"`));
  parts.push(`year:${yearFrom}-${yearTo}`);
  return parts.join(' ');
}

// Shape tracks for client
function shapeTracks(tracks = []) {
  return tracks.map(t => ({
    id: t.id,
    name: t.name,
    artists: (t.artists || []).map(a => a.name),
    preview_url: t.preview_url
  }));
}

// ---- MAIN ----
async function getRecommendations(tokens, { lat, lon }) {
  if (!tokens?.access_token) {
    const err = new Error('missing_access_token');
    err.statusCode = 401;
    throw err;
  }
  const api = sp(tokens);
  const marketISO = await getUserCountry(tokens).catch(() => 'US');

  // --- WEATHER-AWARE attempt (preferred path) ---
  let wx = null, targets = null, seed_genres = 'pop,indie,hip-hop';
  try {
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      wx = await fetchWeather(lat, lon);
      targets = mapWeatherToTargets(wx);
      seed_genres = pickSeedGenres(wx);
    }
  } catch (_) {
    // weather failing shouldn't block music; fall back silently
  }

  try {
    const params = {
      limit: 24,
      seed_genres,
      market: marketISO,
      ...(targets || {})
    };
    const rec = await api.get('/recommendations', { params });
    const tracks = shapeTracks(rec.data?.tracks || []);
    if (tracks.length) return { weather: wx, targets: targets || undefined, tracks };
  } catch (e) {
    // Only swallow 404 (some apps see /recommendations disabled)
    if (e.response?.status && e.response.status !== 404) {
      const err = new Error('spotify_recommendations_failed');
      err.statusCode = e.response.status;
      err.upstream = e.response.data;
      throw err;
    }
  }

  // (optional) legacy poke — fine to keep
  try {
    const rec = await api.get('/recommendations', { params: { seed_genres: 'pop', limit: 12, market: marketISO } });
    const tracks = shapeTracks(rec.data?.tracks || []);
    if (tracks.length) return { weather: wx || undefined, tracks };
  } catch (e) {
    if (e.response?.status && e.response.status !== 404) {
      const err = new Error('spotify_recommendations_failed');
      err.statusCode = e.response.status;
      err.upstream = e.response.data;
      throw err;
    }
  }

  // 2) Fallback: user-top + artist top-tracks
  const seeds = await getTopSeeds(tokens); // ✅ only fetch seeds now

  const byArtists = [];
  for (const artistId of (seeds.artistIds || []).slice(0, 3)) {
    try {
      const top = await getArtistTopTracks(tokens, artistId, marketISO);
      byArtists.push(...top);
    } catch { /* ignore per-artist failures */ }
  }
  if (byArtists.length >= 10) {
    const seen = new Set();
    const uniq = byArtists.filter(t => (seen.has(t.id) ? false : (seen.add(t.id), true)));
    const tracks = shapeTracks(uniq).slice(0, 20);
    if (tracks.length) return { weather: wx || undefined, tracks };
  }

  // 3) Fallback: broad search (genre + light hints)
  const genreForSearch = (wx && pickSeedGenres(wx).split(',')[0]) || 'pop';
  const q = buildSearchQ({ genre: genreForSearch, artistNames: seeds.artistNames });
  const searchResp = await api.get('/search', {
    params: { q, type: 'track', limit: 20, market: marketISO }
  }).catch(e => {
    const err = new Error('spotify_search_failed');
    err.statusCode = e.response?.status || 500;
    err.upstream = e.response?.data;
    throw err;
  });

  let tracks = shapeTracks(searchResp.data?.tracks?.items || []);
  if (tracks.length) return { weather: wx || undefined, tracks };

  // 4) Final safety net: ultra-broad search
  const alt = await api.get('/search', {
    params: { q: 'year:2018-2025', type: 'track', limit: 20, market: marketISO }
  }).catch(() => ({ data: {} }));

  tracks = shapeTracks(alt.data?.tracks?.items || []);
  return { weather: wx || undefined, tracks };
}

async function createPlaylist(tokens, name, trackIds) {
  if (!tokens?.access_token) {
    const err = new Error('missing_access_token');
    err.statusCode = 401;
    throw err;
  }
  const api = sp(tokens);
  const me = await api.get('/me');
  const { data: pl } = await api.post(`/users/${encodeURIComponent(me.data.id)}/playlists`, {
    name, public: false, description: 'Made by AeroAudio'
  });
  if (Array.isArray(trackIds) && trackIds.length) {
    await api.post(`/playlists/${pl.id}/tracks`, {
      uris: trackIds.map(id => `spotify:track:${id}`)
    });
  }
  return { id: pl.id, url: pl.external_urls.spotify };
}

module.exports = { getRecommendations, createPlaylist };
