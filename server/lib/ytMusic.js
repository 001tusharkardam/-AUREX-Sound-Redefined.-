import CryptoJS from 'crypto-js';
import {
  YTM_WEB_REMIX_CLIENT,
  YTM_IOS_CLIENT,
  YTM_IOS_USER_AGENT,
  YTM_WEB_USER_AGENT,
  YTM_SEARCH_PARAMS,
  parseYtmSearchResponses,
  parseYtmTypedTab,
  parseYtmSuggestions,
  parseYtmNextQueue,
  parseYtmBrowseTracks,
  extractYtmConfigFromHtml,
  pickBestYtmAudioFormat
} from '../../src/services/ytmParser.js';

const CACHE_TTL_SEARCH_MS = 2 * 60 * 1000;
const CACHE_TTL_CONFIG_MS = 25 * 60 * 1000;
const CACHE_TTL_STREAM_MS = 3 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;

const searchCache = new Map();
const suggestCache = new Map();
const nextCache = new Map();
const streamCache = new Map();
const saavnMatchCache = new Map();
let cachedClientConfig = { apiKey: '', visitorData: '', clientVersion: '', expiresAt: 0 };
let ytPlayerGatedUntil = 0;

function setBoundedCache(map, key, value, ttlMs) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function getFreshCache(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

const YTM_HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent': YTM_WEB_USER_AGENT,
  Origin: 'https://music.youtube.com',
  Referer: 'https://music.youtube.com/',
  'Accept-Language': 'en-US,en;q=0.9'
};

