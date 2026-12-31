import { sendJson, setCorsHeaders } from '../lib/authHelpers.js';
import {
  browseYtCollection,
  getYtNextRadio,
  getYtSuggestions,
  resolveYtStreamInfo,
  searchYtMusic
} from '../lib/ytMusic.js';
import { YTM_IOS_USER_AGENT } from '../../src/services/ytmParser.js';

const MAX_VERCEL_STREAM_CHUNK = 2 * 1024 * 1024; // 2 MB cap per range response (safe below Vercel 4.5 MB limit)

function getQueryParam(req, name) {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    return url.searchParams.get(name) || '';
  } catch {
    return '';
  }
}

async function handleStreamProxy(req, res) {
  const videoId = getQueryParam(req, 'videoId');
  const quality = getQueryParam(req, 'quality') || '320kbps';
  const info = await resolveYtStreamInfo(videoId, quality);

  if (!info.ok || !info.url) {
    return sendJson(res, 502, {
      ok: false,
      fallback: 'iframe',
      status: info.status || 'UNAVAILABLE',
      reason: info.reason || 'Direct stream unavailable on this host'
    });
  }

  const totalLen = Number(info.contentLength) || 0;
  const incomingRange = req.headers?.range || '';
  let upstreamRange = '';

  if (incomingRange) {
    const m = /bytes=(\d+)-(\d*)/i.exec(incomingRange);
    if (m) {
      const start = Number(m[1]);
      const requestedEnd = m[2] ? Number(m[2]) : (start + MAX_VERCEL_STREAM_CHUNK - 1);
      const maxAllowedEnd = start + MAX_VERCEL_STREAM_CHUNK - 1;
      const boundedEnd = totalLen > 0
        ? Math.min(requestedEnd, maxAllowedEnd, totalLen - 1)
        : Math.min(requestedEnd, maxAllowedEnd);
      if (boundedEnd >= start) {
        upstreamRange = `bytes=${start}-${boundedEnd}`;
      }
    }
  } else if (totalLen > MAX_VERCEL_STREAM_CHUNK) {
    upstreamRange = `bytes=0-${MAX_VERCEL_STREAM_CHUNK - 1}`;
  }

  const upstreamHeaders = {
    'User-Agent': YTM_IOS_USER_AGENT
  };
  if (upstreamRange) {
    upstreamHeaders.Range = upstreamRange;
  }

  const upstreamResp = await fetch(info.url, { headers: upstreamHeaders });
  if (!upstreamResp.ok && upstreamResp.status !== 206) {
    return sendJson(res, 502, {
      ok: false,
      fallback: 'iframe',
      status: `UPSTREAM_${upstreamResp.status}`
    });
  }

  const buf = Buffer.from(await upstreamResp.arrayBuffer());
  res.statusCode = upstreamResp.status === 206 ? 206 : 200;
  res.setHeader('Content-Type', upstreamResp.headers.get('content-type') || info.mimeType || 'audio/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Length', String(buf.length));
  res.setHeader('Cache-Control', 'public, max-age=1800');
  const cr = upstreamResp.headers.get('content-range');
  if (cr) {
    res.setHeader('Content-Range', cr);
  }
  res.end(buf);
}

export async function handleYtAction(action, req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    if (action === 'search' && req.method === 'GET') {
      const q = getQueryParam(req, 'q');
      const type = getQueryParam(req, 'type') || 'all';
      const result = await searchYtMusic(q, type);
      return sendJson(res, 200, result);
    }

    if (action === 'suggest' && req.method === 'GET') {
      const q = getQueryParam(req, 'q');
      const suggestions = await getYtSuggestions(q);
      return sendJson(res, 200, { suggestions });
    }

    if (action === 'next' && req.method === 'GET') {
      const videoId = getQueryParam(req, 'videoId');
      const tracks = await getYtNextRadio(videoId);
      return sendJson(res, 200, { tracks });
    }

    if (action === 'browse' && req.method === 'GET') {
      const id = getQueryParam(req, 'id');
      const title = getQueryParam(req, 'title') || 'Playlist';
      const data = await browseYtCollection(id, title);
      return sendJson(res, 200, data);
    }

    if (action === 'resolve' && req.method === 'GET') {
      const videoId = getQueryParam(req, 'videoId');
      const quality = getQueryParam(req, 'quality') || '320kbps';
      const info = await resolveYtStreamInfo(videoId, quality);
      if (!info.ok) {
        return sendJson(res, 200, {
          ok: false,
          fallback: 'iframe',
          status: info.status,
          reason: info.reason
        });
      }
      return sendJson(res, 200, {
        ok: true,
        streamUrl: `/api/yt/stream?videoId=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`,
        mimeType: info.mimeType,
        bitrate: info.bitrate,
        durationSeconds: info.durationSeconds
      });
    }

    if (action === 'stream' && req.method === 'GET') {
      return await handleStreamProxy(req, res);
    }

    return sendJson(res, 405, { error: `Method ${req.method} not allowed for ${action}` });
  } catch (err) {
    console.error(`YT handler error (${action}):`, err);
    return sendJson(res, 500, { error: err?.message || 'Internal server error' });
  }
}
