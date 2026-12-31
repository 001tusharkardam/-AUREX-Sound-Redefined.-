// Shared YouTube Music (Innertube) Request Payloads & Response Parsers
// Works identically in Node/Vercel APIs and Capacitor Android / Browser

export const YTM_WEB_REMIX_CLIENT = {
  clientName: 'WEB_REMIX',
  clientVersion: '1.20241218.01.00',
  hl: 'en',
  gl: 'IN'
};

export const YTM_IOS_CLIENT = {
  clientName: 'IOS',
  clientVersion: '20.10.4',
  deviceMake: 'Apple',
  deviceModel: 'iPhone16,2',
  osName: 'iPhone',
  osVersion: '18.3.2.22D82',
  hl: 'en',
  gl: 'IN'
};

export const YTM_IOS_USER_AGENT =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';

export const YTM_WEB_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const YTM_SEARCH_PARAMS = {
  songs: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
  videos: 'EgWKAQIQAWoMEAMQBBAJEAoQBRAV',
  albums: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV',
  artists: 'EgWKAQIgAWoMEAMQBBAJEAoQBRAV',
  playlists: 'EgWKAQIoAWoMEAMQBBAJEAoQBRAV'
};

const DEFAULT_ARTWORK = '/aurex-logo.png';

export function upgradeYtmArtwork(url, videoId = null) {
  if (url && typeof url === 'string') {
    if (url.includes('googleusercontent.com') || url.includes('ggpht.com')) {
      return url.replace(/=w\d+-h\d+[^&\s]*/i, '=w544-h544-l90-rj');
    }
    if (url.includes('i.ytimg.com') && url.includes('default.jpg')) {
      return url.replace(/(?:mq|sd)?default\.jpg/i, 'hqdefault.jpg');
    }
    return url.replace('http://', 'https://');
  }
  if (videoId) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  return DEFAULT_ARTWORK;
}

export function parseDurationText(durStr) {
  if (!durStr || typeof durStr !== 'string') {
    return { duration: '3:30', durationMs: 210000 };
  }
  const clean = durStr.trim();
  const parts = clean.split(':').map(n => parseInt(n, 10));
  if (parts.some(Number.isNaN)) {
    return { duration: '3:30', durationMs: 210000 };
  }
  let seconds = 0;
  if (parts.length === 3) {
    seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
  } else if (parts.length === 2) {
    seconds = parts[0] * 60 + parts[1];
  } else if (parts.length === 1) {
    seconds = parts[0];
  }
  if (seconds <= 0) {
    return { duration: '3:30', durationMs: 210000 };
  }
  return {
    duration: clean,
    durationMs: seconds * 1000
  };
}

