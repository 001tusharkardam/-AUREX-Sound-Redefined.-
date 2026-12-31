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
let cachedClientConfig = { apiKey: '', visitorData: '', clientVersion: '', expiresAt: 0 };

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
    }
    return picked;
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, status: 'NETWORK_ERROR', reason: err?.message || 'Timeout' };
  }
}