async function postYtmJson(endpoint, body, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const cfg = cachedClientConfig;
  const activeVersion = cfg.clientVersion || body?.context?.client?.clientVersion || YTM_WEB_REMIX_CLIENT.clientVersion;
  const headers = {
    ...YTM_HEADERS,
    'X-YouTube-Client-Name': '67',
    'X-YouTube-Client-Version': activeVersion,
    ...(cfg.visitorData ? { 'X-Goog-Visitor-Id': cfg.visitorData } : {})
  };
  const payload = body?.context?.client
    ? {
        ...body,
        context: {
          ...body.context,
          client: {
            ...body.context.client,
            clientVersion: activeVersion,
            ...(cfg.visitorData ? { visitorData: cfg.visitorData } : {})
          }
        }
      }
    : body;
  const qs = cfg.apiKey ? `key=${encodeURIComponent(cfg.apiKey)}&prettyPrint=false` : 'prettyPrint=false';
  try {
    const res = await fetch(`https://music.youtube.com/youtubei/v1/${endpoint}?${qs}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function getYtmClientConfig() {
  if (cachedClientConfig.apiKey && Date.now() < cachedClientConfig.expiresAt) {
    return cachedClientConfig;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch('https://music.youtube.com/', {
      headers: { 'User-Agent': YTM_WEB_USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: controller.signal
    });
    clearTimeout(timer);
    const html = await res.text();
    const cfg = extractYtmConfigFromHtml(html);
    if (cfg.apiKey) {
      cachedClientConfig = {
        apiKey: cfg.apiKey,
        visitorData: cfg.visitorData,
        clientVersion: cfg.clientVersion,
        expiresAt: Date.now() + CACHE_TTL_CONFIG_MS
      };
    }
    return cachedClientConfig;
  } catch {
    clearTimeout(timer);
    return cachedClientConfig;
  }
}

export async function searchYtMusic(query, type = 'all') {
  const clean = String(query || '').trim();
  const cleanType = ['songs', 'videos', 'albums', 'artists', 'playlists'].includes(type) ? type : 'all';
  if (!clean) {
    return { topResult: null, songs: [], albums: [], artists: [], playlists: [] };
  }
  const cacheKey = `${clean.toLowerCase()}::${cleanType}`;
  const cached = getFreshCache(searchCache, cacheKey);
  if (cached) return cached;

  if (!cachedClientConfig.apiKey || Date.now() >= cachedClientConfig.expiresAt) {
    getYtmClientConfig().catch(() => {});
  }

  let parsed;
  if (cleanType !== 'all') {
    const tabData = await postYtmJson('search', {
      context: { client: YTM_WEB_REMIX_CLIENT },
      query: clean,
      params: YTM_SEARCH_PARAMS[cleanType]
    }, 4500);
    parsed = parseYtmTypedTab(tabData, cleanType, clean);
  } else {
    const [songsData, unifiedData] = await Promise.all([
      postYtmJson('search', {
        context: { client: YTM_WEB_REMIX_CLIENT },
        query: clean,
        params: YTM_SEARCH_PARAMS.songs
      }, 4500),
      postYtmJson('search', {
        context: { client: YTM_WEB_REMIX_CLIENT },
        query: clean
      }, 4500)
    ]);
    parsed = parseYtmSearchResponses({ unifiedData, songsData, query: clean });
  }

  if (parsed.songs.length > 0 || parsed.albums.length > 0 || parsed.artists.length > 0 || parsed.playlists.length > 0) {
    setBoundedCache(searchCache, cacheKey, parsed, CACHE_TTL_SEARCH_MS);
  }
  return parsed;
}

export async function getYtSuggestions(query) {
  const clean = String(query || '').trim();
  if (!clean) return [];
  const cacheKey = clean.toLowerCase();
  const cached = getFreshCache(suggestCache, cacheKey);
  if (cached) return cached;

  const data = await postYtmJson('music/get_search_suggestions', {
    context: { client: YTM_WEB_REMIX_CLIENT },
    input: clean
  }, 2500);
  const suggestions = parseYtmSuggestions(data);
  if (suggestions.length > 0) {
    setBoundedCache(suggestCache, cacheKey, suggestions, CACHE_TTL_SEARCH_MS);
  }
  return suggestions;
}

export async function getYtNextRadio(videoId) {
  const vid = String(videoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return [];
  const cached = getFreshCache(nextCache, vid);
  if (cached) return cached;

  const data = await postYtmJson('next', {
    context: { client: YTM_WEB_REMIX_CLIENT },
    videoId: vid,
    playlistId: `RDAMVM${vid}`,
    isAudioOnly: true
  }, 4500);

  const tracks = parseYtmNextQueue(data, { youtubeId: vid });
  if (tracks.length > 0) {
    setBoundedCache(nextCache, vid, tracks, CACHE_TTL_SEARCH_MS);
  }
  return tracks;
}

export async function browseYtCollection(browseId, fallbackTitle = 'Playlist') {
  const cleanId = String(browseId || '').trim();
  if (!cleanId) return { title: fallbackTitle, artwork: '/aurex-logo.png', tracks: [] };

  const data = await postYtmJson('browse', {
    context: { client: YTM_WEB_REMIX_CLIENT },
    browseId: cleanId
  }, 5000);
  return parseYtmBrowseTracks(data, fallbackTitle);
}

export async function resolveYtStreamInfo(videoId, quality = '320kbps') {
  const vid = String(videoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) {
    return { ok: false, status: 'INVALID_ID', reason: 'Invalid YouTube videoId' };
  }

  const tier = quality === '96kbps' ? '96kbps' : 'high';
  const cacheKey = `${vid}:${tier}`;
  const cached = getFreshCache(streamCache, cacheKey);
  if (cached) return cached;

  const cfg = await getYtmClientConfig();
  const endpoint = cfg.apiKey
    ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(cfg.apiKey)}&prettyPrint=false`
    : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': YTM_IOS_USER_AGENT,
        ...(cfg.visitorData ? { 'X-Goog-Visitor-Id': cfg.visitorData } : {})
      },
      body: JSON.stringify({
        context: {
          client: {
            ...YTM_IOS_CLIENT,
            ...(cfg.visitorData ? { visitorData: cfg.visitorData } : {})
          }
        },
        videoId: vid,
        contentCheckOk: true,
        racyCheckOk: true
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, status: `HTTP_${res.status}`, reason: 'Stream resolver HTTP error' };
    }
    const data = await res.json();
    const picked = pickBestYtmAudioFormat(data, quality);
    if (picked.ok) {
      setBoundedCache(streamCache, cacheKey, picked, CACHE_TTL_STREAM_MS);
    } else if (picked.status === 'LOGIN_REQUIRED') {
      ytPlayerGatedUntil = Date.now() + 5 * 60 * 1000;
    }
    return picked;
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, status: 'NETWORK_ERROR', reason: err?.message || 'Timeout' };
  }
}

function decryptSaavnMediaUrl(encUrl, quality = '320kbps') {
  if (!encUrl) return null;
  const targetBitrate = quality === '96kbps' ? '96' : quality === '160kbps' ? '160' : '320';
  try {
    const key = CryptoJS.enc.Utf8.parse('38346591');
    const decrypted = CryptoJS.DES.decrypt(
      { ciphertext: CryptoJS.enc.Base64.parse(encUrl) },
      key,
      { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 }
    ).toString(CryptoJS.enc.Utf8);
    if (!decrypted) return null;
    return decrypted.replace(/_[0-9]+\.mp4/, `_${targetBitrate}.mp4`).replace('http://', 'https://');
  } catch {
    return null;
  }
}