export function formatSecondsAsDuration(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  if (!sec) return '3:30';
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function runsText(runs) {
  if (!Array.isArray(runs)) return '';
  return runs.map(r => r?.text || '').join('').trim();
}

function splitRunsSegments(runs) {
  if (!Array.isArray(runs)) return [];
  const segments = [[]];
  for (const run of runs) {
    const t = run?.text || '';
    if (t === ' • ' || t.trim() === '•') {
      segments.push([]);
    } else {
      segments[segments.length - 1].push(run);
    }
  }
  return segments.map(seg => ({
    text: seg.map(r => r?.text || '').join('').trim(),
    runs: seg
  })).filter(s => s.text);
}

function isDurationToken(str) {
  return /^\d{1,2}(:\d{2}){1,2}$/.test(String(str || '').trim());
}

function isYearToken(str) {
  return /^(19|20)\d{2}$/.test(String(str || '').trim());
}

function isPlaysToken(str) {
  return /plays|views|listeners/i.test(String(str || ''));
}

function extractVideoIdFromRenderer(m) {
  return (
    m?.playlistItemData?.videoId ||
    m?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    m?.navigationEndpoint?.watchEndpoint?.videoId ||
    m?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
    null
  );
}

function parseYtmTrackRenderer(m, idx = 0) {
  if (!m) return null;
  const videoId = extractVideoIdFromRenderer(m);
  if (!videoId) return null;

  const col0Runs = m.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const col1Runs = m.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const col2Runs = m.flexColumns?.[2]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];

  const title = runsText(col0Runs) || 'Track';
  const segments = splitRunsSegments(col1Runs);
  const col2Text = runsText(col2Runs);

  const artistRuns = [];
  let album = '';
  let durationText = '';
  let releaseYear = '';
  let plays = '';

  const typeLabels = new Set(['song', 'video', 'episode', 'single', 'ep', 'album', 'live']);

  for (const seg of segments) {
    const lower = seg.text.toLowerCase();
    if (typeLabels.has(lower)) continue;
    if (isDurationToken(seg.text)) {
      durationText = seg.text;
      continue;
    }
    if (isYearToken(seg.text)) {
      releaseYear = seg.text;
      continue;
    }
    if (isPlaysToken(seg.text)) {
      plays = seg.text.replace(/\s*plays/i, '').trim();
      continue;
    }

    const hasAlbumNav = seg.runs.some(
      r => r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_ALBUM'
    );
    const hasArtistNav = seg.runs.some(
      r => r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_ARTIST'
    );

    if (hasAlbumNav && !album) {
      album = seg.text;
    } else if (hasArtistNav || artistRuns.length === 0) {
      artistRuns.push(seg.text);
    } else if (!album) {
      album = seg.text;
    }
  }

  if (!plays && col2Text && isPlaysToken(col2Text)) {
    plays = col2Text.replace(/\s*plays/i, '').trim();
  }

  const artist = artistRuns.join(', ') || 'YouTube Music';
  const primarySinger = artist.split(/[,&]/)[0].trim();
  const thumbs = m.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  const rawThumb = thumbs[thumbs.length - 1]?.url || '';
  const artwork = upgradeYtmArtwork(rawThumb, videoId);
  const { duration, durationMs } = parseDurationText(durationText);

  const explicit = Boolean(
    m.badges?.some(
      b => b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE'
    )
  );

  return {
    id: `ytm-${videoId}`,
    youtubeId: videoId,
    trackId: videoId,
    title,
    artist,
    primarySinger,
    album: album || title,
    artwork,
    audioUrl: '',
    duration,
    durationMs,
    releaseYear: releaseYear || '',
    language: '',
    genre: 'YouTube Music',
    plays: plays || '',
    explicit,
    isFullLength: true,
    source: 'ytm',
    maxBitrate: '256kbps',
    quality: 'YT Music HD',
    lyrics: null,
    _rankIdx: idx
  };
}

