import { ObjectId } from 'mongodb';
import { getDatabase, isMongoConfigured } from '../lib/db.js';
import { isMailerConfigured, sendOtpEmail } from '../lib/mailer.js';
import {
  extractBearerToken,
  generateNumericOtp,
  hashOtp,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  readJsonBody,
  sanitizeAudioSettings,
  sanitizeLastSession,
  sanitizePlaylists,
  sanitizeTrackList,
  sanitizeUser,
  sendJson,
  setCorsHeaders,
  signAuthToken,
  verifyAuthToken,
  verifyOtpHash,
  verifyPassword
} from '../lib/authHelpers.js';

const OTP_EXPIRY_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 45 * 1000;
const MAX_OTP_ATTEMPTS = 5;

async function handleHealth(res) {
  const mongoConfigured = isMongoConfigured();
  const emailConfigured = isMailerConfigured();
  let mongoConnected = false;
  let mongoError = null;

  if (mongoConfigured) {
    try {
      const db = await getDatabase();
      await db.command({ ping: 1 });
      mongoConnected = true;
    } catch (err) {
      mongoError = err?.message || 'Unable to connect to MongoDB Atlas';
    }
  }

  return sendJson(res, 200, {
    ok: mongoConnected && emailConfigured,
    mongoConfigured,
    mongoConnected,
    emailConfigured,
    mongoError
  });
}

async function handleRequestOtp(req, res) {
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const purpose = ['signup', 'login', 'reset'].includes(body.purpose) ? body.purpose : 'signup';
  const name = String(body.name || '').trim();
  const password = String(body.password || '');

  if (!isValidEmail(email)) {
    return sendJson(res, 400, { error: 'Please enter a valid email address.' });
  }

  if (!isMongoConfigured()) {
    return sendJson(res, 503, { error: 'MongoDB Atlas is not configured yet on the backend.' });
  }
  if (!isMailerConfigured()) {
    return sendJson(res, 503, { error: 'Real Email SMTP service is not configured yet on the backend.' });
  }

  const db = await getDatabase();
  const usersCol = db.collection('users');
  const otpsCol = db.collection('email_otps');

  const existingUser = await usersCol.findOne({ email });

  if (purpose === 'signup') {
    if (existingUser && existingUser.verified) {
      return sendJson(res, 409, {
        error: 'An account with this email already exists. Please Sign In instead.'
      });
    }
    if (name.length < 2) {
      return sendJson(res, 400, { error: 'Please enter your name (at least 2 characters).' });
    }
    if (password.length < 6) {
      return sendJson(res, 400, { error: 'Password must be at least 6 characters long.' });
    }
  } else {
    if (!existingUser) {
      return sendJson(res, 404, {
        error: 'No account found with this email. Please Create Account first.'
      });
    }
  }

  const now = new Date();
  const existingOtp = await otpsCol.findOne({ email, purpose });
  if (existingOtp?.lastSentAt) {
    const elapsedMs = now.getTime() - new Date(existingOtp.lastSentAt).getTime();
    if (elapsedMs < OTP_RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsedMs) / 1000);
      return sendJson(res, 429, {
        error: `Please wait ${waitSec}s before requesting a new OTP.`,
        retryAfterSec: waitSec
      });
    }
  }

  const otp = generateNumericOtp();
  const otpHash = hashOtp(email, purpose, otp);
  const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MS);
  const pendingPasswordHash = purpose === 'signup' ? await hashPassword(password) : null;
  const recipientName = purpose === 'signup' ? name : (existingUser?.name || 'Music Lover');

  await otpsCol.updateOne(
    { email, purpose },
    {
      $set: {
        email,
        purpose,
        otpHash,
        pendingName: purpose === 'signup' ? name : existingUser?.name,
        pendingPasswordHash,
        attempts: 0,
        lastSentAt: now,
        expiresAt
      }
    },
    { upsert: true }
  );

  try {
    await sendOtpEmail({
      to: email,
      name: recipientName,
      otp,
      purpose
    });
  } catch (mailErr) {
    // Roll back OTP record so failed SMTP attempts never trigger cooldown lockouts
    await otpsCol.deleteOne({ email, purpose }).catch(() => {});
    console.error('OTP email delivery error:', mailErr);
    return sendJson(res, 502, {
      error: `Failed to send email to ${email}: ${mailErr?.message || 'SMTP error'}`
    });
  }

  return sendJson(res, 200, {
    ok: true,
    email,
    purpose,
    expiresInSec: Math.floor(OTP_EXPIRY_MS / 1000),
    cooldownSec: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000),
    message: `Verification OTP sent to ${email}. Please check your inbox (and Spam folder).`
  });
}