function normSaavnText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreSaavnCandidates(candidates, { normTitle, artTokens, cleanAlbum, durSec }) {
  const wantWords = normTitle.split(' ').filter(Boolean);
  const spamRe = /\b(lofi|lo fi|slowed|reverb|remix|mashup|8d|cover|karaoke|instrumental|unplugged|ringtone|flip)\b/;
  const variantRe = /\b(piano|version|reprise|sad version|male version|female version|lullaby)\b/;
  const queryHasSpam = spamRe.test(normTitle);
  const queryHasVariant = variantRe.test(normTitle);

  return candidates
    .map(s => {
      const rawTitle = String(s.title || s.song || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      const rawLower = rawTitle.toLowerCase();
      const st = normSaavnText(rawTitle);
      const sAlb = normSaavnText(s.more_info?.album || s.album || '');
      const artistList = [
        ...(s.more_info?.artistMap?.primary_artists || []).map(x => x.name),
        ...(s.more_info?.artistMap?.featured_artists || []).map(x => x.name),
        ...(s.more_info?.artistMap?.artists || []).map(x => x.name),
        s.more_info?.singers || '',
        s.more_info?.music || ''
      ].filter(Boolean).join(' ');
      const sArt = normSaavnText(artistList);
      const sDur = Number(s.more_info?.duration) || 0;

      let score = 0;
      if (!st) return { s, score: -999, artHits: 0, sDur };
      if (st === normTitle) score += 160;
      else if (st.startsWith(normTitle + ' ')) score += 55 - Math.min(40, (st.length - normTitle.length));
      else if (normTitle.startsWith(st + ' ')) score += 70;
      else if (st.includes(normTitle)) score += 45;
      else {
        const matchedWords = wantWords.filter(w => st.includes(w)).length;
        if (wantWords.length > 0 && matchedWords === wantWords.length) score += 50;
        else score -= 90;
      }

      const artHits = artTokens.filter(tok => sArt.includes(tok)).length;
      if (artTokens.length > 0) {
        if (artHits > 0) score += 50 + artHits * 20;
        else score -= 75;
      }

      if (cleanAlbum && cleanAlbum !== normTitle && sAlb.includes(cleanAlbum)) {
        score += 45;
      }

      if (!queryHasSpam && spamRe.test(rawLower)) score -= 140;
      if (!queryHasVariant && variantRe.test(rawLower)) score -= 75;

      if (sDur > 0 && sDur < 65) score -= 150;
      if (durSec > 0 && sDur > 0) {
        const diff = Math.abs(durSec - sDur);
        if (diff <= 6) score += 75;
        else if (diff <= 15) score += 45;
        else if (diff <= 25) score += 15;
        else if (durSec >= 120 && diff > 25) score -= 70;
        else if (diff > 55) score -= 130;
      }

      return { s, score, artHits, sDur };
    })
    .sort((a, b) => b.score - a.score);
}

async function fetchJsonSafe(url, headers, timeoutMs = 2800) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export async function matchSaavnFullAudio({ title = '', artist = '', album = '', durationMs = 0, quality = '320kbps' }) {
  const normTitle = normSaavnText(title);
  if (!normTitle || normTitle.length < 2) return null;

  const firstArtist = normSaavnText(String(artist || '').split(/[,&]/)[0]);
  const cleanAlbum = normSaavnText(album);
  const durSec = Math.round((Number(durationMs) || 0) / 1000);
  const tier = quality === '96kbps' ? '96kbps' : quality === '160kbps' ? '160kbps' : '320kbps';
  const cacheKey = `${normTitle}::${firstArtist}::${tier}`;
  const cached = getFreshCache(saavnMatchCache, cacheKey);
  if (cached) return cached;

  const saavnHeaders = {};

  const fromMatch = /\(\s*from\s+["']?([^"')]+)["']?\s*\)/i.exec(String(title || ''));
  const movieToken = fromMatch?.[1] ? normSaavnText(fromMatch[1]) : '';

  const searchQueries = [...new Set([
    `${normTitle} ${firstArtist}`.trim(),
    movieToken ? `${normTitle} ${movieToken}`.trim() : null,
    (cleanAlbum && cleanAlbum !== normTitle) ? `${normTitle} ${cleanAlbum}`.trim() : null,
    normTitle
  ].filter(Boolean))].slice(0, 3);

  const autoResponses = await Promise.all(
    searchQueries.map(q =>
      fetchJsonSafe(
        `https://www.jiosaavn.com/api.php?__call=autocomplete.get&_format=json&_marker=0&cc=in&includeMetaTags=1&query=${encodeURIComponent(q)}`,
        saavnHeaders,
        4200
      )
    )
  );

  const pids = new Set();
  const albumIds = new Set();
  for (const data of autoResponses) {
    if (!data) continue;
    for (const s of (data.songs?.data || [])) {
      if (s?.id) pids.add(s.id);
    }
    for (const tq of (data.topquery?.data || [])) {
      if (tq?.type === 'song' && tq.id) pids.add(tq.id);
      if (tq?.type === 'album' && tq.id) albumIds.add(tq.id);
    }
    for (const a of (data.albums?.data || [])) {
      for (const p of String(a?.more_info?.song_pids || '').split(',')) {
        if (p.trim()) pids.add(p.trim());
      }
      if (a?.id) albumIds.add(a.id);
    }
  }

  const dedupMap = new Map();
  const pidList = [...pids].slice(0, 18);
  if (pidList.length > 0) {
    const det = await fetchJsonSafe(
      `https://www.jiosaavn.com/api.php?__call=song.getDetails&_format=json&_marker=0&api_version=4&ctx=web6dot0&pids=${encodeURIComponent(pidList.join(','))}`,
      saavnHeaders,
      4200
    );
    for (const s of (det?.songs || [])) {
      if (s?.id && s?.more_info?.encrypted_media_url) dedupMap.set(s.id, s);
    }
  }

  const artTokens = normSaavnText(artist).split(' ').filter(w => w.length >= 3 && !/^(various|artists?|unknown)$/.test(w));
  let ranked = scoreSaavnCandidates([...dedupMap.values()], { normTitle, artTokens, cleanAlbum, durSec });

  // Fetch album details only when direct PIDs didn't yield a strong exact match
  if ((!ranked[0] || ranked[0].score < 185) && albumIds.size > 0) {
    const alDets = await Promise.all(
      [...albumIds].slice(0, 3).map(id =>
        fetchJsonSafe(
          `https://www.jiosaavn.com/api.php?__call=content.getAlbumDetails&_format=json&_marker=0&cc=in&albumid=${encodeURIComponent(id)}`,
          saavnHeaders,
          2500
        )
      )
    );
    for (const ad of alDets) {
      for (const s of (ad?.list || [])) {
        if (s?.id && s?.more_info?.encrypted_media_url) dedupMap.set(s.id, s);
      }
    }
    ranked = scoreSaavnCandidates([...dedupMap.values()], { normTitle, artTokens, cleanAlbum, durSec });
  }

  const best = ranked[0];
  if (!best || best.score < 155 || (artTokens.length > 0 && best.artHits === 0)) {
    return null;
  }

  const streamUrl = decryptSaavnMediaUrl(best.s.more_info.encrypted_media_url, tier);
  if (!streamUrl) return null;

  const result = {
    ok: true,
    source: 'saavn',
    streamUrl,
    durationSeconds: best.sDur || durSec || 0,
    mimeType: 'audio/mp4',
    bitrate: tier === '96kbps' ? 96000 : tier === '160kbps' ? 160000 : 320000
  };
  setBoundedCache(saavnMatchCache, cacheKey, result, CACHE_TTL_STREAM_MS);
  return result;
}

export async function resolveBestPlayableAudio({
  videoId = '',
  title = '',
  artist = '',
  album = '',
  durationMs = 0,
  quality = '320kbps'
}) {
  const canTryYtDirect =
    Date.now() >= ytPlayerGatedUntil &&
    /^[a-zA-Z0-9_-]{11}$/.test(String(videoId || '').trim());

  const [ytRes, saavnRes] = await Promise.allSettled([
    canTryYtDirect ? resolveYtStreamInfo(videoId, quality) : Promise.resolve({ ok: false, status: 'SKIPPED_GATED' }),
    title ? matchSaavnFullAudio({ title, artist, album, durationMs, quality }) : Promise.resolve(null)
  ]);

  const ytInfo = ytRes.status === 'fulfilled' ? ytRes.value : { ok: false, status: 'ERROR' };
  const saavnHit = saavnRes.status === 'fulfilled' ? saavnRes.value : null;

  if (ytInfo?.ok) {
    return {
      ok: true,
      source: 'ytm',
      streamUrl: `/api/yt/stream?videoId=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`,
      mimeType: ytInfo.mimeType,
      bitrate: ytInfo.bitrate,
      durationSeconds: ytInfo.durationSeconds
    };
  }

  if (saavnHit?.ok && saavnHit.streamUrl) {
    return saavnHit;
  }

  return {
    ok: false,
    fallback: 'iframe',
    status: ytInfo?.status || 'UNAVAILABLE',
    reason: ytInfo?.reason || 'Audio stream unavailable'
  };
}
