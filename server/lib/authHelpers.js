import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const ALLOWED_ORIGINS = [
  'https://aurex-sound.vercel.app',
  'https://flipkart-music.vercel.app',
  'https://localhost',
  'http://localhost',
  'capacitor://localhost'
];

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function generateNumericOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

export function getJwtSecret() {
  const explicit = String(process.env.JWT_SECRET || '').trim();
  if (explicit) return explicit;
  const mongo = String(process.env.MONGODB_URI || '').trim();
  if (mongo) {
    return crypto.createHash('sha256').update(`aurex-jwt:${mongo}`).digest('hex');
  }
  return '';
}

export function hashOtp(email, purpose, otp) {
  const secret = getJwtSecret() || 'aurex-otp-key';
  return crypto
    .createHmac('sha256', secret)
    .update(`${purpose}:${email}:${String(otp || '').trim()}`)
    .digest('hex');
}

export function verifyOtpHash(email, purpose, otp, expectedHex) {
  if (!otp || !expectedHex) return false;
  const actualHex = hashOtp(email, purpose, otp);
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function hashPassword(password) {
  return bcrypt.hash(String(password), 10);
}

export async function verifyPassword(password, hash) {
  if (!password || !hash) return false;
  return bcrypt.compare(String(password), String(hash));
}

export function signAuthToken(user) {
  const secret = getJwtSecret();
  if (!secret) {
    throw new Error('Server JWT secret is not configured');
  }
  return jwt.sign(
    {
      sub: String(user._id),
      email: user.email
    },
    secret,
    { expiresIn: '30d' }
  );
}

export function verifyAuthToken(token) {
  const secret = getJwtSecret();
  if (!secret || !token) return null;
  try {
    return jwt.verify(token, secret);
  } catch {
    return null;
  }
}

export function extractBearerToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (typeof authHeader !== 'string') return '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

export function sanitizeTrack(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const durationMs = Number(raw.durationMs);
  return {
    id: String(raw.id).slice(0, 120),
    youtubeId: raw.youtubeId ? String(raw.youtubeId).slice(0, 40) : '',
    trackId: raw.trackId ? String(raw.trackId).slice(0, 80) : '',
    title: String(raw.title || 'Unknown Track').slice(0, 200),
    artist: String(raw.artist || 'Unknown Artist').slice(0, 200),
    album: String(raw.album || '').slice(0, 200),
    artwork: String(raw.artwork || '').slice(0, 500),
    audioUrl: String(raw.audioUrl || '').slice(0, 1600),
    maxBitrate: String(raw.maxBitrate || '320kbps').slice(0, 20),
    duration: String(raw.duration || '').slice(0, 20),
    durationMs: Number.isFinite(durationMs) && durationMs > 0 ? Math.floor(durationMs) : 0,
    source: String(raw.source || '').slice(0, 40),
    isFullLength: Boolean(raw.isFullLength),
    hasLyrics: Boolean(raw.hasLyrics)
  };
}

export function sanitizeTrackList(list, maxItems = 100) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const clean = sanitizeTrack(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizePlaylists(list, maxPlaylists = 100) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const pl of list) {
    if (!pl || typeof pl !== 'object' || !pl.id) continue;
    const id = String(pl.id).slice(0, 120);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(pl.name || pl.title || 'Playlist').slice(0, 120),
      description: String(pl.description || '').slice(0, 300),
      createdAt: Number(pl.createdAt) || Date.now(),
      songs: sanitizeTrackList(pl.songs, 200)
    });
    if (out.length >= maxPlaylists) break;
  }
  return out;
}

export function sanitizeLastSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const track = sanitizeTrack(raw.track);
  if (!track) return null;
  const queue = sanitizeTrackList(raw.queue, 25);
  const maxIdx = Math.max(0, queue.length - 1);
  const rawIdx = Number(raw.currentIndex);
  const currentIndex = Number.isFinite(rawIdx) ? Math.max(0, Math.min(Math.floor(rawIdx), maxIdx)) : 0;
  const repeatMode = raw.repeatMode === 'one' || raw.repeatMode === 'all' ? raw.repeatMode : 'off';
  const curTime = Number(raw.currentTime);
  const dur = Number(raw.duration);

  return {
    track,
    currentTime: Number.isFinite(curTime) && curTime >= 0 ? Math.round(curTime * 10) / 10 : 0,
    duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 210,
    queue,
    currentIndex,
    queueSource: String(raw.queueSource || 'Up Next').slice(0, 120),
    isPlaylistQueue: Boolean(raw.isPlaylistQueue),
    isShuffle: Boolean(raw.isShuffle),
    repeatMode,
    updatedAt: Number(raw.updatedAt) || Date.now()
  };
}

export function sanitizeAudioSettings(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const quality = ['320kbps', '160kbps', '96kbps'].includes(raw.quality) ? raw.quality : '320kbps';
  const volNum = Number(raw.volume);
  const volume = Number.isFinite(volNum) ? Math.max(0, Math.min(1, Math.round(volNum * 100) / 100)) : 0.85;
  const fx = raw.audioFx && typeof raw.audioFx === 'object' ? raw.audioFx : null;
  const bands = Array.isArray(fx?.bands)
    ? fx.bands.slice(0, 5).map((v) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(-12, Math.min(12, Math.round(n * 2) / 2)) : 0;
      })
    : [0, 0, 0, 0, 0];
  while (bands.length < 5) bands.push(0);
  const bassRaw = Number(fx?.bassBoost);

  return {
    quality,
    volume,
    audioFx: {
      eqEnabled: Boolean(fx?.eqEnabled),
      preset: String(fx?.preset || 'flat').slice(0, 32),
      bands,
      bassBoost: Number.isFinite(bassRaw) ? Math.max(0, Math.min(100, Math.round(bassRaw))) : 0,
      loudnessNorm: Boolean(fx?.loudnessNorm)
    }
  };
}

export function sanitizeUser(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    name: doc.name || 'Music Lover',
    email: doc.email,
    verified: Boolean(doc.verified),
    createdAt: doc.createdAt || null,
    syncVersion: Number.isFinite(Number(doc.syncVersion)) ? Number(doc.syncVersion) : 0,
    libraryUpdatedAt: doc.libraryUpdatedAt || null,
    likedTracks: Array.isArray(doc.likedTracks) ? doc.likedTracks : [],
    userPlaylists: Array.isArray(doc.userPlaylists) ? doc.userPlaylists : [],
    history: Array.isArray(doc.history) ? doc.history : [],
    lastSession: doc.lastSession || null,
    audioSettings: doc.audioSettings || null
  };
}

export function setCorsHeaders(req, res) {
  const origin = req.headers?.origin || '';
  const isAllowed =
    ALLOWED_ORIGINS.includes(origin) ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);

  res.setHeader('Access-Control-Allow-Origin', isAllowed && origin ? origin : '*');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
}

export function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