async function handleVerifyOtp(req, res) {
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const purpose = ['signup', 'login', 'reset'].includes(body.purpose) ? body.purpose : 'signup';
  const otp = String(body.otp || '').replace(/\s+/g, '');
  const newPassword = String(body.newPassword || '');

  if (!isValidEmail(email) || !/^\d{6}$/.test(otp)) {
    return sendJson(res, 400, { error: 'Please enter a valid 6-digit OTP code.' });
  }

  if (!isMongoConfigured()) {
    return sendJson(res, 503, { error: 'MongoDB Atlas is not configured yet on the backend.' });
  }

  if (purpose === 'reset' && newPassword.length < 6) {
    return sendJson(res, 400, { error: 'New password must be at least 6 characters long.' });
  }

  const db = await getDatabase();
  const usersCol = db.collection('users');
  const otpsCol = db.collection('email_otps');

  const record = await otpsCol.findOne({ email, purpose });
  if (!record || !record.expiresAt || new Date(record.expiresAt).getTime() <= Date.now()) {
    return sendJson(res, 400, {
      error: 'OTP expired or not found. Please request a fresh verification code.'
    });
  }

  if ((record.attempts || 0) >= MAX_OTP_ATTEMPTS) {
    await otpsCol.deleteOne({ _id: record._id });
    return sendJson(res, 429, {
      error: 'Too many invalid attempts. Please request a new OTP.'
    });
  }

  const isMatch = verifyOtpHash(email, purpose, otp, record.otpHash);
  if (!isMatch) {
    const nextAttempts = (record.attempts || 0) + 1;
    await otpsCol.updateOne({ _id: record._id }, { $set: { attempts: nextAttempts } });
    const left = Math.max(0, MAX_OTP_ATTEMPTS - nextAttempts);
    return sendJson(res, 400, {
      error: left > 0
        ? `Invalid OTP code. ${left} attempt${left === 1 ? '' : 's'} left.`
        : 'Too many invalid attempts. Please request a new OTP.'
    });
  }

  // Consume OTP immediately so it cannot be replayed
  await otpsCol.deleteOne({ _id: record._id });

  const now = new Date();

  if (purpose === 'signup') {
    const existing = await usersCol.findOne({ email });
    if (existing && existing.verified) {
      return sendJson(res, 409, { error: 'Account already exists. Please Sign In.' });
    }

    const userFields = {
      name: record.pendingName || 'Music Lover',
      email,
      passwordHash: record.pendingPasswordHash,
      verified: true,
      updatedAt: now,
      lastLoginAt: now
    };

    if (existing) {
      await usersCol.updateOne({ _id: existing._id }, { $set: userFields });
      const updated = await usersCol.findOne({ _id: existing._id });
      const token = signAuthToken(updated);
      return sendJson(res, 200, { ok: true, token, user: sanitizeUser(updated) });
    }

    const insertDoc = {
      ...userFields,
      likedTracks: [],
      userPlaylists: [],
      history: [],
      lastSession: null,
      audioSettings: null,
      syncVersion: 0,
      libraryUpdatedAt: null,
      createdAt: now
    };
    const result = await usersCol.insertOne(insertDoc);
    const created = await usersCol.findOne({ _id: result.insertedId });
    const token = signAuthToken(created);
    return sendJson(res, 201, { ok: true, token, user: sanitizeUser(created) });
  }

  const user = await usersCol.findOne({ email });
  if (!user) {
    return sendJson(res, 404, { error: 'Account not found. Please Create Account first.' });
  }

  const updateFields = {
    verified: true,
    updatedAt: now,
    lastLoginAt: now
  };
  if (purpose === 'reset') {
    updateFields.passwordHash = await hashPassword(newPassword);
  }

  await usersCol.updateOne({ _id: user._id }, { $set: updateFields });
  const freshUser = await usersCol.findOne({ _id: user._id });
  const token = signAuthToken(freshUser);
  return sendJson(res, 200, { ok: true, token, user: sanitizeUser(freshUser) });
}

async function handleLogin(req, res) {
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');

  if (!isValidEmail(email) || !password) {
    return sendJson(res, 400, { error: 'Please enter both email and password.' });
  }

  if (!isMongoConfigured()) {
    return sendJson(res, 503, { error: 'MongoDB Atlas is not configured yet on the backend.' });
  }

  const db = await getDatabase();
  const usersCol = db.collection('users');
  const user = await usersCol.findOne({ email });

  if (!user || !user.passwordHash) {
    return sendJson(res, 401, { error: 'Invalid email or password.' });
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    return sendJson(res, 401, { error: 'Invalid email or password.' });
  }

  if (!user.verified) {
    return sendJson(res, 403, {
      error: 'Email not verified yet. Please verify your email OTP.',
      code: 'EMAIL_NOT_VERIFIED'
    });
  }

  await usersCol.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  const freshUser = await usersCol.findOne({ _id: user._id });
  const token = signAuthToken(freshUser);
  return sendJson(res, 200, { ok: true, token, user: sanitizeUser(freshUser) });
}

