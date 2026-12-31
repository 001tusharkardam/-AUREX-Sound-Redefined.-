import CryptoJS from 'crypto-js';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { LOCAL_CATALOG } from './localCatalog.js';
import {
  YTM_WEB_REMIX_CLIENT,
  YTM_IOS_CLIENT,
  YTM_IOS_USER_AGENT,
  YTM_WEB_USER_AGENT,
  YTM_SEARCH_PARAMS,
  parseYtmSearchResponses,
  parseYtmSuggestions,
  parseYtmNextQueue,
  parseYtmBrowseTracks,
  extractYtmConfigFromHtml,
  pickBestYtmAudioFormat
} from './ytmParser.js';

const DEFAULT_ARTWORK = '/aurex-logo.png';
const NATIVE_API_ORIGIN = 'https://aurex-sound.vercel.app';
const YTM_HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent': YTM_WEB_USER_AGENT,
  Origin: 'https://music.youtube.com',
  Referer: 'https://music.youtube.com/',
  'Accept-Language': 'en-US,en;q=0.9'
};

// In-memory LRU caches for instant repeat searches, suggestions, radio, and stream URLs
const CACHE_LIMIT = 80;
const searchResultsCache = new Map();
const suggestionsCache = new Map();
const relatedMusicCache = new Map();
const ytmStreamUrlCache = new Map();
let nativeYtmConfig = { apiKey: '', visitorData: '', expiresAt: 0 };
let webStreamProxyDisabledUntil = 0;