export function parseYtmSearchResponses({ unifiedData = null, songsData = null, query = '' }) {
  const songs = [];
  const seenVideoIds = new Set();

  const pushSong = (track) => {
    if (!track || !track.youtubeId || seenVideoIds.has(track.youtubeId)) return;
    seenVideoIds.add(track.youtubeId);
    songs.push(track);
  };

  // 1. Parse dedicated Songs shelf first (cleanest official song ordering)
  const songSections =
    songsData?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  for (const sec of songSections) {
    const shelfItems = sec?.musicShelfRenderer?.contents || sec?.itemSectionRenderer?.contents || [];
    shelfItems.forEach((it, idx) => {
      const m = it?.musicResponsiveListItemRenderer;
      if (m) pushSong(parseYtmTrackRenderer(m, idx));
    });
  }

  // 2. Parse Unified search for Top Result Card, extra Songs/Videos, Albums, Artists, Playlists
  const albums = [];
  const seenAlbumIds = new Set();
  const artists = [];
  const seenArtistKeys = new Set();
  const playlists = [];
  const seenPlaylistIds = new Set();
  let topCardSong = null;
  let topCardIsVideo = false;
  let topCardArtist = null;

  const unifiedSections =
    unifiedData?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];

  for (const sec of unifiedSections) {
    if (sec.musicCardShelfRenderer) {
      const card = sec.musicCardShelfRenderer;
      const cardTitle = runsText(card.title?.runs);
      const cardSub = runsText(card.subtitle?.runs);
      const cardVid =
        card.onTap?.watchEndpoint?.videoId ||
        card.buttons?.find(b => b?.buttonRenderer?.command?.watchEndpoint?.videoId)?.buttonRenderer?.command?.watchEndpoint?.videoId ||
        null;
      const cardThumbs = card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
      const cardArt = upgradeYtmArtwork(cardThumbs[cardThumbs.length - 1]?.url || '', cardVid);

      if (cardVid) {
        topCardIsVideo = /\bvideo\b/i.test(cardSub);
        const segs = splitRunsSegments(card.subtitle?.runs || []);
        const durSeg = segs.find(s => isDurationToken(s.text));
        const artistSeg = segs.find(s => s.text.toLowerCase() !== 'song' && s.text.toLowerCase() !== 'video' && !isDurationToken(s.text));
        const { duration, durationMs } = parseDurationText(durSeg?.text);
        topCardSong = {
          id: `ytm-${cardVid}`,
          youtubeId: cardVid,
          trackId: cardVid,
          title: cardTitle || query,
          artist: artistSeg?.text || 'YouTube Music',
          primarySinger: (artistSeg?.text || 'YouTube Music').split(/[,&]/)[0].trim(),
          album: cardTitle || query,
          artwork: cardArt,
          audioUrl: '',
          duration,
          durationMs,
          releaseYear: '',
          language: '',
          genre: 'YouTube Music',
          plays: '',
          explicit: false,
          isFullLength: true,
          source: 'ytm',
          maxBitrate: '256kbps',
          quality: 'YT Music HD',
          lyrics: null
        };
        pushSong(topCardSong);
      } else if (card.onTap?.browseEndpoint?.browseId) {
        const browseId = card.onTap.browseEndpoint.browseId;
        const pageType = card.onTap.browseEndpoint.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
        if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' && cardTitle) {
          topCardArtist = {
            id: `artist-${browseId}`,
            browseId,
            name: cardTitle,
            avatar: cardArt,
            subscribers: cardSub.replace(/^Artist\s*•\s*/i, '') || 'Artist',
            verified: true
          };
          seenArtistKeys.add(cardTitle.toLowerCase());
          artists.push(topCardArtist);
        }
      }

      // Also capture nested songs inside the top card
      for (const subItem of (card.contents || [])) {
        if (subItem?.musicResponsiveListItemRenderer) {
          pushSong(parseYtmTrackRenderer(subItem.musicResponsiveListItemRenderer, songs.length));
        }
      }
      continue;
    }

    const rowNodes = [
      ...(sec.musicShelfRenderer?.contents || []),
      ...(sec.itemSectionRenderer?.contents || [])
    ];

    for (const node of rowNodes) {
      if (node.musicShelfRenderer?.contents) {
        rowNodes.push(...node.musicShelfRenderer.contents);
        continue;
      }
      const m = node?.musicResponsiveListItemRenderer;
      if (!m) continue;

      const vid = extractVideoIdFromRenderer(m);
      const browse = m.navigationEndpoint?.browseEndpoint;
      const browseId = browse?.browseId || '';
      const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
      const itemTitle = runsText(m.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
      const itemSub = runsText(m.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
      const thumbs = m.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
      const artwork = upgradeYtmArtwork(thumbs[thumbs.length - 1]?.url || '', vid);

      if (vid) {
        pushSong(parseYtmTrackRenderer(m, songs.length));
      } else if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' && itemTitle) {
        const key = itemTitle.toLowerCase();
        if (!seenArtistKeys.has(key)) {
          seenArtistKeys.add(key);
          artists.push({
            id: `artist-${browseId || key}`,
            browseId,
            name: itemTitle,
            avatar: artwork,
            subscribers: itemSub.replace(/^Artist\s*•\s*/i, '') || 'Artist',
            verified: true
          });
        }
      } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' && itemTitle && browseId) {
        if (!seenAlbumIds.has(browseId)) {
          seenAlbumIds.add(browseId);
          const segs = splitRunsSegments(m.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []);
          const yearSeg = segs.find(s => isYearToken(s.text));
          const artistSeg = segs.find(s => !['album', 'single', 'ep'].includes(s.text.toLowerCase()) && !isYearToken(s.text));
          albums.push({
            id: `album-${browseId}`,
            browseId,
            title: itemTitle,
            artist: artistSeg?.text || 'Album',
            artwork,
            releaseYear: yearSeg?.text || ''
          });
        }
      } else if (pageType === 'MUSIC_PAGE_TYPE_PLAYLIST' && itemTitle && browseId) {
        if (!seenPlaylistIds.has(browseId)) {
          seenPlaylistIds.add(browseId);
          playlists.push({
            id: `pl-${browseId}`,
            browseId,
            title: itemTitle,
            description: itemSub.replace(/^Playlist\s*•\s*/i, '') || 'YouTube Music Playlist',
            artwork,
            searchTerm: itemTitle
          });
        }
      }
    }
  }

  // Ensure artists & albums are also derived from songs when unified didn't include dedicated cards
  songs.forEach((song, i) => {
    const mainArtist = song.primarySinger;
    if (mainArtist && !seenArtistKeys.has(mainArtist.toLowerCase())) {
      seenArtistKeys.add(mainArtist.toLowerCase());
      artists.push({
        id: `artist-${mainArtist}-${i}`,
        name: mainArtist,
        avatar: song.artwork,
        subscribers: 'Artist',
        verified: true
      });
    }
    if (song.album && song.album !== song.title && !seenAlbumIds.has(song.album.toLowerCase())) {
      seenAlbumIds.add(song.album.toLowerCase());
      albums.push({
        id: `album-${song.album}-${i}`,
        title: song.album,
        artist: song.artist,
        artwork: song.artwork,
        releaseYear: song.releaseYear || ''
      });
    }
  });

  if (playlists.length === 0 && songs.length > 0) {
    playlists.push({
      id: 'ytm-search-radio',
      title: `${query.charAt(0).toUpperCase() + query.slice(1)} Radio`,
      description: `YouTube Music mix with ${songs.slice(0, 3).map(s => s.title).join(', ')}`,
      artwork: songs[0]?.artwork || DEFAULT_ARTWORK,
      trackCount: `${songs.length} Tracks`,
      songs: songs.slice(0, 15)
    });
  }

  const primarySong = (topCardIsVideo && songs.length > 0) ? songs[0] : (topCardSong || songs[0] || null);
  const topResult = primarySong
    ? {
        type: topCardArtist ? 'Artist / Song' : 'Song',
        title: primarySong.title,
        artist: primarySong.artist,
        album: primarySong.album,
        artwork: primarySong.artwork,
        songData: primarySong,
        verified: true,
        subscribers: primarySong.plays ? `${primarySong.plays} Plays` : 'YouTube Music'
      }
    : null;

  return {
    topResult,
    songs,
    albums: albums.slice(0, 12),
    artists: artists.slice(0, 12),
    playlists: playlists.slice(0, 12)
  };
}