async function handleMe(req, res) {
  const token = extractBearerToken(req);
  const payload = verifyAuthToken(token);
  if (!payload?.sub || !ObjectId.isValid(payload.sub)) {
    return sendJson(res, 401, { error: 'Unauthorized session' });
  }

  if (!isMongoConfigured()) {
    return sendJson(res, 503, { error: 'MongoDB Atlas is not configured yet on the backend.' });
  }

  const db = await getDatabase();
  const user = await db.collection('users').findOne({ _id: new ObjectId(payload.sub) });
  if (!user) {
    return sendJson(res, 401, { error: 'Account no longer exists' });
  }

  let sinceVersion = null;
  try {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const rawSince = parsedUrl.searchParams.get('sinceVersion');
    if (rawSince !== null && rawSince !== '' && Number.isFinite(Number(rawSince))) {
      sinceVersion = Number(rawSince);
    }
  } catch {
    // ignore malformed query string
  }

  const currentVersion = Number.isFinite(Number(user.syncVersion)) ? Number(user.syncVersion) : 0;
  if (sinceVersion !== null && sinceVersion === currentVersion) {
    return sendJson(res, 200, {
      ok: true,
      unchanged: true,
      syncVersion: currentVersion
    });
  }

  return sendJson(res, 200, { ok: true, unchanged: false, user: sanitizeUser(user) });
}

async function handleSync(req, res) {
  const token = extractBearerToken(req);
  const payload = verifyAuthToken(token);
  if (!payload?.sub || !ObjectId.isValid(payload.sub)) {
    return sendJson(res, 401, { error: 'Unauthorized session' });
  }

  if (!isMongoConfigured()) {
    return sendJson(res, 503, { error: 'MongoDB Atlas is not configured yet on the backend.' });
  }

  const body = await readJsonBody(req);
  const now = new Date();
  const updateSet = {
    updatedAt: now,
    libraryUpdatedAt: now
  };
  let hasChanges = false;

  if (Array.isArray(body.likedTracks)) {
    updateSet.likedTracks = sanitizeTrackList(body.likedTracks, 500);
    hasChanges = true;
  }
  if (Array.isArray(body.userPlaylists)) {
    updateSet.userPlaylists = sanitizePlaylists(body.userPlaylists, 100);
    hasChanges = true;
  }
  if (Array.isArray(body.history)) {
    updateSet.history = sanitizeTrackList(body.history, 30);
    hasChanges = true;
  }
  if ('lastSession' in body) {
    updateSet.lastSession = sanitizeLastSession(body.lastSession);
    hasChanges = true;
  }
  if (body.audioSettings && typeof body.audioSettings === 'object') {
    updateSet.audioSettings = sanitizeAudioSettings(body.audioSettings);
    hasChanges = true;
  }

  if (!hasChanges) {
    return sendJson(res, 400, { error: 'No syncable user fields provided.' });
  }

  const db = await getDatabase();
  const result = await db.collection('users').findOneAndUpdate(
    { _id: new ObjectId(payload.sub) },
    {
      $set: updateSet,
      $inc: { syncVersion: 1 }
    },
    { returnDocument: 'after' }
  );
  const updatedDoc = result?.value !== undefined ? result.value : result;
  if (!updatedDoc) {
    return sendJson(res, 404, { error: 'Account no longer exists' });
  }

  return sendJson(res, 200, {
    ok: true,
    syncVersion: Number(updatedDoc.syncVersion || 0),
    libraryUpdatedAt: updatedDoc.libraryUpdatedAt || now,
    user: sanitizeUser(updatedDoc)
  });
}

export async function handleAuthAction(action, req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    if (action === 'health' && req.method === 'GET') {
      return await handleHealth(res);
    }
    if (action === 'request-otp' && req.method === 'POST') {
      return await handleRequestOtp(req, res);
    }
    if (action === 'verify-otp' && req.method === 'POST') {
      return await handleVerifyOtp(req, res);
    }
    if (action === 'login' && req.method === 'POST') {
      return await handleLogin(req, res);
    }
    if (action === 'me' && req.method === 'GET') {
      return await handleMe(req, res);
    }
    if (action === 'sync' && req.method === 'POST') {
      return await handleSync(req, res);
    }
    return sendJson(res, 405, { error: `Method ${req.method} not allowed for ${action}` });
  } catch (err) {
    console.error(`Auth handler error (${action}):`, err);
    return sendJson(res, 500, {
      error: err?.message || 'Internal server error'
    });
  }
}
