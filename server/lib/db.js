import dns from 'node:dns';
import { MongoClient } from 'mongodb';

function cleanEnvUri(raw) {
  return String(raw || '').trim().replace(/^["']|["']$/g, '');
}

async function ensureIndexes(db) {
  try {
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    await db.collection('email_otps').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await db.collection('email_otps').createIndex({ email: 1, purpose: 1 }, { unique: true });
  } catch (err) {
    console.warn('MongoDB index setup notice:', err?.message || err);
  }
}

export function isMongoConfigured() {
  return Boolean(cleanEnvUri(process.env.MONGODB_URI));
}

async function connectMongoWithDnsFallback(uri) {
  const options = {
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000
  };
  try {
    const client = new MongoClient(uri, options);
    return await client.connect();
  } catch (err) {
    // Handle Windows router DNS resolvers that refuse _mongodb._tcp SRV queries in Node c-ares
    const msg = String(err?.message || '');
    if (err?.code === 'ECONNREFUSED' && msg.includes('querySrv')) {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      const retryClient = new MongoClient(uri, options);
      return await retryClient.connect();
    }
    throw err;
  }
}

export async function getDatabase() {
  const uri = cleanEnvUri(process.env.MONGODB_URI);
  if (!uri) {
    const err = new Error('MongoDB Atlas URI (MONGODB_URI) is not configured on the server.');
    err.code = 'MONGO_NOT_CONFIGURED';
    throw err;
  }

  if (!globalThis.__aurexMongoClientPromise) {
    globalThis.__aurexMongoClientPromise = connectMongoWithDnsFallback(uri).catch((connectErr) => {
      globalThis.__aurexMongoClientPromise = null;
      throw connectErr;
    });
  }

  const client = await globalThis.__aurexMongoClientPromise;
  const dbName = cleanEnvUri(process.env.MONGODB_DB) || 'aurex_music';
  const db = client.db(dbName);

  if (!globalThis.__aurexIndexesReadyPromise) {
    globalThis.__aurexIndexesReadyPromise = ensureIndexes(db);
  }
  await globalThis.__aurexIndexesReadyPromise;

  return db;
}