export function parseYtmSuggestions(data) {
  const contents = data?.contents || [];
  const results = [];
  const seen = new Set();

  for (const section of contents) {
    const rows = section?.searchSuggestionsSectionRenderer?.contents || [];
    for (const row of rows) {
      let text = '';
      if (row.searchSuggestionRenderer) {
        text = runsText(row.searchSuggestionRenderer.suggestion?.runs);
      } else if (row.musicResponsiveListItemRenderer) {
        text = runsText(row.musicResponsiveListItemRenderer.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
      }
      const clean = text.trim();
      const key = clean.toLowerCase();
      if (clean && !seen.has(key)) {
        seen.add(key);
        results.push(clean);
      }
      if (results.length >= 8) return results;
    }
  }
  return results;
}

export function parseYtmNextQueue(nextData, seedTrack = null) {
  const tabs =
    nextData?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
  const queueContents =
    tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];

  const tracks = [];
  const seen = new Set();
  if (seedTrack?.youtubeId) seen.add(seedTrack.youtubeId);

  for (const item of queueContents) {
    const r = item?.playlistPanelVideoRenderer;
    if (!r || !r.videoId || seen.has(r.videoId)) continue;
    seen.add(r.videoId);

    const title = runsText(r.title?.runs) || 'Track';
    const bylineSegs = splitRunsSegments(r.longBylineText?.runs || r.shortBylineText?.runs || []);
    let artist = '';
    let album = '';
    let releaseYear = '';

    for (const seg of bylineSegs) {
      if (isYearToken(seg.text)) {
        releaseYear = seg.text;
        continue;
      }
      const isAlbum = seg.runs.some(
        x => x?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_ALBUM'
      );
      if (isAlbum && !album) {
        album = seg.text;
      } else if (!artist) {
        artist = seg.text;
      } else if (!album) {
        album = seg.text;
      }
    }

    const lenText = runsText(r.lengthText?.runs);
    const { duration, durationMs } = parseDurationText(lenText);
    const thumbs = r.thumbnail?.thumbnails || [];
    const artwork = upgradeYtmArtwork(thumbs[thumbs.length - 1]?.url || '', r.videoId);

    tracks.push({
      id: `ytm-${r.videoId}`,
      youtubeId: r.videoId,
      trackId: r.videoId,
      title,
      artist: artist || 'YouTube Music',
      primarySinger: (artist || 'YouTube Music').split(/[,&]/)[0].trim(),
      album: album || title,
      artwork,
      audioUrl: '',
      duration,
      durationMs,
      releaseYear,
      language: '',
      genre: 'YouTube Music',
      plays: '',
      explicit: false,
      isFullLength: true,
      source: 'ytm',
      maxBitrate: '256kbps',
      quality: 'YT Music HD',
      lyrics: null
    });
  }

  return tracks;
}

