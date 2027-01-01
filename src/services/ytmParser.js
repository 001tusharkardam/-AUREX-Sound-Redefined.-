// Shared YouTube Music (Innertube) Request Payloads & Response Parsers
// Works identically in Node/Vercel APIs and Capacitor Android / Browser

export const YTM_WEB_REMIX_CLIENT = {
  clientName: 'WEB_REMIX',
  clientVersion: '1.20261213.16.00',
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
    if (url.includes('i.ytimg.com')) {
      return url
        .replace(/\/(?:mq|sd)?default\.jpg/i, '/hqdefault.jpg')
        .replace('http://', 'https://');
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

function isDateToken(str) {
  return /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d{1,2},\s+\d{4}$/i.test(String(str || '').trim());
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

  const typeLabels = new Set(['song', 'video', 'episode', 'podcast', 'audiobook', 'single', 'ep', 'album', 'live']);

  // Skip podcast episodes from music track results
  if (segments.some(s => {
    const l = s.text.toLowerCase();
    return l === 'episode' || l === 'podcast' || l === 'audiobook';
  })) {
    return null;
  }

  for (const seg of segments) {
    const lower = seg.text.toLowerCase();
    if (typeLabels.has(lower) || isDateToken(seg.text)) continue;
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
  const qLower = String(query || '').toLowerCase();
  const wantsRemixes = /\b(lofi|lo-fi|slowed|reverb|remix|mashup|8d|sped up)\b/i.test(qLower);

  const pushSong = (track) => {
    if (!track || !track.youtubeId || seenVideoIds.has(track.youtubeId)) return;
    seenVideoIds.add(track.youtubeId);
    songs.push(track);
  };

  // 1. Collect dedicated Songs tab tracks without dumping low-rank tail before Unified matches
  const tabSongs = [];
  const songSections =
    songsData?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  for (const sec of songSections) {
    const shelfItems = sec?.musicShelfRenderer?.contents || sec?.itemSectionRenderer?.contents || [];
    shelfItems.forEach((it, idx) => {
      const m = it?.musicResponsiveListItemRenderer;
      if (m) {
        const parsed = parseYtmTrackRenderer(m, idx);
        if (parsed) tabSongs.push(parsed);
      }
    });
  }

  // 2. Parse Unified ("All" tab) search for Top Card, ranked Songs/Videos, Albums, Artists, Playlists
  const albums = [];
  const seenAlbumIds = new Set();
  const artists = [];
  const seenArtistKeys = new Set();
  const playlists = [];
  const seenPlaylistIds = new Set();
  const unifiedSongs = [];
  const nestedCardSongs = [];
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
      const isEpisodeCard = /\b(episode|podcast|audiobook)\b/i.test(cardSub);

      if (cardVid && !isEpisodeCard) {
        topCardIsVideo = /\bvideo\b/i.test(cardSub);
        const segs = splitRunsSegments(card.subtitle?.runs || []);
        const durSeg = segs.find(s => isDurationToken(s.text));
        const artistSeg = segs.find(s => {
          const l = s.text.toLowerCase();
          return !['song', 'video', 'episode', 'podcast', 'single', 'ep', 'album'].includes(l) &&
            !isDurationToken(s.text) &&
            !isPlaysToken(s.text) &&
            !isDateToken(s.text);
        });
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

      // Collect nested items inside top card separately (avoid pushing fan slowed/remix ahead of real songs)
      for (const subItem of (card.contents || [])) {
        if (subItem?.musicResponsiveListItemRenderer) {
          const parsed = parseYtmTrackRenderer(subItem.musicResponsiveListItemRenderer, nestedCardSongs.length);
          if (parsed) nestedCardSongs.push(parsed);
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
        const parsed = parseYtmTrackRenderer(m, unifiedSongs.length);
        if (parsed) unifiedSongs.push(parsed);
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

  // Merge songs in authentic YouTube Music ranking:
  // Top anchor studio song -> Unified ("All" tab) matches -> Top card video -> Remaining Songs tab -> Nested card variants
  if (tabSongs[0]) pushSong(tabSongs[0]);
  if (topCardSong && !topCardIsVideo) pushSong(topCardSong);
  for (const s of unifiedSongs) pushSong(s);
  if (topCardSong) pushSong(topCardSong);
  if (wantsRemixes) {
    for (const s of nestedCardSongs) pushSong(s);
    for (const s of tabSongs.slice(1)) pushSong(s);
  } else {
    for (const s of tabSongs.slice(1)) pushSong(s);
    for (const s of nestedCardSongs) pushSong(s);
  }

  // Ensure artists & albums are also derived when Unified had minimal shelves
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

export function parseYtmTypedTab(tabData, type = 'songs', query = '') {
  if (type === 'songs' || type === 'videos') {
    return parseYtmSearchResponses({ songsData: tabData, unifiedData: null, query });
  }
  const sections =
    tabData?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  const albums = [];
  const seenAlbumIds = new Set();
  const artists = [];
  const seenArtistKeys = new Set();
  const playlists = [];
  const seenPlaylistIds = new Set();

  for (const sec of sections) {
    const items = [
      ...(sec?.musicShelfRenderer?.contents || []),
      ...(sec?.itemSectionRenderer?.contents || [])
    ];
    for (const it of items) {
      const m = it?.musicResponsiveListItemRenderer;
      if (!m) continue;
      const browse = m.navigationEndpoint?.browseEndpoint;
      const browseId = browse?.browseId || '';
      const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
      const title = runsText(m.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
      const sub = runsText(m.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
      const thumbs = m.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
      const artwork = upgradeYtmArtwork(thumbs[thumbs.length - 1]?.url || '');

      if (!title) continue;
      if (type === 'artists' || pageType === 'MUSIC_PAGE_TYPE_ARTIST') {
        const key = title.toLowerCase();
        if (!seenArtistKeys.has(key)) {
          seenArtistKeys.add(key);
          artists.push({
            id: `artist-${browseId || key}`,
            browseId,
            name: title,
            avatar: artwork,
            subscribers: sub.replace(/^Artist\s*•\s*/i, '') || 'Artist',
            verified: true
          });
        }
      } else if (type === 'albums' || pageType === 'MUSIC_PAGE_TYPE_ALBUM') {
        if (browseId && !seenAlbumIds.has(browseId)) {
          seenAlbumIds.add(browseId);
          const segs = splitRunsSegments(m.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []);
          const yearSeg = segs.find(s => isYearToken(s.text));
          const artistSeg = segs.find(s => !['album', 'single', 'ep'].includes(s.text.toLowerCase()) && !isYearToken(s.text));
          albums.push({
            id: `album-${browseId}`,
            browseId,
            title,
            artist: artistSeg?.text || 'Album',
            artwork,
            releaseYear: yearSeg?.text || ''
          });
        }
      } else if (type === 'playlists' || pageType === 'MUSIC_PAGE_TYPE_PLAYLIST') {
        if (browseId && !seenPlaylistIds.has(browseId)) {
          seenPlaylistIds.add(browseId);
          playlists.push({
            id: `pl-${browseId}`,
            browseId,
            title,
            description: sub.replace(/^Playlist\s*•\s*/i, '') || 'YouTube Music Playlist',
            artwork,
            searchTerm: title
          });
        }
      }
    }
  }

  return {
    topResult: null,
    songs: [],
    albums: albums.slice(0, 20),
    artists: artists.slice(0, 20),
    playlists: playlists.slice(0, 20)
  };
}

export function normMatchText(str) {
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

export function buildSaavnSearchQueries({ title = '', artist = '', album = '' }) {
  const normTitle = normMatchText(title);
  if (!normTitle || normTitle.length < 2) return [];
  const firstArtist = normMatchText(String(artist || '').split(/[,&]/)[0]);
  const cleanAlbum = normMatchText(album);
  const fromMatch = /\(\s*from\s+["']?([^"')]+)["']?\s*\)/i.exec(String(title || ''));
  const movieToken = fromMatch?.[1] ? normMatchText(fromMatch[1]) : '';
  return [...new Set([
    `${normTitle} ${firstArtist}`.trim(),
    movieToken ? `${normTitle} ${movieToken}`.trim() : null,
    (cleanAlbum && cleanAlbum !== normTitle) ? `${normTitle} ${cleanAlbum}`.trim() : null,
    normTitle
  ].filter(Boolean))].slice(0, 3);
}

export function scoreSaavnSongMatch(candidates = [], { title = '', artist = '', album = '', durationMs = 0 }) {
  const normTitle = normMatchText(title);
  if (!normTitle) return null;
  const cleanAlbum = normMatchText(album);
  const durSec = Math.round((Number(durationMs) || 0) / 1000);
  const wantWords = normTitle.split(' ').filter(Boolean);
  const artTokens = normMatchText(artist).split(' ').filter(w => w.length >= 3 && !/^(various|artists?|unknown)$/.test(w));
  const spamRe = /\b(lofi|lo fi|slowed|reverb|remix|mashup|8d|cover|karaoke|instrumental|unplugged|ringtone|flip)\b/;
  const variantRe = /\b(piano|version|reprise|sad version|male version|female version|lullaby)\b/;
  const queryHasSpam = spamRe.test(normTitle);
  const queryHasVariant = variantRe.test(normTitle);

  const ranked = candidates
    .filter(s => s?.more_info?.encrypted_media_url)
    .map(s => {
      const rawTitle = String(s.title || s.song || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      const rawLower = rawTitle.toLowerCase();
      const st = normMatchText(rawTitle);
      const sAlb = normMatchText(s.more_info?.album || s.album || '');
      const artistList = [
        ...(s.more_info?.artistMap?.primary_artists || []).map(x => x.name),
        ...(s.more_info?.artistMap?.featured_artists || []).map(x => x.name),
        ...(s.more_info?.artistMap?.artists || []).map(x => x.name),
        s.more_info?.singers || '',
        s.more_info?.music || ''
      ].filter(Boolean).join(' ');
      const sArt = normMatchText(artistList);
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

  const best = ranked[0];
  if (!best || best.score < 155 || (artTokens.length > 0 && best.artHits === 0)) {
    return null;
  }
  return best;
}

export function extractYtmConfigFromHtml(html) {
  if (!html || typeof html !== 'string') return { apiKey: '', visitorData: '', clientVersion: '' };
  const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1] || '';
  const visitorData = (html.match(/"VISITOR_DATA":"([^"]+)"/) || [])[1] || '';
  const clientVersion = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '';
  return { apiKey, visitorData, clientVersion };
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