function setTimedCache(map, key, value, ttlMs) {
  if (!key) return;
  if (map.size >= CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function getTimedCache(map, key) {
  if (!key) return null;
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

export function formatDuration(ms) {
  if (!ms || isNaN(ms)) return '3:30';
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

export function formatPlayCount(count) {
  const num = parseInt(count, 10);
  if (!num || isNaN(num)) return '85M';
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1)}B`;
  if (num >= 1_000_000) return `${Math.round(num / 1_000_000)}M`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}K`;
  return String(num);
}

// Clean HTML encoded entities cleanly without DOM overhead if unavailable
export function decodeHtml(html) {
  if (!html) return '';
  if (typeof document !== 'undefined') {
    const txt = document.createElement('textarea');
    txt.innerHTML = html;
    return txt.value;
  }
  return html
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

// Decrypt JioSaavn DES-ECB Studio Media Stream at requested or max available tier
export function decryptSaavnUrl(encUrl, targetBitrate = '320') {
  if (!encUrl) return null;
  const safeTier = ['96', '160', '320'].includes(String(targetBitrate)) ? String(targetBitrate) : '320';
  try {
    const key = CryptoJS.enc.Utf8.parse('38346591');
    const decrypted = CryptoJS.DES.decrypt(
      { ciphertext: CryptoJS.enc.Base64.parse(encUrl) },
      key,
      { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 }
    );
    const raw = decrypted.toString(CryptoJS.enc.Utf8);
    if (!raw) return null;
    return raw.replace(/_[0-9]+\.mp4/, `_${safeTier}.mp4`).replace('http://', 'https://');
  } catch {
    return null;
  }
}

export function resolveStreamUrlByQuality(audioUrl, quality = '320kbps', maxBitrate = '320kbps') {
  if (!audioUrl || typeof audioUrl !== 'string') return audioUrl;
  const desiredNum = String(quality || '320kbps').replace(/[^0-9]/g, '');
  const maxNum = String(maxBitrate || '320kbps').replace(/[^0-9]/g, '');
  let targetNum = ['96', '160', '320'].includes(desiredNum) ? desiredNum : '320';
  if (maxNum === '160' && targetNum === '320') targetNum = '160';
  if (maxNum === '96') targetNum = '96';

  if (/aac\.saavncdn\.com/i.test(audioUrl) && /_(?:96|160|320)\.mp4/i.test(audioUrl)) {
    return audioUrl.replace(/_(?:96|160|320)\.mp4/i, `_${targetNum}.mp4`);
  }
  return audioUrl;
}

export function getTrackQualityDisplay(track, audioQuality = '320kbps') {
  if (!track) {
    return { shortLabel: 'YT Music HD', bannerLabel: 'YouTube Music • Full Studio Audio' };
  }
  if (track.source === 'ytm' || track.youtubeId) {
    if (audioQuality === '96kbps') {
      return { shortLabel: 'YT Saver', bannerLabel: 'YouTube Music • Data Saver Audio' };
    }
    return { shortLabel: 'YT Music HD', bannerLabel: 'YouTube Music • Full Audio' };
  }
  if (track.isFullLength === false || String(track.id || '').startsWith('itunes-')) {
    return {
      shortLabel: '256kbps Preview',
      bannerLabel: '256kbps AAC • 30s Apple Preview'
    };
  }
  const url = resolveStreamUrlByQuality(track.audioUrl || '', audioQuality, track.maxBitrate || '320kbps');
  const match = /_(96|160|320)\.mp4/i.exec(url || '');
  const activeTier = match ? `${match[1]}kbps` : audioQuality;

  if (activeTier === '96kbps') {
    return { shortLabel: '96kbps Saver', bannerLabel: '96kbps AAC • Data Saver' };
  }
  if (activeTier === '160kbps') {
    return { shortLabel: '160kbps High', bannerLabel: '160kbps AAC • High Quality' };
  }
  return { shortLabel: '320kbps HD', bannerLabel: '320kbps AAC Ultra HD • Original Audio' };
}

// Canonical song title normalizer
export function getCanonicalTitle(title) {
  if (!title) return '';
  return decodeHtml(title)
    .toLowerCase()
    .replace(/\([^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s*[-–|]\s*(from|feat|ft\.|lofi|lo-fi|slowed|reverb|remix|version|live|unplugged|acoustic|accoustic|title track|single|mix|the .* flip|flip|eclipsa|chill trap|party mix|dj ).*$/gi, '')
    .replace(/\s+(feat\.|ft\.|eclipsa audio|chill trap).*$/gi, '')
    .replace(/\b(2\.0|title track)\b/gi, '')
    .replace(/[^a-z0-9]/g, '');
}

export function isDerivativeTrack(track, seedTrack = null) {
  if (!track) return true;
  const titleLower = decodeHtml(track.title || '').toLowerCase();
  const albumLower = decodeHtml(track.album || '').toLowerCase();
  const artistLower = decodeHtml(track.artist || '').toLowerCase();
  const seedTitleLower = seedTrack ? decodeHtml(seedTrack.title || '').toLowerCase() : '';

  const spamTokens = [
    'eclipsa audio',
    'chill trap',
    'hustle flip',
    'party mix',
    'slowed',
    'reverb',
    'lofi',
    'lo-fi',
    '8d audio',
    'sped up',
    'nightcore',
    'karaoke',
    'originally performed by',
    'instrumental',
    'mashup',
    'dj dharak',
    'dj nitish',
    '(remix)',
    '- remix',
    '(cover)'
  ];

  for (const tok of spamTokens) {
    if ((titleLower.includes(tok) || albumLower.includes(tok) || artistLower.includes(tok)) && !seedTitleLower.includes(tok)) {
      return true;
    }
  }
  return false;
}

export function isSameCanonicalTrack(trackA, trackB) {
  if (!trackA || !trackB) return false;
  if (trackA.id && trackB.id && trackA.id === trackB.id) return true;
  if (trackA.youtubeId && trackB.youtubeId && trackA.youtubeId === trackB.youtubeId) return true;
  if (trackA.audioUrl && trackB.audioUrl && trackA.audioUrl === trackB.audioUrl) return true;
  const titleA = getCanonicalTitle(trackA.title);
  const titleB = getCanonicalTitle(trackB.title);
  if (!titleA || !titleB) return false;
  if (titleA === titleB) return true;
  if (titleA.length >= 6 && titleB.length >= 6) {
    if (titleA.startsWith(titleB) || titleB.startsWith(titleA)) {
      return true;
    }
  }
  return false;
}

export function extractDedupKeys(track) {
  const keys = [];
  if (!track) return keys;
  if (track.id) keys.push(`id:${track.id}`);
  if (track.youtubeId) keys.push(`yt:${track.youtubeId}`);
  if (track.trackId) keys.push(`tid:${track.trackId}`);
  if (track.audioUrl) keys.push(`url:${track.audioUrl}`);
  const canon = getCanonicalTitle(track.title);
  if (canon) keys.push(`title:${canon}`);
  return keys;
}

export function isTrackExcluded(track, excludeSet) {
  if (!track || !excludeSet || excludeSet.size === 0) return false;
  const keys = extractDedupKeys(track);
  for (const k of keys) {
    if (excludeSet.has(k)) return true;
  }
  const canon = getCanonicalTitle(track.title);
  if (canon && canon.length >= 6) {
    for (const k of excludeSet) {
      if (k.startsWith('title:')) {
        const existingCanon = k.slice(6);
        if (existingCanon.length >= 6 && (canon.startsWith(existingCanon) || existingCanon.startsWith(canon))) {
          return true;
        }
      }
    }
  }
  return false;
}

export function deduplicateTracks(tracks = [], excludeSet = null, options = {}) {
  const { filterDerivatives = false, seedTrack = null, requireAudioUrl = false } = options;
  const seen = new Set(excludeSet ? Array.from(excludeSet) : []);
  const result = [];

  for (const track of tracks) {
    if (!track || !track.title) continue;
    const isPlayable = Boolean(track.youtubeId || track.audioUrl);
    if (!isPlayable) continue;
    if (requireAudioUrl && !track.audioUrl) continue;
    if (filterDerivatives && isDerivativeTrack(track, seedTrack)) continue;
    if (seedTrack && isSameCanonicalTrack(track, seedTrack)) continue;
    if (isTrackExcluded(track, seen)) continue;

    for (const k of extractDedupKeys(track)) {
      seen.add(k);
    }
    result.push(track);
  }
  return result;
}

export function getPrimaryArtist(track) {
  if (!track) return '';
  if (track.primarySinger) return track.primarySinger;
  const raw = decodeHtml(track.artist || '');
  const parts = raw.split(/[,&]/).map(s => s.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  const composers = ['pritam', 'sachin-jigar', 'anirudh ravichander', 'tanishk bagchi', 'mithoon'];
  if (parts.length > 1 && composers.includes(parts[0].toLowerCase())) {
    return parts[1];
  }
  return parts[0];
}

export const REAL_ARTIST_PORTRAITS = {
  'arijit singh': 'https://cdn-images.dzcdn.net/images/artist/ac5350cff290edd5b69fa584b8b1bd4f/500x500-000000-80-0-0.jpg',
  'the weeknd': 'https://cdn-images.dzcdn.net/images/artist/581693b4724a7fcfa754455101e13a44/500x500-000000-80-0-0.jpg',
  'karan aujla': 'https://cdn-images.dzcdn.net/images/artist/a91a1d5ea91e85e4f0966569b50e8d6a/500x500-000000-80-0-0.jpg',
  'ap dhillon': 'https://cdn-images.dzcdn.net/images/artist/52594ac9fa763dc163ed13d21cb130ec/500x500-000000-80-0-0.jpg',
  'diljit dosanjh': 'https://cdn-images.dzcdn.net/images/artist/79b85e695e0ca6529e56bf3b628e92bd/500x500-000000-80-0-0.jpg',
  'shreya ghoshal': 'https://cdn-images.dzcdn.net/images/artist/3bb832d37d10ff2affcfa9afdc7c68a0/500x500-000000-80-0-0.jpg',
  'dua lipa': 'https://cdn-images.dzcdn.net/images/artist/877872aaf75694f11d53c318700ab2b5/500x500-000000-80-0-0.jpg',
  'jasleen royal': 'https://cdn-images.dzcdn.net/images/artist/c83791c10f0ec33e1d8a18b1a8ff9f84/500x500-000000-80-0-0.jpg',
  'atif aslam': 'https://cdn-images.dzcdn.net/images/artist/0ea90444148fff9c11d77f06a344724e/500x500-000000-80-0-0.jpg',
  'king': 'https://cdn-images.dzcdn.net/images/artist/a2abdf367a086764c0d8b0e8d8a6832c/500x500-000000-80-0-0.jpg',
  'ed sheeran': 'https://cdn-images.dzcdn.net/images/artist/d6bb84390641d8ae9118228d9544e53d/500x500-000000-80-0-0.jpg',
  'pritam': 'https://cdn-images.dzcdn.net/images/artist/d4914ccd414067cd5e2c108867079a85/500x500-000000-80-0-0.jpg',
  'anirudh ravichander': 'https://cdn-images.dzcdn.net/images/artist/9da0a547b39e99bc35c6a9724aef91bf/500x500-000000-80-0-0.jpg',
  'kaifi khalil': 'https://cdn-images.dzcdn.net/images/artist/16070d1ec389eca55fa25795d313966d/500x500-000000-80-0-0.jpg',
  'jubin nautiyal': 'https://cdn-images.dzcdn.net/images/artist/9031b483049b5551abcb11529873b4f6/500x500-000000-80-0-0.jpg',
  'shubh': 'https://cdn-images.dzcdn.net/images/artist/66c1e15679704beb01c912eb6668de14/500x500-000000-80-0-0.jpg',
  'bruno mars': 'https://cdn-images.dzcdn.net/images/artist/90f0b5b11df4f87ee878f38569b5995b/500x500-000000-80-0-0.jpg',
  'daft punk': 'https://cdn-images.dzcdn.net/images/artist/638e69b9caaf9f9f3f8826febea7b543/500x500-000000-80-0-0.jpg',
  'sachin-jigar': 'https://cdn-images.dzcdn.net/images/artist/d812840574d5c6177ef5480a4ba24d59/500x500-000000-80-0-0.jpg',
  'mithoon': 'https://cdn-images.dzcdn.net/images/artist/a0620aa8431d082c429c91171d2abd99/500x500-000000-80-0-0.jpg',
  'shilpa rao': 'https://cdn-images.dzcdn.net/images/artist/d6c9df2eb27416ade91b4b8d7caa1669/500x500-000000-80-0-0.jpg'
};

export function getArtistPortrait(name) {
  if (!name) return null;
  const lower = name.toLowerCase().trim();
  for (const [k, url] of Object.entries(REAL_ARTIST_PORTRAITS)) {
    if (lower.includes(k) || k.includes(lower)) return url;
  }
  return null;
}

function parseSaavnTrack(item, idx = 0, idPrefix = 'saavn') {
  if (!item) return null;
  const mi = item.more_info || item;
  const encUrl = mi.encrypted_media_url || item.encrypted_media_url;
  const supports320 = mi['320kbps'] !== 'false' && mi['320kbps'] !== false && mi['320kbps'] !== '0';
  const rawAudio = decryptSaavnUrl(encUrl, supports320 ? '320' : '160');
  if (!rawAudio) return null;

  const songTitle = decodeHtml(item.title || item.song || 'Track');
  const albumName = decodeHtml(mi.album || item.album || 'Single');

  const lowerTitle = songTitle.toLowerCase();
  const lowerAlbum = albumName.toLowerCase();
  if (lowerTitle.includes('originally performed by') || lowerAlbum.includes('karaoke')) {
    return null;
  }

  let artistName = '';
  let primarySinger = '';
  let artistImage = null;

  if (mi.artistMap && Array.isArray(mi.artistMap.artists)) {
    const singers = mi.artistMap.artists.filter(a => a.role === 'singer');
    const primaries = mi.artistMap.primary_artists || [];
    const chosen = singers.length > 0 ? singers : primaries;
    if (chosen.length > 0) {
      primarySinger = decodeHtml(chosen[0].name);
      artistImage = chosen[0].image
        ? chosen[0].image.replace(/150x150\.(jpg|webp)/i, '500x500.$1').replace('http://', 'https://')
        : null;
    }
    const allNames = [...new Set([...primaries, ...singers].map(a => decodeHtml(a.name)).filter(Boolean))];
    artistName = allNames.slice(0, 3).join(', ');
  }

  if (!artistName) {
    artistName = decodeHtml(
      item.singers ||
      item.primary_artists ||
      mi.singers ||
      mi.music ||
      item.subtitle?.split(' - ')[0] ||
      'Artist'
    );
  }
  if (!primarySinger) {
    primarySinger = artistName.split(/[,&]/)[0].trim();
  }

  const durationSec = parseInt(mi.duration || item.duration, 10) || 210;
  const artwork = (item.image || '')
    .replace(/150x150\.(jpg|webp)/i, '500x500.jpg')
    .replace(/50x50\.(jpg|webp)/i, '500x500.jpg')
    .replace('http://', 'https://');

  return {
    id: `${idPrefix}-${item.id || idx}`,
    trackId: item.id,
    title: songTitle,
    artist: artistName || 'Artist',
    primarySinger,
    artistImage,
    album: albumName,
    artwork: artwork || DEFAULT_ARTWORK,
    audioUrl: rawAudio,
    duration: formatDuration(durationSec * 1000),
    durationMs: durationSec * 1000,
    releaseYear: item.year || '2024',
    language: item.language || '',
    genre: item.language ? `${item.language.charAt(0).toUpperCase() + item.language.slice(1)} Pop` : 'Indian / World',
    plays: formatPlayCount(item.play_count),
    explicit: item.explicit_content === '1',
    isFullLength: true,
    source: 'saavn',
    maxBitrate: supports320 ? '320kbps' : '160kbps',
    quality: supports320 ? '320kbps Ultra HD' : '160kbps High',
    lyrics: null
  };
}

async function fetchJsonWithTimeout(url, timeoutMs = 4500, externalSignal = null) {
  if (externalSignal?.aborted) return null;

  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();
  if (isNative) {
    const resolvedUrl = url.startsWith('/api/saavn')
      ? `https://www.jiosaavn.com${url.slice('/api/saavn'.length)}`
      : url.startsWith('/api/')
        ? `${NATIVE_API_ORIGIN}${url}`
        : url;
    try {
      const res = await CapacitorHttp.get({
        url: resolvedUrl,
        headers: {
          'User-Agent': YTM_WEB_USER_AGENT
        },
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs
      });
      if (externalSignal?.aborted || !res || res.status < 200 || res.status >= 300) return null;
      if (typeof res.data === 'string') {
        try {
          return JSON.parse(res.data);
        } catch {
          return null;
        }
      }
      return res.data ?? null;
    } catch {
      return null;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    clearTimeout(timer);
    return null;
  } finally {
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function postYtmNative(endpoint, body, timeoutMs = 4500, externalSignal = null) {
  if (externalSignal?.aborted) return null;
  try {
    const res = await CapacitorHttp.post({
      url: `https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`,
      headers: YTM_HEADERS,
      data: body,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs
    });
    if (externalSignal?.aborted || !res || res.status < 200 || res.status >= 300) return null;
    if (typeof res.data === 'string') {
      try {
        return JSON.parse(res.data);
      } catch {
        return null;
      }
    }
    return res.data ?? null;
  } catch {
    return null;
  }
}

async function getNativeYtmConfig() {
  if (nativeYtmConfig.apiKey && Date.now() < nativeYtmConfig.expiresAt) {
    return nativeYtmConfig;
  }
  try {
    const res = await CapacitorHttp.get({
      url: 'https://music.youtube.com/',
      headers: {
        'User-Agent': YTM_WEB_USER_AGENT,
        'Accept-Language': 'en-US,en;q=0.9'
      },
      connectTimeout: 4000,
      readTimeout: 4000
    });
    const html = typeof res.data === 'string' ? res.data : '';
    const cfg = extractYtmConfigFromHtml(html);
    if (cfg.apiKey) {
      nativeYtmConfig = {
        apiKey: cfg.apiKey,
        visitorData: cfg.visitorData,
        expiresAt: Date.now() + 25 * 60 * 1000
      };
    }
  } catch {
    // ignore
  }
  return nativeYtmConfig;
}

/**
 * Resolves a playable audio target for a track:
 * - Native Android: resolves direct full-length `googlevideo.com` AAC/MP4 stream URL via IOS_20 client for ExoPlayer
 * - Web Browser: checks `/api/yt/resolve` (failing over to YouTube IFrame Engine in ~0ms if Vercel IP is bot-gated)
 */
export async function resolveTrackStream(track, quality = '320kbps', options = {}) {
  const { signal = null } = options;
  if (!track) return { mode: 'none', url: '' };

  if (track.audioUrl && !track.youtubeId) {
    return {
      mode: 'audio',
      url: resolveStreamUrlByQuality(track.audioUrl, quality, track.maxBitrate || '320kbps')
    };
  }

  const videoId = track.youtubeId;
  if (!videoId) {
    return { mode: 'none', url: '' };
  }

  const tier = quality === '96kbps' ? '96kbps' : 'high';
  const cacheKey = `${videoId}:${tier}`;
  const cached = getTimedCache(ytmStreamUrlCache, cacheKey);
  if (cached) {
    return cached;
  }

  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();
  if (isNative) {
    const cfg = await getNativeYtmConfig();
    if (signal?.aborted) return { mode: 'none', url: '' };

    const playerUrl = cfg.apiKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(cfg.apiKey)}&prettyPrint=false`
      : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

    try {
      const res = await CapacitorHttp.post({
        url: playerUrl,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': YTM_IOS_USER_AGENT,
          ...(cfg.visitorData ? { 'X-Goog-Visitor-Id': cfg.visitorData } : {})
        },
        data: {
          context: {
            client: {
              ...YTM_IOS_CLIENT,
              ...(cfg.visitorData ? { visitorData: cfg.visitorData } : {})
            }
          },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true
        },
        connectTimeout: 4500,
        readTimeout: 4500
      });

      if (signal?.aborted) return { mode: 'none', url: '' };
      const parsed = typeof res.data === 'string'
        ? (() => { try { return JSON.parse(res.data); } catch { return null; } })()
        : res.data;
      const picked = pickBestYtmAudioFormat(parsed, quality);
      if (picked.ok && picked.url) {
        const result = {
          mode: 'audio',
          url: picked.url,
          durationSeconds: picked.durationSeconds
        };
        setTimedCache(ytmStreamUrlCache, cacheKey, result, 3 * 60 * 60 * 1000);
        return result;
      }
    } catch {
      // Fall through to Vercel stream proxy fallback if direct mobile fetch fails
    }

    const fallbackUrl = `${NATIVE_API_ORIGIN}/api/yt/stream?videoId=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`;
    return { mode: 'audio', url: fallbackUrl };
  }

  // Web Browser: if Vercel IP was recently bot-gated or running on public Vercel edge, jump synchronously to YouTubeEngine IFrame (0ms delay!)
  if (shouldUseWebIframeSync(track)) {
    return { mode: 'iframe', videoId };
  }

  const res = await fetchJsonWithTimeout(
    `/api/yt/resolve?videoId=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`,
    3200,
    signal
  );
  if (signal?.aborted) return { mode: 'iframe', videoId };

  if (res?.ok && res.streamUrl) {
    const result = {
      mode: 'audio',
      url: res.streamUrl,
      durationSeconds: res.durationSeconds || 0
    };
    setTimedCache(ytmStreamUrlCache, cacheKey, result, 2 * 60 * 60 * 1000);
    return result;
  }

  if (res && res.fallback === 'iframe') {
    // Skip redundant /api/yt/resolve hops for 5 min when host IP is gated -> instant YouTubeEngine playback
    webStreamProxyDisabledUntil = Date.now() + 5 * 60 * 1000;
  }
  return { mode: 'iframe', videoId };
}

export function shouldUseWebIframeSync(track) {
  if (!track || !track.youtubeId) return false;
  if (typeof window === 'undefined') return false;
  if (Capacitor.isNativePlatform()) return false;
  if (Date.now() < webStreamProxyDisabledUntil) return true;
  const host = String(window.location?.hostname || '').toLowerCase();
  if (host.endsWith('.vercel.app')) return true;
  return false;
}

export function markWebStreamProxyUnavailable() {
  webStreamProxyDisabledUntil = Date.now() + 5 * 60 * 1000;
}

export function clearCachedYtmStream(videoId) {
  if (!videoId) return;
  ytmStreamUrlCache.delete(`${videoId}:high`);
  ytmStreamUrlCache.delete(`${videoId}:96kbps`);
}

export async function warmYtUpcomingStreams(tracks = [], quality = '320kbps') {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();
  if (!isNative) return tracks;

  const targets = tracks.slice(0, 8);
  return Promise.all(
    targets.map(async (item) => {
      if (!item || !item.youtubeId || item.audioUrl) return item;
      const resolved = await resolveTrackStream(item, quality);
      if (resolved?.mode === 'audio' && resolved.url) {
        return { ...item, audioUrl: resolved.url };
      }
      return item;
    })
  );
}

/**
 * Fast YouTube Music Live Search Engine
 * - Native Android: hits music.youtube.com directly via CapacitorHttp (~300-600ms)
 * - Web/PWA: hits /api/yt/search which executes parallel Songs + Unified Innertube queries
 */
export async function searchMusic(query, options = {}) {
  const { signal = null } = options;
  const cleanTrimmed = String(query || '').trim();
  if (!cleanTrimmed) {
    return {
      topResult: null,
      songs: [],
      albums: [],
      artists: [],
      playlists: []
    };
  }

  const cacheKey = cleanTrimmed.toLowerCase();
  const cached = getTimedCache(searchResultsCache, cacheKey);
  if (cached) {
    return cached;
  }

  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();

  // 1. Primary: YouTube Music Engine (Full-Length Official Songs)
  try {
    let ytmParsed = null;
    if (isNative) {
      if (!nativeYtmConfig.apiKey || Date.now() >= nativeYtmConfig.expiresAt) {
        getNativeYtmConfig().catch(() => {});
      }
      const [songsData, unifiedData] = await Promise.all([
        postYtmNative('search', {
          context: { client: YTM_WEB_REMIX_CLIENT },
          query: cleanTrimmed,
          params: YTM_SEARCH_PARAMS.songs
        }, 4500, signal),
        postYtmNative('search', {
          context: { client: YTM_WEB_REMIX_CLIENT },
          query: cleanTrimmed
        }, 4500, signal)
      ]);
      if (signal?.aborted) return null;
      if (songsData || unifiedData) {
        ytmParsed = parseYtmSearchResponses({ unifiedData, songsData, query: cleanTrimmed });
      }
    } else {
      const data = await fetchJsonWithTimeout(
        `/api/yt/search?q=${encodeURIComponent(cleanTrimmed)}`,
        5500,
        signal
      );
      if (signal?.aborted) return null;
      if (data && (Array.isArray(data.songs) || data.topResult)) {
        ytmParsed = data;
      }
    }

    if (ytmParsed && (ytmParsed.songs?.length > 0 || ytmParsed.albums?.length > 0 || ytmParsed.artists?.length > 0)) {
      setTimedCache(searchResultsCache, cacheKey, ytmParsed, 2 * 60 * 1000);
      return ytmParsed;
    }
  } catch {
    // Fallback below if YTM unavailable
  }

  if (signal?.aborted) return null;

  // 2. Secondary: JioSaavn Autocomplete + Full Song Details (also 100% full-length 320kbps AAC!)
  try {
    const autoData = await fetchJsonWithTimeout(
      `/api/saavn/api.php?__call=autocomplete.get&_format=json&_marker=0&cc=in&includeMetaTags=1&query=${encodeURIComponent(cleanTrimmed)}`,
      3500,
      signal
    );
    if (signal?.aborted) return null;
    const directSongIds = (autoData?.songs?.data || []).map(s => s.id).filter(Boolean);
    const albumSongIds = (autoData?.albums?.data || [])
      .flatMap(a => String(a.more_info?.song_pids || '').split(',').map(x => x.trim()))
      .filter(Boolean);
    const pids = [...new Set([...directSongIds, ...albumSongIds])].slice(0, 15);
    if (pids.length > 0) {
      const detData = await fetchJsonWithTimeout(
        `/api/saavn/api.php?__call=song.getDetails&_format=json&_marker=0&api_version=4&ctx=web6dot0&pids=${encodeURIComponent(pids.join(','))}`,
        3500,
        signal
      );
      if (signal?.aborted) return null;
      const saavnSongs = (detData?.songs || [])
        .map((item, idx) => parseSaavnTrack(item, idx, 'saavn'))
        .filter(Boolean);
      if (saavnSongs.length > 0) {
        const res = processCategorizedResults(deduplicateTracks(saavnSongs), cleanTrimmed);
        setTimedCache(searchResultsCache, cacheKey, res, 2 * 60 * 1000);
        return res;
      }
    }
  } catch {
    // Offline fallback below
  }

  // 3. Offline Local Catalog match only (no 30s iTunes preview substitution)
  const localMatches = LOCAL_CATALOG.filter(item =>
    item.title.toLowerCase().includes(cacheKey) ||
    item.artist.toLowerCase().includes(cacheKey) ||
    item.album.toLowerCase().includes(cacheKey) ||
    (item.genre || '').toLowerCase().includes(cacheKey)
  );
  return processCategorizedResults(localMatches, cleanTrimmed);
}

export async function fetchSearchSuggestions(query, options = {}) {
  const { signal = null } = options;
  const clean = String(query || '').trim();
  if (!clean) return [];

  const cacheKey = clean.toLowerCase();
  const cached = getTimedCache(suggestionsCache, cacheKey);
  if (cached) return cached;

  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();
  let suggestions = [];

  if (isNative) {
    const data = await postYtmNative('music/get_search_suggestions', {
      context: { client: YTM_WEB_REMIX_CLIENT },
      input: clean
    }, 2500, signal);
    if (signal?.aborted) return [];
    suggestions = parseYtmSuggestions(data);
  } else {
    const data = await fetchJsonWithTimeout(
      `/api/yt/suggest?q=${encodeURIComponent(clean)}`,
      2500,
      signal
    );
    if (signal?.aborted) return [];
    suggestions = Array.isArray(data?.suggestions) ? data.suggestions : [];
  }

  if (suggestions.length > 0) {
    setTimedCache(suggestionsCache, cacheKey, suggestions, 2 * 60 * 1000);
  }
  return suggestions;
}

export async function fetchYtBrowseCollection(browseId, fallbackTitle = 'Playlist', options = {}) {
  const { signal = null } = options;
  const cleanId = String(browseId || '').trim();
  if (!cleanId) return null;

  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();
  if (isNative) {
    const data = await postYtmNative('browse', {
      context: { client: YTM_WEB_REMIX_CLIENT },
      browseId: cleanId
    }, 5000, signal);
    if (signal?.aborted || !data) return null;
    return parseYtmBrowseTracks(data, fallbackTitle);
  }

  const data = await fetchJsonWithTimeout(
    `/api/yt/browse?id=${encodeURIComponent(cleanId)}&title=${encodeURIComponent(fallbackTitle)}`,
    5000,
    signal
  );
  if (signal?.aborted) return null;
  return data;
}

function processCategorizedResults(songs, query) {
  const topSong = songs[0];

  const topResult = topSong ? {
    type: 'Song',
    title: topSong.title,
    artist: topSong.artist,
    album: topSong.album,
    artwork: topSong.artwork,
    songData: topSong,
    verified: true,
    subscribers: `${topSong.plays || '50M'} Plays`
  } : null;

  const albumsMap = new Map();
  songs.forEach((song, i) => {
    if (song.album && !albumsMap.has(song.album)) {
      albumsMap.set(song.album, {
        id: `album-${song.album}-${i}`,
        title: song.album,
        artist: song.artist,
        artwork: song.artwork,
        releaseYear: song.releaseYear,
        songCount: 8
      });
    }
  });

  const artistsMap = new Map();
  songs.forEach((song, i) => {
    const mainArtist = getPrimaryArtist(song);
    if (mainArtist && !artistsMap.has(mainArtist.toLowerCase())) {
      artistsMap.set(mainArtist.toLowerCase(), {
        id: `artist-${mainArtist}-${i}`,
        name: mainArtist,
        avatar: getArtistPortrait(mainArtist) || song.artistImage || song.artwork,
        subscribers: `${((mainArtist.length * 7) % 45) + 8}M Listeners`,
        verified: true
      });
    }
  });

  const primaryArtName = topSong ? getPrimaryArtist(topSong) : query;
  const playlists = songs.length > 0
    ? [
        {
          id: 'search-pl-1',
          title: `${query.charAt(0).toUpperCase() + query.slice(1)} Radio`,
          description: `AUREX Mix featuring ${songs.slice(0, 3).map(s => s.title).join(', ')}`,
          artwork: songs[0]?.artwork || DEFAULT_ARTWORK,
          trackCount: `${songs.length} Tracks`,
          songs: songs.slice(0, 12)
        },
        {
          id: 'search-pl-2',
          title: `Best of ${primaryArtName}`,
          description: `Top full-length hits by ${primaryArtName}`,
          artwork: songs[1]?.artwork || songs[0]?.artwork || DEFAULT_ARTWORK,
          trackCount: `${Math.min(songs.length, 10)} Tracks`,
          searchTerm: primaryArtName,
          songs: songs.filter(s => s.artist.toLowerCase().includes(primaryArtName.toLowerCase())).slice(0, 10)
        }
      ]
    : [];

  return {
    topResult,
    songs,
    albums: Array.from(albumsMap.values()),
    artists: Array.from(artistsMap.values()),
    playlists
  };
}

// Instant offline/synchronous similarity scoring for local catalog tracks
export function getInstantRelatedTracks(track, excludeSet = new Set()) {
  if (!track) return [];
  const trackArtist = getPrimaryArtist(track).toLowerCase();
  const trackArtistsLower = (track.artist || '').toLowerCase();
  const trackLang = (track.language || '').toLowerCase();
  const trackGenre = (track.genre || '').toLowerCase();
  const trackKeywords = trackGenre.split(/[\s,/]+/).filter(w => w.length > 2);

  const combinedExclude = new Set(excludeSet);
  for (const k of extractDedupKeys(track)) {
    combinedExclude.add(k);
  }

  const scored = LOCAL_CATALOG
    .filter(item => !isTrackExcluded(item, combinedExclude) && !isSameCanonicalTrack(item, track))
    .map(item => {
      let score = 0;
      const itemArt = (item.artist || '').toLowerCase();
      const itemLang = (item.language || '').toLowerCase();
      const itemGenre = (item.genre || '').toLowerCase();

      if (trackArtist && itemArt.includes(trackArtist)) score += 60;
      else if (trackArtistsLower.split(/[,&]/).some(a => a.trim().length > 2 && itemArt.includes(a.trim()))) score += 45;

      if (trackLang && itemLang === trackLang) score += 35;
      else if (!trackLang && trackGenre && itemGenre.includes(trackGenre.split('/')[0].trim())) score += 25;

      for (const kw of trackKeywords) {
        if (itemGenre.includes(kw)) score += 15;
      }

      if (trackLang && itemLang && trackLang !== itemLang) {
        const bothIndian = ['hindi', 'punjabi', 'urdu'].includes(trackLang) && ['hindi', 'punjabi', 'urdu'].includes(itemLang);
        score += bothIndian ? 10 : -40;
      }

      return { item, score };
    })
    .filter(x => x.score > 0 || track.source !== 'ytm')
    .sort((a, b) => b.score - a.score)
    .map(x => x.item);

  return deduplicateTracks(scored, combinedExclude);
}

const SIMILAR_ARTIST_MAP = {
  'Arijit Singh': [
    { name: 'Pritam', avatar: REAL_ARTIST_PORTRAITS['pritam'], listeners: '38M Listeners' },
    { name: 'Shreya Ghoshal', avatar: REAL_ARTIST_PORTRAITS['shreya ghoshal'], listeners: '34M Listeners' },
    { name: 'Atif Aslam', avatar: REAL_ARTIST_PORTRAITS['atif aslam'], listeners: '28M Listeners' },
    { name: 'Jubin Nautiyal', avatar: REAL_ARTIST_PORTRAITS['jubin nautiyal'], listeners: '26M Listeners' }
  ],
  'Karan Aujla': [
    { name: 'Diljit Dosanjh', avatar: REAL_ARTIST_PORTRAITS['diljit dosanjh'], listeners: '28M Listeners' },
    { name: 'AP Dhillon', avatar: REAL_ARTIST_PORTRAITS['ap dhillon'], listeners: '19M Listeners' },
    { name: 'Shubh', avatar: REAL_ARTIST_PORTRAITS['shubh'], listeners: '16M Listeners' },
    { name: 'King', avatar: REAL_ARTIST_PORTRAITS['king'], listeners: '20M Listeners' }
  ],
  'Diljit Dosanjh': [
    { name: 'Karan Aujla', avatar: REAL_ARTIST_PORTRAITS['karan aujla'], listeners: '24M Listeners' },
    { name: 'AP Dhillon', avatar: REAL_ARTIST_PORTRAITS['ap dhillon'], listeners: '19M Listeners' },
    { name: 'Shubh', avatar: REAL_ARTIST_PORTRAITS['shubh'], listeners: '16M Listeners' },
    { name: 'Jasleen Royal', avatar: REAL_ARTIST_PORTRAITS['jasleen royal'], listeners: '16M Listeners' }
  ],
  'The Weeknd': [
    { name: 'Daft Punk', avatar: REAL_ARTIST_PORTRAITS['daft punk'], listeners: '25M Listeners' },
    { name: 'Bruno Mars', avatar: REAL_ARTIST_PORTRAITS['bruno mars'], listeners: '68M Listeners' },
    { name: 'Dua Lipa', avatar: REAL_ARTIST_PORTRAITS['dua lipa'], listeners: '68M Listeners' },
    { name: 'Ed Sheeran', avatar: REAL_ARTIST_PORTRAITS['ed sheeran'], listeners: '82M Listeners' }
  ],
  'AP Dhillon': [
    { name: 'Karan Aujla', avatar: REAL_ARTIST_PORTRAITS['karan aujla'], listeners: '24M Listeners' },
    { name: 'Diljit Dosanjh', avatar: REAL_ARTIST_PORTRAITS['diljit dosanjh'], listeners: '28M Listeners' },
    { name: 'Shubh', avatar: REAL_ARTIST_PORTRAITS['shubh'], listeners: '16M Listeners' },
    { name: 'Kaifi Khalil', avatar: REAL_ARTIST_PORTRAITS['kaifi khalil'], listeners: '14M Listeners' }
  ],
  'Dua Lipa': [
    { name: 'The Weeknd', avatar: REAL_ARTIST_PORTRAITS['the weeknd'], listeners: '105M Listeners' },
    { name: 'Bruno Mars', avatar: REAL_ARTIST_PORTRAITS['bruno mars'], listeners: '68M Listeners' },
    { name: 'Ed Sheeran', avatar: REAL_ARTIST_PORTRAITS['ed sheeran'], listeners: '82M Listeners' }
  ]
};

function getSimilarArtists(artistName, radioTracks = []) {
  const lower = (artistName || '').toLowerCase();
  for (const [key, list] of Object.entries(SIMILAR_ARTIST_MAP)) {
    if (lower.includes(key.toLowerCase()) || key.toLowerCase().includes(lower)) {
      return list;
    }
  }
  const derived = [];
  const seen = new Set();
  if (lower) seen.add(lower);
  for (const t of radioTracks) {
    const singer = getPrimaryArtist(t);
    const sKey = singer.toLowerCase();
    if (singer && !seen.has(sKey)) {
      seen.add(sKey);
      derived.push({
        name: singer,
        avatar: getArtistPortrait(singer) || t.artwork || DEFAULT_ARTWORK,
        listeners: 'Similar Artist'
      });
    }
    if (derived.length >= 6) break;
  }
  if (derived.length > 0) return derived;

  return [
    { name: 'Arijit Singh', avatar: REAL_ARTIST_PORTRAITS['arijit singh'], listeners: '38M Listeners' },
    { name: 'Diljit Dosanjh', avatar: REAL_ARTIST_PORTRAITS['diljit dosanjh'], listeners: '28M Listeners' },
    { name: 'Karan Aujla', avatar: REAL_ARTIST_PORTRAITS['karan aujla'], listeners: '24M Listeners' },
    { name: 'The Weeknd', avatar: REAL_ARTIST_PORTRAITS['the weeknd'], listeners: '105M Listeners' }
  ];
}

// Dynamic Song-Specific Related Tracks & Radio Engine (YouTube Music Radio FIRST!)
export async function fetchRelatedMusic(track, excludeSet = new Set(), options = {}) {
  const { signal = null } = options;
  if (!track || signal?.aborted) return null;
  const mainArtist = getPrimaryArtist(track);

  const combinedExclude = new Set(excludeSet);
  for (const k of extractDedupKeys(track)) {
    combinedExclude.add(k);
  }

  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();

  // 1. Primary: YouTube Music Radio (`next` RDAMVM) + Artist Songs
  if (track.youtubeId) {
    try {
      const cacheHit = getTimedCache(relatedMusicCache, track.youtubeId);
      let radioTracks = cacheHit?.radioTracks || [];
      let artistTracks = cacheHit?.artistTracks || [];

      if (!cacheHit) {
        if (isNative) {
          const [nextData, artistSearchData] = await Promise.all([
            postYtmNative('next', {
              context: { client: YTM_WEB_REMIX_CLIENT },
              videoId: track.youtubeId,
              playlistId: `RDAMVM${track.youtubeId}`,
              isAudioOnly: true
            }, 4500, signal),
            mainArtist
              ? postYtmNative('search', {
                  context: { client: YTM_WEB_REMIX_CLIENT },
                  query: mainArtist,
                  params: YTM_SEARCH_PARAMS.songs
                }, 4000, signal)
              : Promise.resolve(null)
          ]);
          if (signal?.aborted) return null;
          radioTracks = parseYtmNextQueue(nextData, track);
          artistTracks = artistSearchData
            ? parseYtmSearchResponses({ songsData: artistSearchData, query: mainArtist }).songs
            : [];
        } else {
          const [nextRes, artistRes] = await Promise.all([
            fetchJsonWithTimeout(`/api/yt/next?videoId=${encodeURIComponent(track.youtubeId)}`, 4500, signal),
            mainArtist
              ? fetchJsonWithTimeout(`/api/yt/search?q=${encodeURIComponent(mainArtist)}`, 4500, signal)
              : Promise.resolve(null)
          ]);
          if (signal?.aborted) return null;
          radioTracks = Array.isArray(nextRes?.tracks) ? nextRes.tracks : [];
          artistTracks = Array.isArray(artistRes?.songs) ? artistRes.songs : [];
        }

        if (radioTracks.length > 0 || artistTracks.length > 0) {
          setTimedCache(relatedMusicCache, track.youtubeId, { radioTracks, artistTracks }, 3 * 60 * 1000);
        }
      }

      const cleanRadio = deduplicateTracks(radioTracks, combinedExclude, {
        filterDerivatives: true,
        seedTrack: track
      });
      const cleanArtist = deduplicateTracks(
        artistTracks.filter(s => !mainArtist || s.artist.toLowerCase().includes(mainArtist.toLowerCase())),
        combinedExclude,
        { filterDerivatives: true, seedTrack: track }
      );

      if (cleanRadio.length > 0 || cleanArtist.length > 0) {
        return {
          moreFromArtist: cleanArtist.slice(0, 12),
          youMightLike: cleanRadio.slice(0, 20),
          similarArtists: getSimilarArtists(mainArtist, cleanRadio),
          artistBio: `${mainArtist || track.artist} — Full-length YouTube Music streaming & curated radio on AUREX.`
        };
      }
    } catch {
      // Fallback below
    }
  }

  // 2. JioSaavn Radio Engine for Saavn-origin tracks
  let recommendedTracks = [];
  let moreFromArtist = [];

  try {
    let pid = track.trackId && !track.youtubeId && !String(track.id).startsWith('itunes-') ? track.trackId : null;
    let lang = track.language || '';

    if (!lang) {
      const g = (track.genre || '').toLowerCase();
      if (g.includes('punjabi')) lang = 'punjabi';
      else if (g.includes('synth') || g.includes('english') || g.includes('dance')) lang = 'english';
      else lang = 'hindi';
    }

    if (pid) {
      const [radioRes, recoRes] = await Promise.all([
        fetchJsonWithTimeout(
          `/api/saavn/api.php?__call=webradio.createEntityStation&entity_id=${encodeURIComponent(JSON.stringify([pid]))}&entity_type=queue&api_version=4&_format=json&_marker=0&ctx=android`,
          4000,
          signal
        ).then(async (station) => {
          if (station?.stationid && !signal?.aborted) {
            return fetchJsonWithTimeout(
              `/api/saavn/api.php?__call=webradio.getSong&stationid=${encodeURIComponent(station.stationid)}&k=20&next=1&api_version=4&_format=json&_marker=0&ctx=android`,
              4000,
              signal
            );
          }
          return null;
        }),
        fetchJsonWithTimeout(
          `/api/saavn/api.php?__call=reco.getreco&pid=${encodeURIComponent(pid)}&language=${encodeURIComponent(lang)}&api_version=4&_format=json&_marker=0&ctx=android`,
          4000,
          signal
        )
      ]);
      if (signal?.aborted) return null;

      const recoItems = [];
      if (radioRes && typeof radioRes === 'object') {
        const radioKeys = Object.keys(radioRes)
          .filter(k => !isNaN(k))
          .sort((a, b) => Number(a) - Number(b));
        for (const rk of radioKeys) {
          if (radioRes[rk]?.song) recoItems.push(radioRes[rk].song);
        }
      }
      if (recoRes && Array.isArray(recoRes[pid])) {
        recoItems.push(...recoRes[pid]);
      } else if (Array.isArray(recoRes)) {
        recoItems.push(...recoRes);
      }

      const parsedReco = recoItems.map((item, idx) => parseSaavnTrack(item, idx, 'saavn-rec')).filter(Boolean);
      recommendedTracks = deduplicateTracks(parsedReco, combinedExclude, {
        filterDerivatives: true,
        seedTrack: track
      });
    }
  } catch {
    // Graceful network fallback below
  }

  // 3. Offline / Last-Resort Enrichment
  const instantRelated = getInstantRelatedTracks(track, combinedExclude);
  if (recommendedTracks.length < 4) {
    const recKeys = new Set(combinedExclude);
    recommendedTracks.forEach(t => extractDedupKeys(t).forEach(k => recKeys.add(k)));
    recommendedTracks = [...recommendedTracks, ...deduplicateTracks(instantRelated, recKeys)];
  }
  if (moreFromArtist.length === 0) {
    moreFromArtist = instantRelated.slice(0, 6);
  }

  return {
    moreFromArtist: moreFromArtist.slice(0, 12),
    youMightLike: recommendedTracks.slice(0, 15),
    similarArtists: getSimilarArtists(mainArtist, recommendedTracks),
    artistBio: `${mainArtist || track.artist} — Studio streaming & curated related radio on AUREX.`
  };
}