export function parseYtmBrowseTracks(browseData, fallbackTitle = 'Playlist') {
  const twoColHeader =
    browseData?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents?.[0]?.musicResponsiveHeaderRenderer ||
    null;
  const header =
    twoColHeader ||
    browseData?.header?.musicResponsiveHeaderRenderer ||
    browseData?.header?.musicDetailHeaderRenderer ||
    browseData?.header?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicDetailHeaderRenderer ||
    null;
  const title = runsText(header?.title?.runs) || fallbackTitle;
  const headerArtist = runsText(header?.straplineTextOne?.runs) || '';
  const headerThumbs =
    header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    header?.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    [];
  const headerArt = upgradeYtmArtwork(headerThumbs[headerThumbs.length - 1]?.url || '');

  const tracks = [];
  const seen = new Set();

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node.musicResponsiveListItemRenderer) {
      const parsed = parseYtmTrackRenderer(node.musicResponsiveListItemRenderer, tracks.length);
      if (parsed && !seen.has(parsed.youtubeId)) {
        seen.add(parsed.youtubeId);
        if (parsed.artwork === DEFAULT_ARTWORK && headerArt !== DEFAULT_ARTWORK) {
          parsed.artwork = headerArt;
        }
        if (title && title !== fallbackTitle && parsed.album === parsed.title) {
          parsed.album = title;
        }
        if (headerArtist && parsed.artist === 'YouTube Music') {
          parsed.artist = headerArtist;
          parsed.primarySinger = headerArtist.split(/[,&]/)[0].trim();
        }
        tracks.push(parsed);
      }
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(browseData?.contents);
  return { title, artwork: headerArt, tracks };
}

export function extractYtmConfigFromHtml(html) {
  if (!html || typeof html !== 'string') return { apiKey: '', visitorData: '' };
  const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1] || '';
  const visitorData = (html.match(/"VISITOR_DATA":"([^"]+)"/) || [])[1] || '';
  return { apiKey, visitorData };
}

export function pickBestYtmAudioFormat(playerData, preferredQuality = '320kbps') {
  const status = playerData?.playabilityStatus?.status || '';
  if (status && status !== 'OK') {
    return {
      ok: false,
      status,
      reason: playerData?.playabilityStatus?.reason || 'Stream unavailable',
      playableInEmbed: Boolean(playerData?.playabilityStatus?.playableInEmbed)
    };
  }

  const adaptive = playerData?.streamingData?.adaptiveFormats || [];
  const audioFormats = adaptive.filter(
    f => f && f.url && typeof f.mimeType === 'string' && f.mimeType.startsWith('audio/')
  );

  if (audioFormats.length === 0) {
    return {
      ok: false,
      status: status || 'NO_DIRECT_URL',
      reason: 'No direct audio URL returned',
      playableInEmbed: Boolean(playerData?.playabilityStatus?.playableInEmbed)
    };
  }

  // Prefer audio/mp4 (AAC-LC / HE-AAC) for universal ExoPlayer + HTML5 Audio + Safari compatibility
  const mp4Formats = audioFormats
    .filter(f => f.mimeType.includes('audio/mp4'))
    .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));

  const webmFormats = audioFormats
    .filter(f => f.mimeType.includes('audio/webm'))
    .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));

  let chosen = null;
  if (preferredQuality === '96kbps') {
    chosen = mp4Formats[mp4Formats.length - 1] || webmFormats[webmFormats.length - 1] || audioFormats[0];
  } else {
    chosen = mp4Formats[0] || webmFormats[0] || audioFormats[0];
  }

  const durationSeconds = Number(playerData?.videoDetails?.lengthSeconds) || 0;
  return {
    ok: true,
    url: chosen.url,
    mimeType: chosen.mimeType.split(';')[0].trim(),
    bitrate: Number(chosen.bitrate) || 128000,
    contentLength: Number(chosen.contentLength) || 0,
    durationSeconds,
    itag: chosen.itag
  };
}
