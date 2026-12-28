import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const ALLOWED_ORIGINS = [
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

export function sanitizeUser(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    name: doc.name || 'Music Lover',
    email: doc.email,
    verified: Boolean(doc.verified),
    createdAt: doc.createdAt || null,
    likedTracks: Array.isArray(doc.likedTracks) ? doc.likedTracks : [],
    userPlaylists: Array.isArray(doc.userPlaylists) ? doc.userPlaylists : []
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
