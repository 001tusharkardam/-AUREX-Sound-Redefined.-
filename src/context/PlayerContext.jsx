import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  searchMusic,
  fetchRelatedMusic,
  deduplicateTracks,
  extractDedupKeys,
  getCanonicalTitle,
  resolveStreamUrlByQuality,
  resolveTrackStream,
  getCachedTrackStream,
  warmYtUpcomingStreams,
  clearCachedYtmStream,
  markStreamUrlFailed,
  fetchYtBrowseCollection
} from '../services/musicApi';
import YouTubeEngine from '../components/YouTubeEngine';
import {
  computePersistedQueueWindow,
  resolveNextTrackCandidate,
  resolvePrevTrackCandidate,
  isTrackAlreadyInQueue
} from '../services/queueEngine';
import {
  DEFAULT_AUDIO_FX,
  EQ_BAND_FREQUENCIES,
  isDspModified,
  normalizeAudioFxConfig
} from '../services/audioEffects';
import { AurexAudio, isNativeAndroidAudio } from '../services/nativeAudio';
import { useAuth } from './AuthContext';

const PlayerContext = createContext();

const STORAGE_KEYS = {
  OWNER_ID: 'fm_v2_owner_id',
  HISTORY: 'fm_v2_history',
  LIKED: 'fm_v2_liked',
  PLAYLISTS: 'fm_v2_playlists',
  VOLUME: 'fm_v2_volume',
  QUALITY: 'fm_v2_quality',
  AUDIO_FX: 'fm_v2_audio_fx',
  LAST_SESSION: 'fm_v2_last_session'
};

function applyQualityToTrack(track, quality) {
  if (!track || !track.audioUrl) return track;
  const resolvedUrl = resolveStreamUrlByQuality(track.audioUrl, quality, track.maxBitrate || '320kbps');
  if (resolvedUrl === track.audioUrl) return track;
  return { ...track, audioUrl: resolvedUrl };
}

const MAX_BAD_URLS = 50;
const MAX_WARMED_URLS = 80;
const SESSION_SAVE_THROTTLE_MS = 5000;
const SILENT_UNLOCK_WAV_URI = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function getArtworkMimeType(url) {
  if (!url) return 'image/jpeg';
  const lower = url.toLowerCase();
  if (lower.includes('.webp')) return 'image/webp';
  if (lower.includes('.png')) return 'image/png';
  return 'image/jpeg';
}

function isLegacyCatalogTrack(track) {
  if (!track || typeof track !== 'object') return true;
  const id = String(track.id || '');
  return id.startsWith('local-') || id.startsWith('itunes-');
}

function stripLegacyCatalogTracks(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(item => !isLegacyCatalogTrack(item));
}

function addToBoundedSet(setRef, value, limit) {
  if (!value) return;
  const set = setRef.current;
  if (set.has(value)) return;
  if (set.size >= limit) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(value);
}

export function PlayerProvider({ children }) {
  const auth = useAuth();
  const authUser = auth?.user || null;
  const cloudPullCount = auth?.cloudPullCount ?? 0;
  const syncCloudLibrary = auth?.syncCloudLibrary;
  const isNative = useMemo(() => isNativeAndroidAudio(), []);
  // Maintain a single shared HTML5 Audio instance on Web/PWA (idle on Native Android where ExoPlayer runs)
  const audioRef = useRef(typeof Audio !== 'undefined' ? new Audio() : null);
  const ytBridgeRef = useRef(null);
  const webPlayModeRef = useRef('audio'); // 'audio' | 'iframe'
  const hasWebAudioUnlockedRef = useRef(false);
  const nativeRetryMapRef = useRef(new Map());
  const hasLocalPlaybackStartedRef = useRef(false);
  const lastLocalPlaybackAtRef = useRef(0);
  const nativeQueueEpochRef = useRef(0);
  const lastNativeEndedKeyRef = useRef('');
  const lastAppliedPullCountRef = useRef(-1);
  const handleNextTrackRef = useRef(null);

  const initialSession = useMemo(() => {
    const saved = readJsonStorage(STORAGE_KEYS.LAST_SESSION, null);
    if (!saved || !saved.track || !saved.track.title || isLegacyCatalogTrack(saved.track)) {
      if (saved) {
        try {
          localStorage.removeItem(STORAGE_KEYS.LAST_SESSION);
        } catch {
          // ignore storage failure
        }
      }
      return null;
    }
    const cleanQueue = stripLegacyCatalogTracks(saved.queue);
    const fixedIndex = cleanQueue.length > 0
      ? Math.max(0, cleanQueue.findIndex(item => item.id === saved.track.id))
      : 0;
    return {
      ...saved,
      queue: cleanQueue,
      currentIndex: fixedIndex
    };
  }, []);

  const [currentTrack, setCurrentTrack] = useState(() => initialSession?.track || null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => Number(initialSession?.currentTime) || 0);
  const [duration, setDuration] = useState(() => {
    if (initialSession?.duration && initialSession.duration > 0) return initialSession.duration;
    if (initialSession?.track?.durationMs) return Math.floor(initialSession.track.durationMs / 1000);
    return 210;
  });
  const [volume, setVolume] = useState(() => {
    try {
      const v = parseFloat(localStorage.getItem(STORAGE_KEYS.VOLUME));
      if (!isNaN(v) && v >= 0 && v <= 1) return v;
    } catch {
      // ignore storage failure
    }
    return 0.85;
  });
  const [isMuted, setIsMuted] = useState(false);

  // Playback Speed, Audio Quality, Studio EQ/DSP, Sleep Timer
  const [playbackRate, setPlaybackRateState] = useState(1.0);
  const [audioQuality, setAudioQualityState] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.QUALITY);
      if (saved === '320kbps' || saved === '160kbps' || saved === '96kbps') return saved;
    } catch {
      // ignore storage error
    }
    return '320kbps';
  });
  const [audioFx, setAudioFxState] = useState(() =>
    normalizeAudioFxConfig(readJsonStorage(STORAGE_KEYS.AUDIO_FX, DEFAULT_AUDIO_FX))
  );
  const [isAudioStudioOpen, setIsAudioStudioOpen] = useState(false);
  const [sleepTimer, setSleepTimer] = useState(null);
  const sleepTimerIntervalRef = useRef(null);
  const lastSleepMinsRef = useRef(null);
  const [isFullSongEngine] = useState(true);

  // Restore exact queue & position without resetting playlists on activity/tab recreation
  const [queue, setQueue] = useState(() => {
    if (Array.isArray(initialSession?.queue) && initialSession.queue.length > 0) {
      return initialSession.queue;
    }
    return [];
  });
  const [queueSource, setQueueSource] = useState(() => initialSession?.queueSource || 'Up Next');
  const [isPlaylistQueue, setIsPlaylistQueue] = useState(() => Boolean(initialSession?.isPlaylistQueue));

  // History starts cleanly empty unless user has actually listened to real live songs
  const [history, setHistory] = useState(() => {
    const saved = readJsonStorage(STORAGE_KEYS.HISTORY, null);
    const cleaned = stripLegacyCatalogTracks(saved);
    if (Array.isArray(saved) && cleaned.length !== saved.length) {
      try {
        localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(cleaned));
      } catch {
        // ignore storage error
      }
    }
    return cleaned;
  });

  const [currentIndex, setCurrentIndex] = useState(() => {
    const qLen = Array.isArray(initialSession?.queue) ? initialSession.queue.length : 0;
    const savedIdx = Number(initialSession?.currentIndex) || 0;
    return qLen > 0 ? Math.max(0, Math.min(savedIdx, qLen - 1)) : 0;
  });

  const [isShuffle, setIsShuffleState] = useState(() => Boolean(initialSession?.isShuffle));
  const [repeatMode, setRepeatModeState] = useState(() => {
    const m = initialSession?.repeatMode;
    return m === 'one' || m === 'all' || m === 'off' ? m : 'off';
  });
  const [isAutoplay, setIsAutoplay] = useState(true);

  // Liked tracks start cleanly empty until user actually likes songs
  const [likedTracks, setLikedTracks] = useState(() => {
    const saved = readJsonStorage(STORAGE_KEYS.LIKED, null);
    const cleaned = stripLegacyCatalogTracks(saved);
    if (Array.isArray(saved) && cleaned.length !== saved.length) {
      try {
        localStorage.setItem(STORAGE_KEYS.LIKED, JSON.stringify(cleaned));
      } catch {
        // ignore storage error
      }
    }
    return cleaned;
  });

  const likedTrackIds = useMemo(
    () => new Set(likedTracks.map(t => t.id)),
    [likedTracks]
  );

  // Custom User Playlists (persisted in localStorage)
  const [userPlaylists, setUserPlaylists] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.PLAYLISTS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.map(pl => ({
            ...pl,
            ...(Array.isArray(pl.songs) ? { songs: stripLegacyCatalogTracks(pl.songs) } : {}),
            ...(Array.isArray(pl.tracks) ? { tracks: stripLegacyCatalogTracks(pl.tracks) } : {})
          }));
        }
      }
    } catch {
      // ignore
    }
    return [];
  });

  const likedTracksRef = useRef(likedTracks);
  const userPlaylistsRef = useRef(userPlaylists);
  const historyRef = useRef(history);
  const didWarmInitialHistoryRef = useRef(false);
  useEffect(() => { likedTracksRef.current = likedTracks; }, [likedTracks]);
  useEffect(() => { userPlaylistsRef.current = userPlaylists; }, [userPlaylists]);
  useEffect(() => { historyRef.current = history; }, [history]);

  const pendingCloudPatchRef = useRef({});
  const cloudSyncTimerRef = useRef(null);
  const lastCloudPositionSyncAtRef = useRef(0);
  const lastAppliedCloudVersionRef = useRef(-1);
  const didFirstMigrationCheckRef = useRef(false);
  const prevAuthUidRef = useRef(authUser?.id || null);

  const flushCloudSync = useCallback(() => {
    if (cloudSyncTimerRef.current) {
      clearTimeout(cloudSyncTimerRef.current);
      cloudSyncTimerRef.current = null;
    }
    const patch = pendingCloudPatchRef.current;
    const keys = Object.keys(patch);
    if (keys.length === 0 || !syncCloudLibrary) return;
    pendingCloudPatchRef.current = {};
    syncCloudLibrary(patch);
  }, [syncCloudLibrary]);

  const queueCloudSync = useCallback((patch, immediate = false) => {
    if (!syncCloudLibrary || !patch || typeof patch !== 'object') return;
    pendingCloudPatchRef.current = {
      ...pendingCloudPatchRef.current,
      ...patch
    };
    if (immediate) {
      flushCloudSync();
      return;
    }
    if (cloudSyncTimerRef.current) {
      clearTimeout(cloudSyncTimerRef.current);
    }
    cloudSyncTimerRef.current = setTimeout(() => {
      flushCloudSync();
    }, 280);
  }, [flushCloudSync, syncCloudLibrary]);

  // Authoritative multi-device MongoDB Atlas sync & live cross-device updates
  useEffect(() => {
    const prevUid = prevAuthUidRef.current;
    const uid = authUser?.id || null;
    prevAuthUidRef.current = uid;

    if (!uid) {
      if (prevUid) {
        if (cloudSyncTimerRef.current) {
          clearTimeout(cloudSyncTimerRef.current);
          cloudSyncTimerRef.current = null;
        }
        pendingCloudPatchRef.current = {};
        lastAppliedCloudVersionRef.current = -1;
        didFirstMigrationCheckRef.current = false;
        queueMicrotask(() => {
          setLikedTracks([]);
          likedTracksRef.current = [];
          setUserPlaylists([]);
          userPlaylistsRef.current = [];
          setHistory([]);
          historyRef.current = [];
        });
      }
      return;
    }

    if (prevUid && prevUid !== uid) {
      pendingCloudPatchRef.current = {};
      lastAppliedCloudVersionRef.current = -1;
      didFirstMigrationCheckRef.current = false;
    }

    try {
      localStorage.setItem(STORAGE_KEYS.OWNER_ID, uid);
    } catch {
      // ignore
    }

    const cloudVersion = Number(authUser.syncVersion) || 0;
    const cloudLiked = stripLegacyCatalogTracks(authUser.likedTracks);
    const cloudPlaylists = (Array.isArray(authUser.userPlaylists) ? authUser.userPlaylists : []).map(pl => ({
      ...pl,
      ...(Array.isArray(pl.songs) ? { songs: stripLegacyCatalogTracks(pl.songs) } : {}),
      ...(Array.isArray(pl.tracks) ? { tracks: stripLegacyCatalogTracks(pl.tracks) } : {})
    }));
    const cloudHistory = stripLegacyCatalogTracks(authUser.history);
    const rawCloudSession = authUser.lastSession && authUser.lastSession.track ? authUser.lastSession : null;
    const cloudSession = rawCloudSession && !isLegacyCatalogTrack(rawCloudSession.track)
      ? rawCloudSession
      : null;
    const cloudAudio = authUser.audioSettings && typeof authUser.audioSettings === 'object' ? authUser.audioSettings : null;

    // Upgrade migration: if brand-new cloud record has never synced yet, upload pre-existing device data once
    if (
      !didFirstMigrationCheckRef.current &&
      cloudVersion === 0 &&
      !authUser.libraryUpdatedAt &&
      cloudLiked.length === 0 &&
      cloudPlaylists.length === 0 &&
      cloudHistory.length === 0 &&
      !cloudSession
    ) {
      didFirstMigrationCheckRef.current = true;
      lastAppliedCloudVersionRef.current = 0;

      const hasLocalData =
        likedTracksRef.current.length > 0 ||
        userPlaylistsRef.current.length > 0 ||
        historyRef.current.length > 0 ||
        Boolean(currentTrackRef.current);

      if (hasLocalData) {
        const curTrack = currentTrackRef.current;
        const rawQueue = queueRef.current || [];
        const rawIdx = currentIndexRef.current || 0;
        const { queue: savedQueue, currentIndex: savedIdx } = computePersistedQueueWindow(rawQueue, rawIdx, 25);
        queueCloudSync({
          likedTracks: likedTracksRef.current,
          userPlaylists: userPlaylistsRef.current,
          history: historyRef.current,
          ...(curTrack
            ? {
                lastSession: {
                  track: curTrack,
                  currentTime: currentTimeRef.current || 0,
                  duration: durationRef.current || 210,
                  queue: savedQueue,
                  currentIndex: savedIdx,
                  queueSource: queueSourceRef.current || 'Up Next',
                  isPlaylistQueue: Boolean(isPlaylistQueueRef.current),
                  isShuffle: Boolean(isShuffleRef.current),
                  repeatMode: repeatModeRef.current || 'off',
                  updatedAt: Date.now()
                }
              }
            : {}),
          audioSettings: {
            quality: audioQualityRef.current,
            volume: volumeRef.current,
            audioFx: audioFxRef.current
          }
        }, true);
        return;
      }
    }

    if (lastAppliedCloudVersionRef.current >= cloudVersion && lastAppliedPullCountRef.current === cloudPullCount) return;
    if (lastAppliedPullCountRef.current === cloudPullCount && !prevUid && lastAppliedCloudVersionRef.current >= 0) {
      // Ignore self-echo from our own syncCloudLibrary push so in-flight Next/Prev playback never snaps back
      lastAppliedCloudVersionRef.current = Math.max(lastAppliedCloudVersionRef.current, cloudVersion);
      return;
    }
    if (Object.keys(pendingCloudPatchRef.current).length > 0) return;

    didFirstMigrationCheckRef.current = true;
    lastAppliedCloudVersionRef.current = cloudVersion;
    lastAppliedPullCountRef.current = cloudPullCount;

    queueMicrotask(() => {
      setLikedTracks(cloudLiked);
      likedTracksRef.current = cloudLiked;
      try {
        localStorage.setItem(STORAGE_KEYS.LIKED, JSON.stringify(cloudLiked));
      } catch {
        // ignore
      }

      setUserPlaylists(cloudPlaylists);
      userPlaylistsRef.current = cloudPlaylists;
      try {
        localStorage.setItem(STORAGE_KEYS.PLAYLISTS, JSON.stringify(cloudPlaylists));
      } catch {
        // ignore
      }

      setHistory(cloudHistory);
      historyRef.current = cloudHistory;
      try {
        localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(cloudHistory));
      } catch {
        // ignore
      }

      const nextQuality =
        cloudAudio && ['320kbps', '160kbps', '96kbps'].includes(cloudAudio.quality)
          ? cloudAudio.quality
          : audioQualityRef.current;

      if (cloudAudio) {
        if (nextQuality !== audioQualityRef.current) {
          setAudioQualityState(nextQuality);
          audioQualityRef.current = nextQuality;
          try {
            localStorage.setItem(STORAGE_KEYS.QUALITY, nextQuality);
          } catch {
            // ignore
          }
        }
        if (typeof cloudAudio.volume === 'number' && !isNaN(cloudAudio.volume)) {
          const safeVol = Math.max(0, Math.min(1, cloudAudio.volume));
          setVolume(safeVol);
          volumeRef.current = safeVol;
          setIsMuted(safeVol === 0);
          isMutedRef.current = safeVol === 0;
          if (!isNative && audioRef.current) {
            audioRef.current.volume = safeVol;
          }
          try {
            localStorage.setItem(STORAGE_KEYS.VOLUME, String(safeVol));
          } catch {
            // ignore
          }
        }
        if (cloudAudio.audioFx && typeof cloudAudio.audioFx === 'object') {
          const nextFx = normalizeAudioFxConfig(cloudAudio.audioFx);
          setAudioFxState(nextFx);
          audioFxRef.current = nextFx;
          try {
            localStorage.setItem(STORAGE_KEYS.AUDIO_FX, JSON.stringify(nextFx));
          } catch {
            // ignore
          }
        }
      }

      // Apply cloud lastSession ONLY on cold launch / fresh login before user has started local playback on this device
      const allowCloudSessionRestore =
        !hasLocalPlaybackStartedRef.current &&
        !isPlayingRef.current &&
        !isSwitchingTrackRef.current &&
        (Date.now() - lastLocalPlaybackAtRef.current > 15000);

      if (cloudSession && cloudSession.track && !isLegacyCatalogTrack(cloudSession.track) && allowCloudSessionRestore) {
        const cleanedCloudQueue = stripLegacyCatalogTracks(cloudSession.queue);
        const rawQueue = cleanedCloudQueue.length > 0
          ? cleanedCloudQueue
          : [cloudSession.track];
        const hydratedQueue = rawQueue.map(item => applyQualityToTrack(item, nextQuality));
        const matchedIdx = hydratedQueue.findIndex(item => item.id === cloudSession.track.id);
        const hydratedIdx = matchedIdx !== -1
          ? matchedIdx
          : Math.max(0, Math.min(Number(cloudSession.currentIndex) || 0, hydratedQueue.length - 1));
        const hydratedTrack = applyQualityToTrack(cloudSession.track, nextQuality);
        const trackChanged = currentTrackRef.current?.id !== hydratedTrack.id;

        setCurrentTrack(hydratedTrack);
        currentTrackRef.current = hydratedTrack;
        setQueue(hydratedQueue);
        queueRef.current = hydratedQueue;
        setCurrentIndex(hydratedIdx);
        currentIndexRef.current = hydratedIdx;
        setQueueSource(cloudSession.queueSource || 'Up Next');
        queueSourceRef.current = cloudSession.queueSource || 'Up Next';
        setIsPlaylistQueue(Boolean(cloudSession.isPlaylistQueue));
        isPlaylistQueueRef.current = Boolean(cloudSession.isPlaylistQueue);

        const nextShuffle = Boolean(cloudSession.isShuffle);
        setIsShuffleState(nextShuffle);
        isShuffleRef.current = nextShuffle;

        const nextRepeat = ['one', 'all', 'off'].includes(cloudSession.repeatMode) ? cloudSession.repeatMode : 'off';
        setRepeatModeState(nextRepeat);
        repeatModeRef.current = nextRepeat;

        const nextTime = Math.max(0, Number(cloudSession.currentTime) || 0);
        const nextDur = Number(cloudSession.duration) > 0
          ? Number(cloudSession.duration)
          : (hydratedTrack.durationMs ? Math.floor(hydratedTrack.durationMs / 1000) : 210);
        setCurrentTime(nextTime);
        currentTimeRef.current = nextTime;
        setDuration(nextDur);
        durationRef.current = nextDur;
        pendingResumeTimeRef.current = nextTime > 0 ? nextTime : null;

        if (!isNative && audioRef.current && audioRef.current.paused) {
          if (trackChanged) {
            audioRef.current.removeAttribute('src');
            audioRef.current.load();
          } else if (
            audioRef.current.readyState >= 1 &&
            Math.abs((audioRef.current.currentTime || 0) - nextTime) > 2
          ) {
            try {
              audioRef.current.currentTime = nextTime;
            } catch {
              // ignore seek error on unloaded metadata
            }
          }
        } else if (isNative) {
          const hydratedTracksReady = hydratedQueue.filter(item => Boolean(item?.audioUrl));
          if (trackChanged && hydratedTracksReady.length > 0) {
            const safeExoIdx = Math.max(0, hydratedTracksReady.findIndex(item => item.id === hydratedTrack.id));
            AurexAudio.setQueueAndPlay({
              tracks: hydratedTracksReady,
              startIndex: safeExoIdx,
              startPositionSec: nextTime,
              autoPlay: false,
              shuffle: nextShuffle,
              repeatMode: nextRepeat,
              playbackRate: playbackRateRef.current || 1.0,
              volume: volumeRef.current
            }).catch(() => {});
          } else if (!trackChanged && Math.abs((currentTimeRef.current || 0) - nextTime) > 2) {
            AurexAudio.seekTo({ seconds: nextTime }).catch(() => {});
          }
        }

        try {
          localStorage.setItem(STORAGE_KEYS.LAST_SESSION, JSON.stringify({
            ...cloudSession,
            track: hydratedTrack,
            queue: hydratedQueue,
            currentIndex: hydratedIdx
          }));
        } catch {
          // ignore
        }
      }
    });
  }, [authUser, cloudPullCount, isNative, queueCloudSync]);

  // Related Tracks and Radio metadata
  const [relatedData, setRelatedData] = useState({
    moreFromArtist: [],
    youMightLike: [],
    similarArtists: [],
    artistBio: ''
  });

  // UI Views & Toast
  const [isExpandedPlayerOpen, setIsExpandedPlayerOpen] = useState(false);
  const [expandedTab, setExpandedTab] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth <= 768 ? 'player' : 'upNext'
  );
  const [toastMessage, setToastMessage] = useState(null);
  const toastTimeoutRef = useRef(null);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchResults, setSearchResults] = useState({
    topResult: null,
    songs: [],
    albums: [],
    artists: [],
    playlists: []
  });
  const [activeFilter, setActiveFilterState] = useState('all');

  // Refs synced cleanly to eliminate stale closures inside audio/MediaSession callbacks
  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  const isShuffleRef = useRef(isShuffle);
  const repeatModeRef = useRef(repeatMode);
  const isAutoplayRef = useRef(isAutoplay);
  const currentTrackRef = useRef(currentTrack);
  const isPlayingRef = useRef(isPlaying);
  const sleepTimerRef = useRef(sleepTimer);
  const playbackRateRef = useRef(playbackRate);
  const volumeRef = useRef(volume);
  const isMutedRef = useRef(isMuted);
  const audioQualityRef = useRef(audioQuality);
  const audioFxRef = useRef(audioFx);
  const currentTimeRef = useRef(currentTime);
  const durationRef = useRef(duration);
  const isPlaylistQueueRef = useRef(isPlaylistQueue);
  const queueSourceRef = useRef(queueSource);
  const likedTrackIdsRef = useRef(likedTrackIds);

  useEffect(() => { queueRef.current = queue; }, [queue]);
  useEffect(() => { currentIndexRef.current = currentIndex; }, [currentIndex]);
  useEffect(() => { isShuffleRef.current = isShuffle; }, [isShuffle]);
  useEffect(() => { repeatModeRef.current = repeatMode; }, [repeatMode]);
  useEffect(() => { isAutoplayRef.current = isAutoplay; }, [isAutoplay]);
  useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { sleepTimerRef.current = sleepTimer; }, [sleepTimer]);
  useEffect(() => { playbackRateRef.current = playbackRate; }, [playbackRate]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => { isMutedRef.current = isMuted; }, [isMuted]);
  useEffect(() => { audioQualityRef.current = audioQuality; }, [audioQuality]);
  useEffect(() => { audioFxRef.current = audioFx; }, [audioFx]);
  useEffect(() => { currentTimeRef.current = currentTime; }, [currentTime]);
  useEffect(() => { durationRef.current = duration; }, [duration]);
  useEffect(() => { isPlaylistQueueRef.current = isPlaylistQueue; }, [isPlaylistQueue]);
  useEffect(() => { queueSourceRef.current = queueSource; }, [queueSource]);
  useEffect(() => { likedTrackIdsRef.current = likedTrackIds; }, [likedTrackIds]);

  // Anti-repeat, shuffle navigation history, caching, and switch lifecycle refs
  const playedKeysRef = useRef(
    new Set(initialSession?.track ? extractDedupKeys(initialSession.track) : [])
  );
  const playedOrderRef = useRef(initialSession?.track ? [initialSession.track] : []);
  const visitedShuffleIndicesRef = useRef(
    new Set([Math.max(0, Number(initialSession?.currentIndex) || 0)])
  );
  const shuffleNavHistoryRef = useRef([]);
  const badUrlsRef = useRef(new Set());
  const warmedArtUrlsRef = useRef(new Set());
  const warmedHeadUrlsRef = useRef(new Set());
  const warmedSwAudioUrlsRef = useRef(new Set());
  const playRequestIdRef = useRef(0);
  const searchRequestIdRef = useRef(0);
  const searchAbortRef = useRef(null);
  const radioFetchSeedRef = useRef(null);
  const isSwitchingTrackRef = useRef(false);
  const switchGuardTimerRef = useRef(null);
  const audioPrefetchTimerRef = useRef(null);
  const audioPrefetchAbortRef = useRef(null);
  const webAudioGraphRef = useRef(null);
  const webFallbackUriRef = useRef(null);
  const consecutiveErrorCountRef = useRef(0);
  const lastPositionSyncAtRef = useRef(0);
  const pendingResumeTimeRef = useRef(
    initialSession?.track && Number(initialSession.currentTime) > 0
      ? Number(initialSession.currentTime)
      : null
  );
  const lastSessionSaveAtRef = useRef(0);

  const applyWebAudioDsp = useCallback((fxInput, allowCreate = false) => {
    if (isNative) return;
    const fx = normalizeAudioFxConfig(fxInput || audioFxRef.current);
    const audio = audioRef.current;
    if (!audio) return;

    let graph = webAudioGraphRef.current;
    if (!graph) {
      if (!allowCreate && !isDspModified(fx)) return;
      const AudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      if (!AudioCtx) return;
      try {
        // Ensure CORS attribute is bound cleanly if DSP requires WebAudio capture
        if (audio.crossOrigin !== 'anonymous') {
          const curSrc = audio.src;
          const wasPlaying = !audio.paused;
          const curTime = audio.currentTime || 0;
          audio.crossOrigin = 'anonymous';
          if (curSrc && curSrc !== 'about:blank') {
            pendingResumeTimeRef.current = curTime;
            audio.src = curSrc;
            if (wasPlaying) audio.play().catch(() => {});
          }
        }
        const ctx = new AudioCtx();
        const source = ctx.createMediaElementSource(audio);
        const filters = EQ_BAND_FREQUENCIES.map((band) => {
          const bq = ctx.createBiquadFilter();
          bq.type = band.type;
          bq.frequency.value = band.freq;
          if (band.type === 'peaking') bq.Q.value = 1.25;
          bq.gain.value = 0;
          return bq;
        });

        const bassFilter = ctx.createBiquadFilter();
        bassFilter.type = 'lowshelf';
        bassFilter.frequency.value = 75;
        bassFilter.gain.value = 0;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = 0;
        compressor.knee.value = 18;
        compressor.ratio.value = 1;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.22;

        const makeupGain = ctx.createGain();
        makeupGain.gain.value = 1.0;

        let head = source;
        filters.forEach((node) => {
          head.connect(node);
          head = node;
        });
        head.connect(bassFilter);
        bassFilter.connect(compressor);
        compressor.connect(makeupGain);
        makeupGain.connect(ctx.destination);

        graph = { ctx, filters, bassFilter, compressor, makeupGain };
        webAudioGraphRef.current = graph;
      } catch (err) {
        console.warn('Web Audio DSP unavailable:', err?.message || err);
        return;
      }
    }

    if (graph.ctx.state === 'suspended') {
      graph.ctx.resume().catch(() => {});
    }

    graph.filters.forEach((node, idx) => {
      node.gain.value = fx.eqEnabled ? (fx.bands[idx] || 0) : 0;
    });
    graph.bassFilter.gain.value = fx.eqEnabled ? ((fx.bassBoost || 0) / 100) * 7.5 : 0;

    if (fx.loudnessNorm) {
      graph.compressor.threshold.value = -16;
      graph.compressor.knee.value = 14;
      graph.compressor.ratio.value = 3.2;
      graph.makeupGain.gain.value = 1.25;
    } else {
      graph.compressor.threshold.value = 0;
      graph.compressor.ratio.value = 1;
      graph.makeupGain.gain.value = 1.0;
    }
  }, [isNative]);

  const syncNativeAudioFx = useCallback((fxInput) => {
    if (!isNative) return;
    const fx = normalizeAudioFxConfig(fxInput || audioFxRef.current);
    AurexAudio.setAudioEffects({
      eqEnabled: fx.eqEnabled,
      bands: fx.bands,
      bassBoost: fx.bassBoost,
      loudnessNorm: fx.loudnessNorm
    }).catch(() => {});
  }, [isNative]);

  const updateAudioFx = useCallback((updater) => {
    setAudioFxState(prev => {
      const nextRaw = typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
      const next = normalizeAudioFxConfig(nextRaw);
      audioFxRef.current = next;
      try {
        localStorage.setItem(STORAGE_KEYS.AUDIO_FX, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      if (isNative) {
        syncNativeAudioFx(next);
      } else {
        applyWebAudioDsp(next, isDspModified(next));
      }
      queueCloudSync({
        audioSettings: {
          quality: audioQualityRef.current,
          volume: volumeRef.current,
          audioFx: next
        }
      });
      return next;
    });
  }, [applyWebAudioDsp, isNative, queueCloudSync, syncNativeAudioFx]);

  const clearSwitchGuard = useCallback(() => {
    isSwitchingTrackRef.current = false;
    if (switchGuardTimerRef.current) {
      clearTimeout(switchGuardTimerRef.current);
      switchGuardTimerRef.current = null;
    }
  }, []);

  const persistLastSession = useCallback((override = {}, syncToCloud = true) => {
    const track = 'track' in override ? override.track : currentTrackRef.current;
    if (!track) return;
    try {
      const rawQueue = override.queue !== undefined ? override.queue : queueRef.current;
      const rawIndex = override.currentIndex !== undefined ? override.currentIndex : currentIndexRef.current;
      const { queue: savedQueue, currentIndex: savedIdx } = computePersistedQueueWindow(rawQueue, rawIndex, 25);

      const payload = {
        track,
        currentTime: override.currentTime !== undefined ? override.currentTime : currentTimeRef.current,
        duration: override.duration !== undefined ? override.duration : durationRef.current,
        queue: savedQueue,
        currentIndex: savedIdx,
        queueSource: override.queueSource !== undefined ? override.queueSource : queueSourceRef.current,
        isPlaylistQueue: override.isPlaylistQueue !== undefined ? override.isPlaylistQueue : isPlaylistQueueRef.current,
        isShuffle: override.isShuffle !== undefined ? override.isShuffle : isShuffleRef.current,
        repeatMode: override.repeatMode !== undefined ? override.repeatMode : repeatModeRef.current,
        updatedAt: Date.now()
      };
      localStorage.setItem(STORAGE_KEYS.LAST_SESSION, JSON.stringify(payload));
      if (syncToCloud) {
        lastCloudPositionSyncAtRef.current = Date.now();
        queueCloudSync({ lastSession: payload });
      }
    } catch {
      // ignore storage quota errors
    }
  }, [queueCloudSync]);

  const syncMediaSessionMetadata = useCallback((track, stateOverride = null) => {
    if (typeof window === 'undefined' || !('mediaSession' in navigator) || !track) return;
    try {
      const artUrl = track.artwork || '/aurex-logo.png';
      const mimeType = getArtworkMimeType(artUrl);
      const artworkList = artUrl
        ? [
            { src: artUrl, sizes: '512x512', type: mimeType },
            { src: artUrl, sizes: '256x256', type: mimeType },
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png' }
          ]
        : [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }];

      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Unknown Track',
        artist: track.artist || 'AUREX',
        album: track.album || 'AUREX',
        artwork: artworkList
      });
      if (stateOverride) {
        navigator.mediaSession.playbackState = stateOverride;
      }
    } catch {
      // ignore unsupported mediaSession browsers
    }
  }, []);

  const syncMediaSessionPosition = useCallback((posSeconds, durSeconds, rate = playbackRateRef.current) => {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;
    if (typeof navigator.mediaSession.setPositionState !== 'function') return;
    try {
      const safeDur = Number(durSeconds);
      if (!safeDur || !Number.isFinite(safeDur) || safeDur <= 0) return;
      const safePos = Math.max(0, Math.min(Number(posSeconds) || 0, safeDur));
      navigator.mediaSession.setPositionState({
        duration: safeDur,
        playbackRate: rate || 1,
        position: safePos
      });
    } catch {
      // ignore invalid range during transition
    }
  }, []);

  const requestSwAudioPrecache = useCallback((url) => {
    if (!url || warmedSwAudioUrlsRef.current.has(url)) return;
    if (typeof navigator === 'undefined' || !navigator.serviceWorker?.controller) return;
    addToBoundedSet(warmedSwAudioUrlsRef, url, MAX_WARMED_URLS);
    try {
      navigator.serviceWorker.controller.postMessage({ type: 'PRECACHE_AUDIO', url });
    } catch {
      // ignore postMessage failures
    }
  }, []);

  const scheduleAdjacentAudioPrefetch = useCallback((queueSnapshot, idx) => {
    if (audioPrefetchTimerRef.current) {
      clearTimeout(audioPrefetchTimerRef.current);
      audioPrefetchTimerRef.current = null;
    }
    if (audioPrefetchAbortRef.current) {
      audioPrefetchAbortRef.current.abort();
      audioPrefetchAbortRef.current = null;
    }
    if (!Array.isArray(queueSnapshot) || queueSnapshot.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const candidates = [queueSnapshot[idx + 1], queueSnapshot[idx - 1]]
      .map(t => t?.audioUrl)
      .filter(u => u && !badUrlsRef.current.has(u) && !warmedHeadUrlsRef.current.has(u));

    if (candidates.length === 0) return;

    audioPrefetchTimerRef.current = setTimeout(() => {
      const controller = new AbortController();
      audioPrefetchAbortRef.current = controller;
      candidates.forEach(url => {
        addToBoundedSet(warmedHeadUrlsRef, url, MAX_WARMED_URLS);
        fetch(url, {
          mode: 'cors',
          headers: { Range: 'bytes=0-262143' },
          signal: controller.signal
        }).catch(() => {});
      });
    }, 450);
  }, []);

  // Pre-warm nearby artworks once per URL so notification Next & Prev never flash empty artwork
  useEffect(() => {
    if (typeof Image === 'undefined' || !Array.isArray(queue) || queue.length === 0) return;
    const nearby = [
      queue[currentIndex - 1],
      queue[currentIndex],
      queue[currentIndex + 1],
      queue[currentIndex + 2]
    ].filter(Boolean);

    nearby.forEach(item => {
      if (item.artwork && !warmedArtUrlsRef.current.has(item.artwork)) {
        addToBoundedSet(warmedArtUrlsRef, item.artwork, MAX_WARMED_URLS);
        const img = new Image();
        img.decoding = 'async';
        img.src = item.artwork;
      }
    });
  }, [queue, currentIndex]);

  const recordPlayedTrack = useCallback((track) => {
    if (!track) return;
    if (playedOrderRef.current.length >= 65) {
      const kept = playedOrderRef.current.slice(-30);
      playedOrderRef.current = kept;
      const freshSet = new Set();
      kept.forEach(t => extractDedupKeys(t).forEach(k => freshSet.add(k)));
      playedKeysRef.current = freshSet;
    }
    playedOrderRef.current.push(track);
    extractDedupKeys(track).forEach(k => playedKeysRef.current.add(k));
  }, []);

  const recordHistoryTrack = useCallback((track) => {
    if (!track) return;
    setHistory(prev => {
      const targetCanon = getCanonicalTitle(track.title);
      const filtered = prev.filter(
        t => t.id !== track.id && getCanonicalTitle(t.title) !== targetCanon
      );
      const updated = [track, ...filtered].slice(0, 30);
      historyRef.current = updated;
      try {
        localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(updated));
      } catch {
        // ignore quota errors
      }
      queueCloudSync({ history: updated });
      return updated;
    });
  }, [queueCloudSync]);

  const syncNativeUpcomingWindow = useCallback((startIndex, queueSnapshot, expectedTrackId, epochSnapshot) => {
    if (!isNative || !Array.isArray(queueSnapshot) || !expectedTrackId) return;
    const rawSlice = queueSnapshot.slice(startIndex + 1, startIndex + 9);
    if (rawSlice.length === 0) return;

    const needsWarm = rawSlice.some(t => t?.youtubeId && !t?.audioUrl);
    const activeQuality = audioQualityRef.current;

    const pushUpcoming = (resolvedList) => {
      if (nativeQueueEpochRef.current !== epochSnapshot) return;
      if (currentTrackRef.current?.id !== expectedTrackId) return;

      const mapById = new Map((resolvedList || []).filter(Boolean).map(w => [w.id, w]));
      const latestQ = mapById.size > 0
        ? (queueRef.current || []).map(item => mapById.get(item.id) || item)
        : (queueRef.current || []);

      if (mapById.size > 0) {
        setQueue(latestQ);
        queueRef.current = latestQ;
      }

      const liveCurIdx = Math.max(0, latestQ.findIndex(item => item.id === expectedTrackId));
      const consecutiveReady = [];
      for (let i = liveCurIdx + 1; i < latestQ.length; i++) {
        const candidate = latestQ[i];
        if (!candidate?.audioUrl) break;
        consecutiveReady.push(candidate);
      }

      AurexAudio.replaceUpcoming({
        expectedCurrentMediaId: expectedTrackId,
        tracks: consecutiveReady
      }).catch(() => {});
    };

    if (!needsWarm) {
      pushUpcoming([]);
      return;
    }

    warmYtUpcomingStreams(rawSlice, activeQuality, 8)
      .then((warmed) => {
        pushUpcoming(warmed);
      })
      .catch(() => {});
  }, [isNative]);

  // Preload restored last-played track metadata + OS MediaSession on initial mount without autoplaying
  useEffect(() => {
    if (isNative) {
      let mounted = true;
      let stateSub = null;
      let errorSub = null;

      const applyNativeState = (state) => {
        if (!mounted || !state) return;
        const curQ = queueRef.current || [];
        const rawIdx = typeof state.currentIndex === 'number' ? state.currentIndex : 0;
        let resolvedIdx = rawIdx;
        let resolvedTrack = curQ[rawIdx];

        if (state.mediaId && (!resolvedTrack || (resolvedTrack.id !== state.mediaId && resolvedTrack.audioUrl !== state.mediaId))) {
          const foundIdx = curQ.findIndex(t => t.id === state.mediaId || t.audioUrl === state.mediaId);
          if (foundIdx !== -1) {
            resolvedIdx = foundIdx;
            resolvedTrack = curQ[foundIdx];
          }
        }

        if (!resolvedTrack && state.hasMedia && state.title) {
          resolvedTrack = {
            id: state.mediaId || `native-${rawIdx}`,
            title: state.title,
            artist: state.artist || 'AUREX',
            album: state.album || 'AUREX',
            artwork: state.artwork || '/aurex-logo.png',
            audioUrl: ''
          };
        }

        let didTrackChange = false;
        if (resolvedTrack) {
          didTrackChange = currentTrackRef.current?.id !== resolvedTrack.id;
          if (resolvedIdx !== currentIndexRef.current && resolvedIdx >= 0 && resolvedIdx < curQ.length) {
            setCurrentIndex(resolvedIdx);
            currentIndexRef.current = resolvedIdx;
          }
          if (didTrackChange) {
            lastNativeEndedKeyRef.current = '';
            setCurrentTrack(resolvedTrack);
            currentTrackRef.current = resolvedTrack;
            if (resolvedTrack.durationMs && !(typeof state.durationSec === 'number' && state.durationSec > 0)) {
              const estDur = Math.floor(resolvedTrack.durationMs / 1000);
              setDuration(estDur);
              durationRef.current = estDur;
            }
            recordPlayedTrack(resolvedTrack);
            recordHistoryTrack(resolvedTrack);
            syncNativeUpcomingWindow(resolvedIdx, curQ, resolvedTrack.id, nativeQueueEpochRef.current);
          }
        }

        if (state.actuallyPlaying === true || state.playbackState === 4) {
          clearSwitchGuard();
        }
        if (typeof state.isPlaying === 'boolean') {
          setIsPlaying(state.isPlaying);
          isPlayingRef.current = state.isPlaying;
        }
        if (typeof state.isBuffering === 'boolean') {
          setIsBuffering(state.isBuffering);
        }
        if (typeof state.currentTimeSec === 'number' && !isNaN(state.currentTimeSec)) {
          setCurrentTime(state.currentTimeSec);
          currentTimeRef.current = state.currentTimeSec;
        }
        if (typeof state.durationSec === 'number' && state.durationSec > 0) {
          setDuration(state.durationSec);
          durationRef.current = state.durationSec;
        }
        if (typeof state.shuffle === 'boolean' && state.shuffle !== isShuffleRef.current) {
          setIsShuffleState(state.shuffle);
          isShuffleRef.current = state.shuffle;
        }
        if (state.repeatMode && state.repeatMode !== repeatModeRef.current) {
          setRepeatModeState(state.repeatMode);
          repeatModeRef.current = state.repeatMode;
        }

        // If native ExoPlayer reached STATE_ENDED with no more native items, let JS autoplay / fallback advance cleanly
        if (
          state.playbackState === 4 &&
          state.hasMedia &&
          !state.hasNextMediaItem &&
          webPlayModeRef.current !== 'iframe' &&
          (resolvedTrack?.id || state.mediaId)
        ) {
          const endKey = `${resolvedTrack?.id || state.mediaId}:${state.queueCount || 0}`;
          if (lastNativeEndedKeyRef.current !== endKey) {
            lastNativeEndedKeyRef.current = endKey;
            handleNextTrackRef.current?.({ fromEnded: true });
          }
        }

        if (state.isFullSync) {
          persistLastSession({
            track: resolvedTrack || currentTrackRef.current,
            currentIndex: resolvedIdx,
            currentTime: typeof state.currentTimeSec === 'number' ? state.currentTimeSec : currentTimeRef.current,
            duration: (typeof state.durationSec === 'number' && state.durationSec > 0) ? state.durationSec : durationRef.current
          }, false);
        }
      };

      const initNative = async () => {
        try {
          stateSub = await AurexAudio.addListener('playbackState', applyNativeState);
          errorSub = await AurexAudio.addListener('playbackError', async (err) => {
            if (err?.message) {
              console.warn('Native ExoPlayer error:', err.message);
            }
            const cur = currentTrackRef.current;
            if (!cur?.youtubeId) return;

            const retries = (nativeRetryMapRef.current.get(cur.id) || 0) + 1;
            if (retries > 2) return;
            nativeRetryMapRef.current.set(cur.id, retries);

            markStreamUrlFailed(cur.audioUrl, cur.youtubeId);
            clearCachedYtmStream(cur.youtubeId);
            const fresh = await resolveTrackStream({ ...cur, audioUrl: '' }, audioQualityRef.current, {
              skipDirectYtm: true
            });
            if (currentTrackRef.current?.id !== cur.id) return;

            if (fresh?.mode === 'audio' && fresh.url) {
              webPlayModeRef.current = 'audio';
              const updatedCur = { ...cur, audioUrl: fresh.url };
              const nextQ = (queueRef.current || []).map(item =>
                item.id === updatedCur.id ? updatedCur : item
              );
              const curIdx = Math.max(0, nextQ.findIndex(item => item.id === updatedCur.id));
              const preservedTail = [];
              for (let i = curIdx; i < nextQ.length; i++) {
                if (!nextQ[i]?.audioUrl) break;
                preservedTail.push(nextQ[i]);
              }
              setCurrentTrack(updatedCur);
              currentTrackRef.current = updatedCur;
              setQueue(nextQ);
              queueRef.current = nextQ;
              AurexAudio.setQueueAndPlay({
                tracks: preservedTail.length > 0 ? preservedTail : [updatedCur],
                startIndex: 0,
                startPositionSec: Math.max(0, currentTimeRef.current || 0),
                autoPlay: true,
                shuffle: isShuffleRef.current,
                repeatMode: repeatModeRef.current,
                playbackRate: playbackRateRef.current,
                volume: isMutedRef.current ? 0 : volumeRef.current
              }).catch(() => {});
            } else if (fresh?.mode === 'iframe' && fresh.videoId) {
              webPlayModeRef.current = 'iframe';
              AurexAudio.pause().catch(() => {});
              ytBridgeRef.current?.loadVideo(
                fresh.videoId,
                Math.max(0, currentTimeRef.current || 0),
                true,
                volumeRef.current,
                isMutedRef.current,
                playbackRateRef.current
              );
            }
          });

          const fxPayload = normalizeAudioFxConfig(audioFxRef.current);
          AurexAudio.setAudioEffects({
            eqEnabled: fxPayload.eqEnabled,
            bands: fxPayload.bands,
            bassBoost: fxPayload.bassBoost,
            loudnessNorm: fxPayload.loudnessNorm
          }).catch(() => {});

          const liveState = await AurexAudio.getState();
          if (!mounted) return;
          if (liveState?.hasMedia) {
            // Activity recreated while MediaSessionService was active — reattach seamlessly without resetting queue!
            applyNativeState({ ...liveState, isFullSync: true });
          } else if (initialSession?.track) {
            const qTier = audioQualityRef.current;
            const restoredQueue = (Array.isArray(initialSession.queue) && initialSession.queue.length > 0
              ? initialSession.queue
              : [initialSession.track]
            ).map(item => applyQualityToTrack(item, qTier));
            const restoredWithAudio = restoredQueue.filter(item => Boolean(item?.audioUrl));
            const restoredIdx = Math.max(0, restoredWithAudio.findIndex(item => item.id === initialSession.track.id));
            if (restoredWithAudio.length > 0) {
              await AurexAudio.setQueueAndPlay({
                tracks: restoredWithAudio,
                startIndex: restoredIdx,
                startPositionSec: Number(initialSession.currentTime) || 0,
                autoPlay: false,
                shuffle: Boolean(initialSession.isShuffle),
                repeatMode: initialSession.repeatMode || 'off',
                playbackRate: 1.0,
                volume: volumeRef.current
              }).catch(() => {});
            }
          }
        } catch (err) {
          console.warn('Native AurexAudio init warning:', err?.message || err);
        }
      };

      initNative();
      return () => {
        mounted = false;
        stateSub?.remove?.();
        errorSub?.remove?.();
      };
    }

    const audio = audioRef.current;
    if (!audio) return;
    if (isDspModified(audioFxRef.current) || webAudioGraphRef.current) {
      audio.crossOrigin = 'anonymous';
    } else {
      audio.removeAttribute('crossorigin');
    }
    audio.preload = 'auto';
    if (initialSession?.track) {
      const resolvedInitialTrack = applyQualityToTrack(initialSession.track, audioQualityRef.current);
      syncMediaSessionMetadata(resolvedInitialTrack, 'paused');
      syncMediaSessionPosition(Number(initialSession.currentTime) || 0, durationRef.current, 1);
      if (resolvedInitialTrack.audioUrl && (!audio.src || audio.src === '' || audio.src === 'about:blank')) {
        audio.src = resolvedInitialTrack.audioUrl;
        audio.preload = 'metadata';
        audio.load();
      }
    }
  }, [clearSwitchGuard, initialSession, isNative, persistLastSession, recordHistoryTrack, recordPlayedTrack, syncMediaSessionMetadata, syncMediaSessionPosition, syncNativeUpcomingWindow]);

  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 2800);
  }, []);

  // Core Play Function
  // Options:
  //   keepQueue: true when launching a playlist/mix/chart ("Play All" or Daily Mix)
  //   fromQueue: true when clicking inside Up Next or pressing Next/Prev
  //   queueIndex: exact index when navigating inside existing queue
  //   sourceName: label displayed in Up Next header
  //   recordShuffleHistory: internal boolean to track Shuffle Back stack accurately
  const playTrack = useCallback((track, newQueue = null, options = {}) => {
    if (!track) return;
    const audio = audioRef.current;
    if (!isNative && !audio) return;
    const requestId = ++playRequestIdRef.current;
    hasLocalPlaybackStartedRef.current = true;
    lastLocalPlaybackAtRef.current = Date.now();
    lastNativeEndedKeyRef.current = '';

    // Keep OS AudioFocus & MediaSession alive across track transitions (never call audio.pause()/audio.load() here)
    isSwitchingTrackRef.current = true;
    if (switchGuardTimerRef.current) clearTimeout(switchGuardTimerRef.current);
    switchGuardTimerRef.current = setTimeout(() => {
      isSwitchingTrackRef.current = false;
    }, 5000);

    pendingResumeTimeRef.current = null;
    setCurrentTime(0);
    currentTimeRef.current = 0;

    // Update OS lockscreen / notification metadata IMMEDIATELY before swapping stream
    const nextDur = track.durationMs ? Math.floor(track.durationMs / 1000) : durationRef.current;
    syncMediaSessionMetadata(track, 'playing');
    syncMediaSessionPosition(0, nextDur > 0 ? nextDur : 210, playbackRateRef.current);

    if (track.durationMs) {
      setDuration(nextDur);
      durationRef.current = nextDur;
    }

    const {
      keepQueue = false,
      fromQueue = false,
      queueIndex = null,
      sourceName = null
    } = options;

    let savedQueue = queueRef.current;
    let savedIndex = currentIndexRef.current;
    let savedSource = sourceName || queueSourceRef.current;
    let savedIsPlaylist = isPlaylistQueueRef.current;

    if (fromQueue && queueIndex !== null && queueRef.current[queueIndex]) {
      setCurrentIndex(queueIndex);
      currentIndexRef.current = queueIndex;
      savedIndex = queueIndex;
      visitedShuffleIndicesRef.current.add(queueIndex);
    } else if (keepQueue && Array.isArray(newQueue) && newQueue.length > 0) {
      // Deduplicated Curated Playlist / Album / Mix queue (preserved faithfully across Next/Prev!)
      const dedupedList = deduplicateTracks(newQueue);
      const foundIdx = dedupedList.findIndex(
        t => t.id === track.id || getCanonicalTitle(t.title) === getCanonicalTitle(track.title)
      );
      const assembled = foundIdx !== -1 ? dedupedList : [track, ...dedupedList];
      const targetIdx = foundIdx !== -1 ? foundIdx : 0;

      setQueue(assembled);
      queueRef.current = assembled;
      setCurrentIndex(targetIdx);
      currentIndexRef.current = targetIdx;
      setIsPlaylistQueue(true);
      isPlaylistQueueRef.current = true;
      savedSource = sourceName || track.album || 'Playlist';
      setQueueSource(savedSource);
      queueSourceRef.current = savedSource;
      radioFetchSeedRef.current = `playlist:${track.id}`;
      visitedShuffleIndicesRef.current = new Set([targetIdx]);
      shuffleNavHistoryRef.current = [];
      nativeQueueEpochRef.current += 1;
      savedQueue = assembled;
      savedIndex = targetIdx;
      savedIsPlaylist = true;
    } else {
      // Seed queue solely with the chosen song; live YouTube Music Radio populates Up Next cleanly without hardcoded songs
      const radioSeedQueue = [track];

      setQueue(radioSeedQueue);
      queueRef.current = radioSeedQueue;
      setCurrentIndex(0);
      currentIndexRef.current = 0;
      setIsPlaylistQueue(false);
      isPlaylistQueueRef.current = false;
      savedSource = sourceName || `${track.title} Radio`;
      setQueueSource(savedSource);
      queueSourceRef.current = savedSource;
      radioFetchSeedRef.current = `song:${track.id}:${requestId}`;
      visitedShuffleIndicesRef.current = new Set([0]);
      shuffleNavHistoryRef.current = [];
      nativeQueueEpochRef.current += 1;
      savedQueue = radioSeedQueue;
      savedIndex = 0;
      savedIsPlaylist = false;
    }

    const epochSnapshot = nativeQueueEpochRef.current;
    const activeQuality = audioQualityRef.current;
    const preparedTrack = applyQualityToTrack(track, activeQuality);
    setCurrentTrack(preparedTrack);
    currentTrackRef.current = preparedTrack;

    const preparedQueue = savedQueue.map(item => applyQualityToTrack(item, activeQuality));
    savedQueue = preparedQueue;
    setQueue(preparedQueue);
    queueRef.current = preparedQueue;

    const startAudioPlayback = (playableUrl, resolvedQueueSnapshot, targetIdx) => {
      if (playRequestIdRef.current !== requestId) return;
      webPlayModeRef.current = 'audio';
      ytBridgeRef.current?.stop();

      if (isNative) {
        const currentWithAudio = { ...preparedTrack, audioUrl: playableUrl };
        const backTracks = [];
        const minBack = Math.max(0, targetIdx - 5);
        for (let i = targetIdx - 1; i >= minBack; i--) {
          const prevCand = resolvedQueueSnapshot[i];
          if (!prevCand?.audioUrl) break;
          backTracks.unshift(prevCand);
        }
        const consecutiveTracks = [...backTracks, currentWithAudio];
        for (let i = targetIdx + 1; i < resolvedQueueSnapshot.length; i++) {
          const cand = resolvedQueueSnapshot[i];
          if (!cand?.audioUrl) break;
          consecutiveTracks.push(cand);
        }
        AurexAudio.setQueueAndPlay({
          tracks: consecutiveTracks,
          startIndex: backTracks.length,
          startPositionSec: 0,
          autoPlay: true,
          shuffle: isShuffleRef.current,
          repeatMode: repeatModeRef.current,
          playbackRate: playbackRateRef.current,
          volume: isMutedRef.current ? 0 : volumeRef.current
        }).catch(() => {});

        syncNativeUpcomingWindow(targetIdx, resolvedQueueSnapshot, preparedTrack.id, epochSnapshot);
        return;
      }

      hasWebAudioUnlockedRef.current = true;
      webFallbackUriRef.current = null;
      if (isDspModified(audioFxRef.current) || webAudioGraphRef.current) {
        audio.crossOrigin = 'anonymous';
      } else {
        audio.removeAttribute('crossorigin');
      }
      audio.loop = false;
      audio.preload = 'auto';
      audio.src = playableUrl;
      audio.playbackRate = playbackRateRef.current;
      applyWebAudioDsp(audioFxRef.current, false);

      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            if (playRequestIdRef.current !== requestId) return;
            clearSwitchGuard();
            consecutiveErrorCountRef.current = 0;
            setIsPlaying(true);
            isPlayingRef.current = true;
            setIsBuffering(false);
            syncMediaSessionMetadata(preparedTrack, 'playing');
            const liveDur = (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0)
              ? audio.duration
              : nextDur;
            syncMediaSessionPosition(audio.currentTime || 0, liveDur, playbackRateRef.current);
          })
          .catch(err => {
            if (playRequestIdRef.current !== requestId) return;
            if (err.name === 'AbortError') return;
            clearSwitchGuard();
            console.warn('Playback paused/blocked:', err.message);
            setIsPlaying(false);
            isPlayingRef.current = false;
            setIsBuffering(false);
            if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
              try {
                navigator.mediaSession.playbackState = 'paused';
              } catch {
                // ignore
              }
            }
          });
      }
      scheduleAdjacentAudioPrefetch(resolvedQueueSnapshot, targetIdx);
    };

    const startIframePlayback = (videoId) => {
      if (playRequestIdRef.current !== requestId) return;
      webPlayModeRef.current = 'iframe';
      if (isNative) {
        AurexAudio.pause().catch(() => {});
      }
      if (audio && !audio.paused) {
        audio.pause();
      }
      if (audio) {
        audio.loop = false;
        audio.removeAttribute('src');
        audio.load();
      }
      syncMediaSessionMetadata(preparedTrack, 'playing');
      ytBridgeRef.current?.loadVideo(
        videoId,
        0,
        true,
        volumeRef.current,
        isMutedRef.current,
        playbackRateRef.current
      );
    };

    setIsBuffering(true);
    setIsPlaying(true);
    isPlayingRef.current = true;

    const cachedResolved = getCachedTrackStream(preparedTrack, activeQuality);
    if (cachedResolved?.mode === 'audio' && cachedResolved.url && !badUrlsRef.current.has(cachedResolved.url)) {
      const updatedTrack = preparedTrack.audioUrl === cachedResolved.url
        ? preparedTrack
        : { ...preparedTrack, audioUrl: cachedResolved.url };
      setCurrentTrack(updatedTrack);
      currentTrackRef.current = updatedTrack;
      startAudioPlayback(cachedResolved.url, savedQueue, savedIndex);
    } else if (cachedResolved?.mode === 'iframe' && cachedResolved.videoId) {
      startIframePlayback(cachedResolved.videoId);
    } else if (preparedTrack.youtubeId) {
      // Unlock HTML5 <audio> synchronously inside user gesture on Mobile Web so background playback is allowed after await
      if (!isNative && audio) {
        if (audio.paused) {
          hasWebAudioUnlockedRef.current = true;
          try {
            audio.loop = true;
            audio.src = SILENT_UNLOCK_WAV_URI;
            const unlockP = audio.play();
            if (unlockP && typeof unlockP.catch === 'function') unlockP.catch(() => {});
          } catch {
            // ignore unlock errors
          }
        } else {
          audio.pause();
        }
      }

      resolveTrackStream(preparedTrack, activeQuality).then((resolved) => {
        if (playRequestIdRef.current !== requestId) return;
        if (resolved?.mode === 'audio' && resolved.url) {
          const updatedTrack = {
            ...preparedTrack,
            audioUrl: resolved.url,
            ...(resolved.durationSeconds > 0 ? { durationMs: resolved.durationSeconds * 1000 } : {})
          };
          setCurrentTrack(updatedTrack);
          currentTrackRef.current = updatedTrack;
          const updatedQ = savedQueue.map((item, qIdx) =>
            (qIdx === savedIndex || item.id === updatedTrack.id) ? { ...item, audioUrl: resolved.url } : item
          );
          setQueue(updatedQ);
          queueRef.current = updatedQ;
          startAudioPlayback(resolved.url, updatedQ, savedIndex);
        } else if (resolved?.mode === 'iframe' && resolved.videoId) {
          startIframePlayback(resolved.videoId);
        } else {
          if (audio) {
            audio.loop = false;
            if (!audio.paused && audio.src === SILENT_UNLOCK_WAV_URI) audio.pause();
          }
          clearSwitchGuard();
          setIsBuffering(false);
          setIsPlaying(false);
          isPlayingRef.current = false;
          showToast('Unable to load stream for this song');
        }
      }).catch(() => {
        if (playRequestIdRef.current !== requestId) return;
        if (preparedTrack.youtubeId) {
          startIframePlayback(preparedTrack.youtubeId);
        } else {
          if (audio) {
            audio.loop = false;
            if (!audio.paused && audio.src === SILENT_UNLOCK_WAV_URI) audio.pause();
          }
          clearSwitchGuard();
          setIsBuffering(false);
          setIsPlaying(false);
          isPlayingRef.current = false;
        }
      });
    } else {
      clearSwitchGuard();
      setIsBuffering(false);
      setIsPlaying(false);
      isPlayingRef.current = false;
      showToast('Audio stream unavailable for this track');
    }

    // Non-blocking anti-repeat tracking, history & session persistence
    recordPlayedTrack(track);

    const scheduleDeferredSave = () => {
      recordHistoryTrack(track);

      persistLastSession({
        track,
        currentTime: 0,
        duration: nextDur,
        queue: savedQueue,
        currentIndex: savedIndex,
        queueSource: savedSource,
        isPlaylistQueue: savedIsPlaylist
      });
    };

    if (typeof queueMicrotask === 'function') {
      queueMicrotask(scheduleDeferredSave);
    } else {
      scheduleDeferredSave();
    }
  }, [applyWebAudioDsp, clearSwitchGuard, isNative, persistLastSession, recordHistoryTrack, recordPlayedTrack, scheduleAdjacentAudioPrefetch, showToast, syncMediaSessionMetadata, syncMediaSessionPosition, syncNativeUpcomingWindow]);

  // Background Related Info & Radio Tail Upgrader (NEVER mutates active Playlist queues!)
  useEffect(() => {
    if (!currentTrack) return;
    const controller = new AbortController();
    const activeTrack = currentTrack;
    const expectedSeedPrefix = `song:${activeTrack.id}:`;

    const curQueue = queueRef.current || [];
    const curIdx = currentIndexRef.current;
    const aheadCount = Math.max(0, curQueue.length - (curIdx + 1));

    const needsInitialRadioTail = Boolean(
      !isPlaylistQueueRef.current &&
      radioFetchSeedRef.current &&
      radioFetchSeedRef.current.startsWith(expectedSeedPrefix)
    );
    const needsRadioTopUp = !isPlaylistQueueRef.current && isAutoplayRef.current && aheadCount <= 3;

    // Fetch live related songs + artist metadata (cancelled automatically if user skips rapidly)
    fetchRelatedMusic(activeTrack, playedKeysRef.current, { signal: controller.signal }).then(res => {
      if (controller.signal.aborted || !res) return;
      setRelatedData(res);

      // Strictly preserve Playlists / Mixes / Albums without polluting them with random radio tracks
      if (isPlaylistQueueRef.current || (!needsInitialRadioTail && !needsRadioTopUp)) {
        return;
      }

      const freshRelated = deduplicateTracks(
        [...(res.youMightLike || []), ...(res.moreFromArtist || [])],
        playedKeysRef.current,
        { filterDerivatives: true, seedTrack: activeTrack }
      );

      if (needsInitialRadioTail) {
        radioFetchSeedRef.current = null;
      }

      const prevQueue = queueRef.current || [];
      if (isPlaylistQueueRef.current) return;
      const idx = currentIndexRef.current;
      const head = prevQueue.slice(0, idx + 1);
      const ahead = prevQueue.slice(idx + 1);
      const userQueuedAhead = ahead.filter(t => t._userQueued);

      const qExclude = new Set(playedKeysRef.current);
      head.forEach(t => extractDedupKeys(t).forEach(k => qExclude.add(k)));
      userQueuedAhead.forEach(t => extractDedupKeys(t).forEach(k => qExclude.add(k)));

      let nextQueue = prevQueue;
      const activeQuality = audioQualityRef.current;
      if (needsInitialRadioTail) {
        const cleanFresh = deduplicateTracks(freshRelated, qExclude)
          .slice(0, 14)
          .map(item => applyQualityToTrack(item, activeQuality));
        if (cleanFresh.length > 0) {
          nextQueue = [...head, ...userQueuedAhead, ...cleanFresh];
        }
      } else if (isAutoplayRef.current && ahead.length <= 5) {
        ahead.forEach(t => extractDedupKeys(t).forEach(k => qExclude.add(k)));
        const extra = deduplicateTracks(freshRelated, qExclude)
          .slice(0, 10)
          .map(item => applyQualityToTrack(item, activeQuality));
        if (extra.length > 0) {
          nextQueue = [...prevQueue, ...extra];
        }
      }

      if (nextQueue !== prevQueue) {
        setQueue(nextQueue);
        queueRef.current = nextQueue;
        if (isNative) {
          syncNativeUpcomingWindow(idx, nextQueue, activeTrack.id, nativeQueueEpochRef.current);
        } else {
          const toWarm = nextQueue.slice(idx + 1, idx + 5);
          if (toWarm.some(t => t?.youtubeId && !t?.audioUrl)) {
            warmYtUpcomingStreams(toWarm, activeQuality, 4).then((resolvedUpcoming) => {
              if (controller.signal.aborted || !resolvedUpcoming?.length) return;
              const mapById = new Map(resolvedUpcoming.filter(Boolean).map(w => [w.id, w]));
              if (mapById.size > 0) {
                const updated = (queueRef.current || []).map(item => mapById.get(item.id) || item);
                setQueue(updated);
                queueRef.current = updated;
              }
              scheduleAdjacentAudioPrefetch(queueRef.current, currentIndexRef.current);
            }).catch(() => {});
          } else {
            scheduleAdjacentAudioPrefetch(nextQueue, idx);
          }
        }
      }
    });

    return () => {
      controller.abort();
    };
  }, [currentTrack, isNative, scheduleAdjacentAudioPrefetch, syncNativeUpcomingWindow]);

  const startRadio = useCallback((track) => {
    if (!track) return;
    showToast(`Starting ${track.title} Radio...`);
    playTrack(track, null, { sourceName: `${track.title} Radio` });
  }, [playTrack, showToast]);

  const refreshRelatedQueue = useCallback(async () => {
    const track = currentTrackRef.current;
    if (!track) return;
    showToast('Refreshing related songs...');
    const res = await fetchRelatedMusic(track, playedKeysRef.current);
    if (!res) return;
    setRelatedData(res);

    setQueue(prevQueue => {
      const curIdx = currentIndexRef.current;
      const head = prevQueue.slice(0, curIdx + 1);
      const userQueued = prevQueue.slice(curIdx + 1).filter(t => t._userQueued);

      const exclude = new Set(playedKeysRef.current);
      head.forEach(t => extractDedupKeys(t).forEach(k => exclude.add(k)));
      userQueued.forEach(t => extractDedupKeys(t).forEach(k => exclude.add(k)));

      const activeQuality = audioQualityRef.current;
      const fresh = deduplicateTracks(
        [...(res.youMightLike || []), ...(res.moreFromArtist || [])],
        exclude,
        { filterDerivatives: true, seedTrack: track }
      ).slice(0, 12).map(item => applyQualityToTrack(item, activeQuality));

      const nextQ = [...head, ...userQueued, ...fresh];
      queueRef.current = nextQ;
      if (isNative) {
        const upcoming = [...userQueued, ...fresh];
        warmYtUpcomingStreams(upcoming, activeQuality).then((warmed) => {
          const ready = warmed.filter(t => Boolean(t?.audioUrl));
          if (ready.length > 0) {
            AurexAudio.replaceUpcoming({ tracks: ready }).catch(() => {});
          }
        }).catch(() => {});
      }
      persistLastSession({ queue: nextQ, currentIndex: curIdx });
      return nextQ;
    });
  }, [isNative, persistLastSession, showToast]);

  // Next Track Engine — 100% Synchronous inside lockscreen / notification / ended events!
  const handleNextTrack = useCallback((options = {}) => {
    const { fromEnded = false } = options;
    hasLocalPlaybackStartedRef.current = true;
    lastLocalPlaybackAtRef.current = Date.now();

    const runJsNext = () => {
      const audio = audioRef.current;
      const curQueue = queueRef.current || [];
      const curIdx = currentIndexRef.current;
      const activeTrack = currentTrackRef.current;

      const decision = resolveNextTrackCandidate({
        queue: curQueue,
        currentIndex: curIdx,
        fromEnded,
        isShuffle: isShuffleRef.current,
        repeatMode: repeatModeRef.current,
        isPlaylistQueue: isPlaylistQueueRef.current,
        isAutoplay: isAutoplayRef.current,
        playedKeys: playedKeysRef.current,
        badUrls: badUrlsRef.current,
        visitedShuffleIndices: visitedShuffleIndicesRef.current
      });

      if (decision.action === 'replay-current') {
        if (isNative && webPlayModeRef.current !== 'iframe') {
          AurexAudio.seekTo({ seconds: 0 }).catch(() => {});
          AurexAudio.play().catch(() => {});
          clearSwitchGuard();
          return;
        }
        if (!isNative && webPlayModeRef.current === 'iframe') {
          isSwitchingTrackRef.current = true;
          ytBridgeRef.current?.seekTo(0);
          ytBridgeRef.current?.play();
          setCurrentTime(0);
          currentTimeRef.current = 0;
          syncMediaSessionPosition(0, durationRef.current, playbackRateRef.current);
          return;
        }
        if (audio) {
          isSwitchingTrackRef.current = true;
          audio.currentTime = 0;
          setCurrentTime(0);
          currentTimeRef.current = 0;
          const liveDur = (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0)
            ? audio.duration
            : durationRef.current;
          syncMediaSessionPosition(0, liveDur, playbackRateRef.current);
          audio.play()
            .then(() => {
              clearSwitchGuard();
              setIsPlaying(true);
              isPlayingRef.current = true;
              if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
                try {
                  navigator.mediaSession.playbackState = 'playing';
                } catch {
                  // ignore
                }
              }
            })
            .catch(() => {
              clearSwitchGuard();
              setIsPlaying(false);
              isPlayingRef.current = false;
            });
        }
        return;
      }

      if (decision.action === 'play-index' && curQueue[decision.index]) {
        if (decision.shouldResetCycle) {
          visitedShuffleIndicesRef.current = new Set([decision.index]);
          if (repeatModeRef.current === 'all') {
            playedKeysRef.current = new Set();
          }
        }
        if (isShuffleRef.current) {
          shuffleNavHistoryRef.current = [...shuffleNavHistoryRef.current.slice(-29), curIdx];
        }
        playTrack(curQueue[decision.index], null, { fromQueue: true, queueIndex: decision.index });
        return;
      }

      if (decision.action === 'stop') {
        clearSwitchGuard();
        if (isNative && webPlayModeRef.current !== 'iframe') {
          AurexAudio.pause().catch(() => {});
        } else if (!isNative && webPlayModeRef.current === 'iframe') {
          ytBridgeRef.current?.pause();
        } else if (audio && !audio.paused) {
          audio.pause();
        }
        setIsPlaying(false);
        isPlayingRef.current = false;
        setIsBuffering(false);
        if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
          try {
            navigator.mediaSession.playbackState = 'paused';
          } catch {
            // ignore
          }
        }
        persistLastSession({ currentTime: 0 });
        return;
      }

      // Live YouTube Music Autoplay when queue reaches the end
      if (activeTrack && isAutoplayRef.current) {
        setIsBuffering(true);
        fetchRelatedMusic(activeTrack, playedKeysRef.current).then((res) => {
          const additions = deduplicateTracks(
            [...(res?.youMightLike || []), ...(res?.moreFromArtist || [])],
            playedKeysRef.current,
            { filterDerivatives: true, seedTrack: activeTrack }
          ).slice(0, 12);
          if (additions.length > 0) {
            const activeQuality = audioQualityRef.current;
            const tailSlice = additions.map(item => applyQualityToTrack(item, activeQuality));
            const updatedQueue = [...(queueRef.current || []), ...tailSlice];
            const nextIndex = (queueRef.current || []).length;
            setQueue(updatedQueue);
            queueRef.current = updatedQueue;
            if (isShuffleRef.current) {
              shuffleNavHistoryRef.current = [...shuffleNavHistoryRef.current.slice(-29), curIdx];
            }
            playTrack(updatedQueue[nextIndex], null, { fromQueue: true, queueIndex: nextIndex });
          } else {
            clearSwitchGuard();
            setIsPlaying(false);
            isPlayingRef.current = false;
            setIsBuffering(false);
          }
        }).catch(() => {
          clearSwitchGuard();
          setIsPlaying(false);
          isPlayingRef.current = false;
          setIsBuffering(false);
        });
        return;
      }

      clearSwitchGuard();
    };

    if (isNative && !fromEnded && webPlayModeRef.current !== 'iframe') {
      isSwitchingTrackRef.current = true;
      if (switchGuardTimerRef.current) clearTimeout(switchGuardTimerRef.current);
      switchGuardTimerRef.current = setTimeout(() => {
        isSwitchingTrackRef.current = false;
      }, 4000);
      AurexAudio.next()
        .then((snap) => {
          if (snap?.advanced) return;
          runJsNext();
        })
        .catch(() => {
          runJsNext();
        });
      return;
    }

    runJsNext();
  }, [clearSwitchGuard, isNative, persistLastSession, playTrack, syncMediaSessionPosition]);

  useEffect(() => {
    handleNextTrackRef.current = handleNextTrack;
  }, [handleNextTrack]);

  const seekTo = useCallback((seconds) => {
    const audio = audioRef.current;
    pendingResumeTimeRef.current = null;
    if (!isNaN(seconds)) {
      const isIframe = webPlayModeRef.current === 'iframe';
      const liveDuration = (!isNative && !isIframe && audio && audio.duration && !isNaN(audio.duration) && audio.duration > 0)
        ? audio.duration
        : durationRef.current;
      const safeTime = Math.max(0, Math.min(seconds, liveDuration));
      if (isIframe) {
        ytBridgeRef.current?.seekTo(safeTime);
        syncMediaSessionPosition(safeTime, liveDuration, playbackRateRef.current);
      } else if (isNative) {
        AurexAudio.seekTo({ seconds: safeTime }).catch(() => {});
      } else if (audio) {
        try {
          audio.currentTime = safeTime;
        } catch (err) {
          console.warn('Seek error:', err);
        }
        syncMediaSessionPosition(safeTime, liveDuration, playbackRateRef.current);
      }
      setCurrentTime(safeTime);
      currentTimeRef.current = safeTime;
      persistLastSession({ currentTime: safeTime });
    }
  }, [isNative, persistLastSession, syncMediaSessionPosition]);

  const handlePrevTrack = useCallback(() => {
    hasLocalPlaybackStartedRef.current = true;
    lastLocalPlaybackAtRef.current = Date.now();

    const runJsPrev = () => {
      const curQueue = queueRef.current || [];
      if (curQueue.length === 0) return;
      const audio = audioRef.current;
      const effectiveTime = webPlayModeRef.current === 'iframe'
        ? (ytBridgeRef.current?.getCurrentTime() || currentTimeRef.current)
        : ((!isNative && audio && !isNaN(audio.currentTime) && audio.currentTime > 0)
            ? audio.currentTime
            : currentTimeRef.current);

      const decision = resolvePrevTrackCandidate({
        queue: curQueue,
        currentIndex: currentIndexRef.current,
        currentTime: effectiveTime,
        repeatMode: repeatModeRef.current,
        isShuffle: isShuffleRef.current,
        navHistory: shuffleNavHistoryRef.current,
        badUrls: badUrlsRef.current
      });

      if (decision.action === 'restart-current') {
        seekTo(0);
        clearSwitchGuard();
        return;
      }

      if (decision.action === 'play-index' && curQueue[decision.index]) {
        if (typeof decision.trimHistoryTo === 'number') {
          shuffleNavHistoryRef.current = shuffleNavHistoryRef.current.slice(0, decision.trimHistoryTo);
        }
        playTrack(curQueue[decision.index], null, { fromQueue: true, queueIndex: decision.index });
        return;
      }
      clearSwitchGuard();
    };

    if (isNative && webPlayModeRef.current !== 'iframe') {
      isSwitchingTrackRef.current = true;
      if (switchGuardTimerRef.current) clearTimeout(switchGuardTimerRef.current);
      switchGuardTimerRef.current = setTimeout(() => {
        isSwitchingTrackRef.current = false;
      }, 4000);
      AurexAudio.previous()
        .then((snap) => {
          if (snap?.advanced) return;
          runJsPrev();
        })
        .catch(() => {
          runJsPrev();
        });
      return;
    }

    runJsPrev();
  }, [clearSwitchGuard, isNative, playTrack, seekTo]);

  const resumePlayback = useCallback(() => {
    const track = currentTrackRef.current;
    if (!track) return;
    hasLocalPlaybackStartedRef.current = true;
    lastLocalPlaybackAtRef.current = Date.now();

    consecutiveErrorCountRef.current = 0;

    if (webPlayModeRef.current === 'iframe' && track.youtubeId) {
      syncMediaSessionMetadata(track, 'playing');
      ytBridgeRef.current?.play();
      return;
    }

    if (isNative) {
      if (track.youtubeId && !track.audioUrl) {
        playTrack(track, queueRef.current, { fromQueue: true, queueIndex: currentIndexRef.current });
        return;
      }
      AurexAudio.play().catch(() => {});
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;
    syncMediaSessionMetadata(track, 'playing');

    if (isDspModified(audioFxRef.current) || webAudioGraphRef.current) {
      audio.crossOrigin = 'anonymous';
    } else {
      audio.removeAttribute('crossorigin');
    }
    if (!audio.src || audio.src === '' || audio.src === 'about:blank') {
      if (track.youtubeId) {
        playTrack(track, queueRef.current, { fromQueue: true, queueIndex: currentIndexRef.current });
        return;
      }
      if (!track.audioUrl) return;
      audio.src = resolveStreamUrlByQuality(track.audioUrl, audioQualityRef.current, track.maxBitrate || '320kbps');
    }
    audio.playbackRate = playbackRateRef.current;
    applyWebAudioDsp(audioFxRef.current, false);

    const p = audio.play();
    if (p !== undefined) {
      p.then(() => {
        clearSwitchGuard();
        setIsPlaying(true);
        isPlayingRef.current = true;
        if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
          try {
            navigator.mediaSession.playbackState = 'playing';
          } catch {
            // ignore
          }
        }
      }).catch(err => {
        if (err.name === 'AbortError') return;
        console.warn('Play error:', err);
        setIsPlaying(false);
        isPlayingRef.current = false;
      });
    }
  }, [applyWebAudioDsp, clearSwitchGuard, isNative, playTrack, syncMediaSessionMetadata]);

  const pausePlayback = useCallback(() => {
    clearSwitchGuard();
    if (webPlayModeRef.current === 'iframe') {
      ytBridgeRef.current?.pause();
    } else if (isNative) {
      AurexAudio.pause().catch(() => {});
    } else {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
      }
      if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'paused';
        } catch {
          // ignore
        }
      }
    }
    setIsPlaying(false);
    isPlayingRef.current = false;
    persistLastSession({}, true);
    flushCloudSync();
  }, [clearSwitchGuard, flushCloudSync, isNative, persistLastSession]);

  const stopPlayback = useCallback(() => {
    clearSwitchGuard();
    if (isNative) {
      AurexAudio.pause().catch(() => {});
      AurexAudio.seekTo({ seconds: 0 }).catch(() => {});
    } else {
      if (webPlayModeRef.current === 'iframe') {
        ytBridgeRef.current?.stop();
      } else {
        const audio = audioRef.current;
        if (audio) {
          audio.pause();
          try {
            audio.currentTime = 0;
          } catch {
            // ignore
          }
        }
      }
      if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'paused';
        } catch {
          // ignore
        }
      }
    }
    setCurrentTime(0);
    currentTimeRef.current = 0;
    setIsPlaying(false);
    isPlayingRef.current = false;
    persistLastSession({ currentTime: 0 });
  }, [clearSwitchGuard, isNative, persistLastSession]);

  const togglePlay = useCallback(() => {
    const track = currentTrackRef.current;
    if (!track) return;

    if (isPlayingRef.current) {
      pausePlayback();
    } else {
      resumePlayback();
    }
  }, [pausePlayback, resumePlayback]);

  const seekForward10 = useCallback(() => {
    const audio = audioRef.current;
    const cur = (!isNative && webPlayModeRef.current === 'iframe')
      ? (ytBridgeRef.current?.getCurrentTime() || currentTimeRef.current)
      : ((!isNative && audio && !isNaN(audio.currentTime) && audio.currentTime >= 0)
          ? audio.currentTime
          : currentTimeRef.current);
    seekTo(cur + 10);
  }, [isNative, seekTo]);

  const seekBackward10 = useCallback(() => {
    const audio = audioRef.current;
    const cur = (!isNative && webPlayModeRef.current === 'iframe')
      ? (ytBridgeRef.current?.getCurrentTime() || currentTimeRef.current)
      : ((!isNative && audio && !isNaN(audio.currentTime) && audio.currentTime >= 0)
          ? audio.currentTime
          : currentTimeRef.current);
    seekTo(cur - 10);
  }, [isNative, seekTo]);

  const setVolumeLevel = useCallback((val) => {
    const safeVol = Math.max(0, Math.min(1, val));
    if (isNative) {
      AurexAudio.setVolume({ volume: safeVol }).catch(() => {});
    } else {
      if (audioRef.current) audioRef.current.volume = safeVol;
      ytBridgeRef.current?.setVolume(safeVol, safeVol === 0);
    }
    setVolume(safeVol);
    volumeRef.current = safeVol;
    setIsMuted(safeVol === 0);
    isMutedRef.current = safeVol === 0;
    try {
      localStorage.setItem(STORAGE_KEYS.VOLUME, String(safeVol));
    } catch {
      // ignore
    }
    queueCloudSync({
      audioSettings: {
        quality: audioQualityRef.current,
        volume: safeVol,
        audioFx: audioFxRef.current
      }
    });
  }, [isNative, queueCloudSync]);

  const toggleMute = useCallback(() => {
    if (isMutedRef.current) {
      const target = volumeRef.current > 0 ? volumeRef.current : 0.85;
      if (isNative) {
        AurexAudio.setVolume({ volume: target }).catch(() => {});
      } else {
        if (audioRef.current) audioRef.current.volume = target;
        ytBridgeRef.current?.setVolume(target, false);
      }
      setVolume(target);
      volumeRef.current = target;
      setIsMuted(false);
      isMutedRef.current = false;
    } else {
      if (isNative) {
        AurexAudio.setVolume({ volume: 0 }).catch(() => {});
      } else {
        if (audioRef.current) audioRef.current.volume = 0;
        ytBridgeRef.current?.setVolume(0, true);
      }
      setIsMuted(true);
      isMutedRef.current = true;
    }
  }, [isNative]);

  const setPlaybackRate = useCallback((rate) => {
    if (isNative) {
      AurexAudio.setPlaybackRate({ rate }).catch(() => {});
    } else if (webPlayModeRef.current === 'iframe') {
      ytBridgeRef.current?.setPlaybackRate(rate);
      syncMediaSessionPosition(currentTimeRef.current, durationRef.current, rate);
    } else if (audioRef.current) {
      const audio = audioRef.current;
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
      const liveDur = (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0)
        ? audio.duration
        : durationRef.current;
      syncMediaSessionPosition(audio.currentTime || currentTimeRef.current, liveDur, rate);
    }
    setPlaybackRateState(rate);
    playbackRateRef.current = rate;
    showToast(`Playback speed set to ${rate}x`);
  }, [isNative, showToast, syncMediaSessionPosition]);

  const setTimerMinutes = useCallback((mins) => {
    if (sleepTimerIntervalRef.current) {
      clearInterval(sleepTimerIntervalRef.current);
      sleepTimerIntervalRef.current = null;
    }
    lastSleepMinsRef.current = null;

    if (!mins) {
      setSleepTimer(null);
      showToast('Sleep timer turned off');
      return;
    }

    if (mins === 'end') {
      setSleepTimer('end');
      showToast('Music will stop after this song');
      return;
    }

    lastSleepMinsRef.current = mins;
    setSleepTimer(mins);
    showToast(`Sleep timer set for ${mins} minutes`);
    let secondsLeft = mins * 60;
    sleepTimerIntervalRef.current = setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft <= 0) {
        clearInterval(sleepTimerIntervalRef.current);
        sleepTimerIntervalRef.current = null;
        lastSleepMinsRef.current = null;
        setSleepTimer(null);
        pausePlayback();
      } else {
        const nextMins = Math.ceil(secondsLeft / 60);
        if (nextMins !== lastSleepMinsRef.current) {
          lastSleepMinsRef.current = nextMins;
          setSleepTimer(nextMins);
        }
      }
    }, 1000);
  }, [pausePlayback, showToast]);

  const toggleLike = useCallback((trackInput) => {
    const trackObj = typeof trackInput === 'object'
      ? trackInput
      : (currentTrackRef.current?.id === trackInput
          ? currentTrackRef.current
          : queueRef.current.find(t => t.id === trackInput));

    const targetId = typeof trackInput === 'string' ? trackInput : trackInput?.id;
    if (!targetId) return;

    const alreadyLiked = likedTrackIdsRef.current.has(targetId);
    showToast(alreadyLiked ? 'Removed from Liked Songs' : 'Added to Liked Songs');

    setLikedTracks(prev => {
      const exists = prev.some(t => t.id === targetId);
      let updated;
      if (exists) {
        updated = prev.filter(t => t.id !== targetId);
      } else {
        const toSave = trackObj || { id: targetId, title: 'Liked Track', artist: 'Artist', artwork: '/aurex-logo.png' };
        updated = [toSave, ...prev];
      }
      try {
        localStorage.setItem(STORAGE_KEYS.LIKED, JSON.stringify(updated));
      } catch {
        // ignore
      }
      queueCloudSync({ likedTracks: updated }, true);
      return updated;
    });
  }, [queueCloudSync, showToast]);

  // Direct HTML5 Audio Events & OS MediaSession Bindings (Web/PWA only; Native Android uses AurexPlaybackService)
  useEffect(() => {
    if (isNative) return;
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volumeRef.current;

    const findOfflineCachedTrack = async (excludeSrc) => {
      if (typeof caches === 'undefined') return null;
      try {
        const cache = await caches.open('aurex-audio-v1');
        const curQueue = queueRef.current || [];
        const pool = [...curQueue.slice(currentIndexRef.current + 1), ...curQueue];
        for (let i = 0; i < pool.length; i++) {
          const item = pool[i];
          if (!item?.audioUrl || item.audioUrl === excludeSrc) continue;
          const match = await cache.match(item.audioUrl);
          if (match) {
            const qIdx = curQueue.findIndex(q => q.id === item.id);
            return { track: item, qIdx };
          }
        }
      } catch {
        // ignore CacheStorage read failures
      }
      return null;
    };

    const onPlay = () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      clearSwitchGuard();
      applyWebAudioDsp(audioFxRef.current, false);
      setIsPlaying(true);
      isPlayingRef.current = true;
      setIsBuffering(false);
      if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'playing';
        } catch {
          // ignore
        }
      }
    };

    // Handles explicit user pause AND OS interruptions (incoming calls, another app audio focus, headphone disconnect)
    const onPause = () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      if (isSwitchingTrackRef.current || audio.ended) return;
      setIsPlaying(false);
      isPlayingRef.current = false;
      setIsBuffering(false);
      if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'paused';
        } catch {
          // ignore
        }
      }
      persistLastSession();
    };

    const onTimeUpdate = () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      const curPos = audio.currentTime;
      if (curPos !== undefined && Number.isFinite(curPos)) {
        setCurrentTime(curPos);
        currentTimeRef.current = curPos;
      }
      const liveDur = (audio.duration && !isNaN(audio.duration) && audio.duration > 0)
        ? audio.duration
        : durationRef.current;
      if (audio.duration && !isNaN(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
        durationRef.current = audio.duration;
      }

      const now = Date.now();
      if (now - lastPositionSyncAtRef.current >= 1000 && curPos !== undefined) {
        lastPositionSyncAtRef.current = now;
        syncMediaSessionPosition(curPos, liveDur, playbackRateRef.current);
      }

      // Throttle localStorage persistence during steady playback (5s) and cloud progress sync (15s)
      if (now - lastSessionSaveAtRef.current >= SESSION_SAVE_THROTTLE_MS && currentTrackRef.current) {
        lastSessionSaveAtRef.current = now;
        const shouldCloudSync = now - lastCloudPositionSyncAtRef.current >= 15000;
        persistLastSession({ currentTime: curPos }, shouldCloudSync);
      }

      // Pre-cache current track once played steadily (>3s), and pre-cache next track near end (<=22s left) for instant lockscreen transition
      const curTrack = currentTrackRef.current;
      if (curPos > 3 && curTrack?.audioUrl) {
        requestSwAudioPrecache(curTrack.audioUrl);
      }
      if (liveDur > 0 && curPos > 0 && (liveDur - curPos <= 22 || curPos / liveDur >= 0.75)) {
        const curQ = queueRef.current || [];
        const nextIdx = currentIndexRef.current + 1;
        const nextCandidate = nextIdx < curQ.length
          ? curQ[nextIdx]
          : (repeatModeRef.current === 'all' ? curQ[0] : null);
        if (nextCandidate?.audioUrl && !badUrlsRef.current.has(nextCandidate.audioUrl)) {
          requestSwAudioPrecache(nextCandidate.audioUrl);
        }
      }
    };

    const onLoadedMetadata = () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      if (playbackRateRef.current && audio.playbackRate !== playbackRateRef.current) {
        audio.playbackRate = playbackRateRef.current;
      }
      if (audio.duration && !isNaN(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
        durationRef.current = audio.duration;
        if (pendingResumeTimeRef.current !== null && pendingResumeTimeRef.current < audio.duration) {
          const resumeAt = pendingResumeTimeRef.current;
          pendingResumeTimeRef.current = null;
          try {
            audio.currentTime = resumeAt;
            setCurrentTime(resumeAt);
            currentTimeRef.current = resumeAt;
          } catch {
            // ignore seek error on initial load
          }
        }
        syncMediaSessionPosition(audio.currentTime || 0, audio.duration, playbackRateRef.current);
      }
    };

    const onWaiting = () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      setIsBuffering(true);
    };
    const onPlaying = () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      clearSwitchGuard();
      consecutiveErrorCountRef.current = 0;
      setIsBuffering(false);
      setIsPlaying(true);
      isPlayingRef.current = true;
      if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'playing';
        } catch {
          // ignore
        }
      }
      const liveDur = (audio.duration && !isNaN(audio.duration) && audio.duration > 0)
        ? audio.duration
        : durationRef.current;
      syncMediaSessionPosition(audio.currentTime || 0, liveDur, playbackRateRef.current);
    };

    const onEnded = () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      if (sleepTimerRef.current === 'end') {
        clearSwitchGuard();
        setIsPlaying(false);
        isPlayingRef.current = false;
        if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
          try {
            navigator.mediaSession.playbackState = 'paused';
          } catch {
            // ignore
          }
        }
        setSleepTimer(null);
        return;
      }
      isSwitchingTrackRef.current = true;
      handleNextTrack({ fromEnded: true });
    };

    const onError = async () => {
      if (audio.src === SILENT_UNLOCK_WAV_URI || audio.currentSrc === SILENT_UNLOCK_WAV_URI) return;
      if (webPlayModeRef.current === 'iframe') return;
      const reqSnapshot = playRequestIdRef.current;
      const failedSrc = audio.src;
      clearSwitchGuard();
      setIsBuffering(false);

      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const activeTrack = currentTrackRef.current;
      if (!isOffline && failedSrc && activeTrack?.youtubeId && (failedSrc.includes('/api/yt/stream') || failedSrc.includes('googlevideo.com'))) {
        markStreamUrlFailed(failedSrc, activeTrack.youtubeId);
        webPlayModeRef.current = 'iframe';
        audio.removeAttribute('src');
        audio.load();
        setIsBuffering(true);
        setIsPlaying(true);
        isPlayingRef.current = true;
        ytBridgeRef.current?.loadVideo(
          activeTrack.youtubeId,
          0,
          true,
          volumeRef.current,
          isMutedRef.current,
          playbackRateRef.current
        );
        return;
      }

      if (!isOffline && failedSrc && failedSrc.includes('_320.mp4') && webFallbackUriRef.current !== failedSrc) {
        webFallbackUriRef.current = failedSrc;
        const fallbackSrc = failedSrc.replace('_320.mp4', '_160.mp4');
        if (isDspModified(audioFxRef.current) || webAudioGraphRef.current) {
          audio.crossOrigin = 'anonymous';
        } else {
          audio.removeAttribute('crossorigin');
        }
        audio.src = fallbackSrc;
        audio.playbackRate = playbackRateRef.current;
        audio.play().catch(() => {});
        return;
      }

      if (!isOffline && failedSrc && activeTrack?.youtubeId && failedSrc.includes('saavncdn.com')) {
        markStreamUrlFailed(failedSrc, activeTrack.youtubeId);
        webPlayModeRef.current = 'iframe';
        audio.removeAttribute('src');
        audio.load();
        setIsBuffering(true);
        setIsPlaying(true);
        isPlayingRef.current = true;
        ytBridgeRef.current?.loadVideo(
          activeTrack.youtubeId,
          0,
          true,
          volumeRef.current,
          isMutedRef.current,
          playbackRateRef.current
        );
        return;
      }

      if (!isOffline && failedSrc) {
        addToBoundedSet(badUrlsRef, failedSrc, MAX_BAD_URLS);
      }

      consecutiveErrorCountRef.current += 1;

      if (isOffline && consecutiveErrorCountRef.current <= 2) {
        const offlineHit = await findOfflineCachedTrack(failedSrc);
        if (playRequestIdRef.current !== reqSnapshot) return;
        if (offlineHit?.track) {
          if (offlineHit.qIdx !== -1) {
            playTrack(offlineHit.track, null, { fromQueue: true, queueIndex: offlineHit.qIdx });
          } else {
            playTrack(offlineHit.track);
          }
          showToast(`Offline mode: Playing cached "${offlineHit.track.title}"`);
          return;
        }
      }

      if (isOffline) {
        setIsPlaying(false);
        isPlayingRef.current = false;
        if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
          try {
            navigator.mediaSession.playbackState = 'paused';
          } catch {
            // ignore
          }
        }
        showToast('Network unavailable — connect to stream or play cached songs');
        return;
      }

      if (consecutiveErrorCountRef.current >= 3) {
        setIsPlaying(false);
        isPlayingRef.current = false;
        if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
          try {
            navigator.mediaSession.playbackState = 'paused';
          } catch {
            // ignore
          }
        }
        showToast('Playback interrupted — tap Play to retry');
        return;
      }

      if (playRequestIdRef.current === reqSnapshot) {
        handleNextTrack();
      }
    };

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    const mediaActions = [
      ['play', resumePlayback],
      ['pause', pausePlayback],
      ['stop', stopPlayback],
      ['previoustrack', handlePrevTrack],
      ['nexttrack', () => handleNextTrack()],
      ['seekforward', seekForward10],
      ['seekbackward', seekBackward10],
      ['seekto', (details) => {
        if (details && typeof details.seekTime === 'number') {
          seekTo(details.seekTime);
        }
      }]
    ];

    if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
      mediaActions.forEach(([action, handler]) => {
        try {
          navigator.mediaSession.setActionHandler(action, handler);
        } catch {
          // ignore unsupported handlers
        }
      });
    }

    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);

      if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
        mediaActions.forEach(([action]) => {
          try {
            navigator.mediaSession.setActionHandler(action, null);
          } catch {
            // ignore
          }
        });
      }
    };
  }, [applyWebAudioDsp, clearSwitchGuard, handleNextTrack, handlePrevTrack, isNative, pausePlayback, persistLastSession, playTrack, requestSwAudioPrecache, resumePlayback, seekBackward10, seekForward10, seekTo, showToast, stopPlayback, syncMediaSessionPosition]);

  // Network Online/Offline recovery + cleanup on unmount
  useEffect(() => {
    const onOnline = () => {
      badUrlsRef.current.clear();
      consecutiveErrorCountRef.current = 0;
      showToast('Back online — high-speed 320kbps streaming ready');
    };
    const onOffline = () => {
      showToast('Offline mode — cached songs remain playable');
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [showToast]);

  // Pre-warm top recent tracks so Home / Listen Again taps launch with 0ms delay on Mobile Web & APK
  useEffect(() => {
    if (didWarmInitialHistoryRef.current || !Array.isArray(history) || history.length === 0) return;
    didWarmInitialHistoryRef.current = true;
    const targets = history.slice(0, 4).filter(t => t?.youtubeId && !t?.audioUrl);
    if (targets.length > 0) {
      warmYtUpcomingStreams(targets, audioQualityRef.current).catch(() => {});
    }
  }, [history]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        const cur = (!isNative && webPlayModeRef.current === 'iframe')
          ? (ytBridgeRef.current?.getCurrentTime() ?? currentTimeRef.current)
          : (audioRef.current && !isNaN(audioRef.current.currentTime)
            ? audioRef.current.currentTime
            : currentTimeRef.current);
        seekTo(cur + 5);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        const cur = (!isNative && webPlayModeRef.current === 'iframe')
          ? (ytBridgeRef.current?.getCurrentTime() ?? currentTimeRef.current)
          : (audioRef.current && !isNaN(audioRef.current.currentTime)
            ? audioRef.current.currentTime
            : currentTimeRef.current);
        seekTo(cur - 5);
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        setVolumeLevel(Math.min(1, volumeRef.current + 0.05));
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        setVolumeLevel(Math.max(0, volumeRef.current - 0.05));
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        toggleMute();
      } else if (e.code === 'KeyL') {
        if (currentTrackRef.current) {
          toggleLike(currentTrackRef.current);
        }
      } else if (e.code === 'KeyF') {
        setIsExpandedPlayerOpen(prev => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isNative, seekTo, setVolumeLevel, toggleLike, toggleMute, togglePlay]);

  // Save exact playback state across tab hide / activity recreation / foreground return + release timers on unmount
  useEffect(() => {
    const audioInstance = audioRef.current;
    const saveNow = () => {
      persistLastSession({}, true);
      flushCloudSync();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        saveNow();
      } else if (document.visibilityState === 'visible') {
        if (isNative) {
          AurexAudio.getState().catch(() => {});
          return;
        }
        const audio = audioInstance;
        const track = currentTrackRef.current;
        if (webPlayModeRef.current === 'iframe' && track) {
          const cur = ytBridgeRef.current?.getCurrentTime() ?? currentTimeRef.current;
          setCurrentTime(cur);
          currentTimeRef.current = cur;
          syncMediaSessionMetadata(track, isPlayingRef.current ? 'playing' : 'paused');
          syncMediaSessionPosition(cur, durationRef.current, playbackRateRef.current);
          return;
        }
        if (audio && track) {
          const livePaused = audio.paused;
          setIsPlaying(!livePaused);
          isPlayingRef.current = !livePaused;
          if (!isNaN(audio.currentTime)) {
            setCurrentTime(audio.currentTime);
            currentTimeRef.current = audio.currentTime;
          }
          syncMediaSessionMetadata(track, livePaused ? 'paused' : 'playing');
          const liveDur = (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0)
            ? audio.duration
            : durationRef.current;
          syncMediaSessionPosition(audio.currentTime || 0, liveDur, playbackRateRef.current);
        }
      }
    };

    window.addEventListener('beforeunload', saveNow);
    window.addEventListener('pagehide', saveNow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', saveNow);
      window.removeEventListener('pagehide', saveNow);
      document.removeEventListener('visibilitychange', onVisibility);
      if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
      if (sleepTimerIntervalRef.current) clearInterval(sleepTimerIntervalRef.current);
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      if (switchGuardTimerRef.current) clearTimeout(switchGuardTimerRef.current);
      if (audioPrefetchTimerRef.current) clearTimeout(audioPrefetchTimerRef.current);
      if (audioPrefetchAbortRef.current) audioPrefetchAbortRef.current.abort();
      if (searchAbortRef.current) searchAbortRef.current.abort();
      if (!isNative && audioInstance) {
        audioInstance.pause();
      }
      if (webAudioGraphRef.current?.ctx && webAudioGraphRef.current.ctx.state !== 'closed') {
        webAudioGraphRef.current.ctx.close().catch(() => {});
        webAudioGraphRef.current = null;
      }
    };
  }, [flushCloudSync, isNative, persistLastSession, syncMediaSessionMetadata, syncMediaSessionPosition]);

  const addToQueue = useCallback((track) => {
    if (!track) return;
    const flagged = { ...applyQualityToTrack(track, audioQualityRef.current), _userQueued: true };
    setQueue(prev => {
      const curIdx = currentIndexRef.current;
      const ahead = prev.slice(curIdx + 1);
      if (isTrackAlreadyInQueue(ahead, track)) {
        return prev;
      }
      const next = [...prev, flagged];
      queueRef.current = next;
      if (isNative) {
        if (flagged.youtubeId && !flagged.audioUrl) {
          resolveTrackStream(flagged, audioQualityRef.current).then((res) => {
            if (res?.mode === 'audio' && res.url) {
              const ready = { ...flagged, audioUrl: res.url };
              setQueue(q => q.map(it => (it.id === ready.id ? ready : it)));
              AurexAudio.appendQueue({ tracks: [ready] }).catch(() => {});
            }
          }).catch(() => {});
        } else if (flagged.audioUrl) {
          AurexAudio.appendQueue({ tracks: [flagged] }).catch(() => {});
        }
      }
      persistLastSession({ queue: next, currentIndex: curIdx });
      return next;
    });
    showToast(`Added "${track.title}" to queue`);
  }, [isNative, persistLastSession, showToast]);

  const playNextInQueue = useCallback((track) => {
    if (!track) return;
    const flagged = { ...applyQualityToTrack(track, audioQualityRef.current), _userQueued: true };
    setQueue(prev => {
      const curIdx = currentIndexRef.current;
      const insertPos = curIdx + 1;
      const before = prev.slice(0, insertPos);
      const trackCanon = getCanonicalTitle(track.title);
      const after = prev.slice(insertPos).filter(
        t => t.id !== track.id && (!trackCanon || getCanonicalTitle(t.title) !== trackCanon)
      );
      const next = [...before, flagged, ...after];
      queueRef.current = next;
      visitedShuffleIndicesRef.current.delete(insertPos);
      if (isNative) {
        if (flagged.youtubeId && !flagged.audioUrl) {
          resolveTrackStream(flagged, audioQualityRef.current).then((res) => {
            if (res?.mode === 'audio' && res.url) {
              const ready = { ...flagged, audioUrl: res.url };
              setQueue(q => q.map(it => (it.id === ready.id ? ready : it)));
              AurexAudio.playNext({ track: ready }).catch(() => {});
            }
          }).catch(() => {});
        } else if (flagged.audioUrl) {
          AurexAudio.playNext({ track: flagged }).catch(() => {});
        }
      } else {
        scheduleAdjacentAudioPrefetch(next, curIdx);
      }
      persistLastSession({ queue: next, currentIndex: curIdx });
      return next;
    });
    showToast(`Playing "${track.title}" next`);
  }, [isNative, persistLastSession, scheduleAdjacentAudioPrefetch, showToast]);

  const removeFromQueue = useCallback((idx) => {
    const curIdx = currentIndexRef.current;
    if (idx === curIdx || idx < 0 || idx >= queueRef.current.length) return;
    const nextIdx = idx < curIdx ? curIdx - 1 : curIdx;

    if (isNative) {
      AurexAudio.removeQueueItem({ index: idx }).catch(() => {});
    }

    setQueue(prev => {
      if (idx < 0 || idx >= prev.length) return prev;
      const copy = [...prev];
      copy.splice(idx, 1);
      queueRef.current = copy;

      // Re-index shuffle visited & back stack cleanly when an entry shifts
      const remappedVisited = new Set();
      visitedShuffleIndicesRef.current.forEach(v => {
        if (v < idx) remappedVisited.add(v);
        else if (v > idx) remappedVisited.add(v - 1);
      });
      visitedShuffleIndicesRef.current = remappedVisited;
      shuffleNavHistoryRef.current = shuffleNavHistoryRef.current
        .filter(h => h !== idx)
        .map(h => (h > idx ? h - 1 : h));

      persistLastSession({ queue: copy, currentIndex: nextIdx });
      return copy;
    });

    if (idx < curIdx) {
      setCurrentIndex(nextIdx);
      currentIndexRef.current = nextIdx;
    }
  }, [isNative, persistLastSession]);

  // Custom Playlist Operations
  const createPlaylist = useCallback((name) => {
    const clean = (name || '').trim();
    if (!clean) return null;
    const newPl = {
      id: `user-pl-${Date.now()}`,
      name: clean,
      songs: []
    };
    setUserPlaylists(prev => {
      const updated = [newPl, ...prev];
      userPlaylistsRef.current = updated;
      try {
        localStorage.setItem(STORAGE_KEYS.PLAYLISTS, JSON.stringify(updated));
      } catch {
        // ignore
      }
      queueCloudSync({ userPlaylists: updated }, true);
      return updated;
    });
    showToast(`Playlist "${clean}" created`);
    return newPl;
  }, [queueCloudSync, showToast]);

  const addTrackToPlaylist = useCallback((playlistId, track) => {
    if (!playlistId || !track) return;
    setUserPlaylists(prev => {
      const updated = prev.map(pl => {
        if (pl.id !== playlistId) return pl;
        if (pl.songs.some(s => s.id === track.id)) return pl;
        return { ...pl, songs: [...pl.songs, track] };
      });
      userPlaylistsRef.current = updated;
      try {
        localStorage.setItem(STORAGE_KEYS.PLAYLISTS, JSON.stringify(updated));
      } catch {
        // ignore
      }
      queueCloudSync({ userPlaylists: updated }, true);
      return updated;
    });
    showToast(`Added "${track.title}" to playlist`);
  }, [queueCloudSync, showToast]);

  const removeTrackFromPlaylist = useCallback((playlistId, trackId) => {
    setUserPlaylists(prev => {
      const updated = prev.map(pl => {
        if (pl.id !== playlistId) return pl;
        return { ...pl, songs: pl.songs.filter(s => s.id !== trackId) };
      });
      userPlaylistsRef.current = updated;
      try {
        localStorage.setItem(STORAGE_KEYS.PLAYLISTS, JSON.stringify(updated));
      } catch {
        // ignore
      }
      queueCloudSync({ userPlaylists: updated }, true);
      return updated;
    });
  }, [queueCloudSync]);

  const deletePlaylist = useCallback((playlistId) => {
    setUserPlaylists(prev => {
      const updated = prev.filter(pl => pl.id !== playlistId);
      userPlaylistsRef.current = updated;
      try {
        localStorage.setItem(STORAGE_KEYS.PLAYLISTS, JSON.stringify(updated));
      } catch {
        // ignore
      }
      queueCloudSync({ userPlaylists: updated }, true);
      return updated;
    });
    showToast('Playlist deleted');
  }, [queueCloudSync, showToast]);

  const handleSearch = useCallback(async (query, autoPlayTop = false) => {
    const reqId = ++searchRequestIdRef.current;
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }

    setSearchQuery(query);
    if (!query || !query.trim()) {
      setIsSearching(false);
      setActiveFilterState('all');
      setSearchResults({
        topResult: null,
        songs: [],
        albums: [],
        artists: [],
        playlists: []
      });
      return;
    }

    const controller = new AbortController();
    searchAbortRef.current = controller;
    setIsSearching(true);

    const results = await searchMusic(query, { signal: controller.signal });
    if (searchRequestIdRef.current !== reqId || controller.signal.aborted || !results) return;
    setSearchResults(results);
    setIsSearching(false);

    // Pre-warm top search results asynchronously so clicking Play is instant (0ms, preserves mobile gesture!)
    const warmPool = [
      ...(results?.topResult?.songData ? [results.topResult.songData] : []),
      ...(Array.isArray(results?.songs) ? results.songs.slice(0, 3) : [])
    ];
    if (warmPool.length > 0) {
      warmYtUpcomingStreams(warmPool, audioQualityRef.current).catch(() => {});
    }

    if (autoPlayTop && results?.songs?.[0]) {
      playTrack(results.songs[0], null, { sourceName: `${results.songs[0].title} Radio` });
    }
  }, [playTrack]);

  const setActiveFilter = useCallback(async (nextFilter) => {
    const cleanFilter = ['all', 'songs', 'albums', 'artists', 'playlists'].includes(nextFilter) ? nextFilter : 'all';
    setActiveFilterState(cleanFilter);
    const activeQ = searchQuery.trim();
    if (!activeQ || cleanFilter === 'all') return;
    const reqId = searchRequestIdRef.current;
    try {
      const tabRes = await searchMusic(activeQ, { type: cleanFilter });
      if (searchRequestIdRef.current !== reqId || !tabRes) return;
      setSearchResults(prev => ({
        ...prev,
        ...(cleanFilter === 'songs' && tabRes.songs?.length ? { songs: tabRes.songs } : {}),
        ...(cleanFilter === 'albums' && tabRes.albums?.length ? { albums: tabRes.albums } : {}),
        ...(cleanFilter === 'artists' && tabRes.artists?.length ? { artists: tabRes.artists } : {}),
        ...(cleanFilter === 'playlists' && tabRes.playlists?.length ? { playlists: tabRes.playlists } : {})
      }));
    } catch {
      // keep existing partial results if tab enrichment fails
    }
  }, [searchQuery]);

  const clearHistory = useCallback(() => {
    setHistory([]);
    historyRef.current = [];
    try {
      localStorage.removeItem(STORAGE_KEYS.HISTORY);
    } catch {
      // ignore
    }
    queueCloudSync({ history: [] }, true);
    showToast('Listening history cleared');
  }, [queueCloudSync, showToast]);

  const setIsShuffle = useCallback((val) => {
    setIsShuffleState(val);
    isShuffleRef.current = val;
    if (val) {
      visitedShuffleIndicesRef.current = new Set([currentIndexRef.current]);
      shuffleNavHistoryRef.current = [];
    } else {
      shuffleNavHistoryRef.current = [];
    }
    if (isNative) {
      AurexAudio.setShuffle({ enabled: Boolean(val) }).catch(() => {});
    }
    persistLastSession({ isShuffle: val });
    showToast(val ? 'Shuffle enabled (Zero-repeat smart shuffle)' : 'Shuffle turned off');
  }, [isNative, persistLastSession, showToast]);

  const setAudioQuality = useCallback((nextQuality) => {
    const valid = ['320kbps', '160kbps', '96kbps'].includes(nextQuality) ? nextQuality : '320kbps';
    const prevQuality = audioQualityRef.current;
    setAudioQualityState(valid);
    audioQualityRef.current = valid;
    try {
      localStorage.setItem(STORAGE_KEYS.QUALITY, valid);
    } catch {
      // ignore storage errors
    }
    queueCloudSync({
      audioSettings: {
        quality: valid,
        volume: volumeRef.current,
        audioFx: audioFxRef.current
      }
    });

    const activeTrack = currentTrackRef.current;
    const curQueue = queueRef.current || [];
    const curIdx = currentIndexRef.current;
    const wasPlaying = isPlayingRef.current;
    const posSec = (!isNative && webPlayModeRef.current === 'iframe')
      ? (ytBridgeRef.current?.getCurrentTime() ?? currentTimeRef.current)
      : ((!isNative && audioRef.current && !isNaN(audioRef.current.currentTime))
        ? audioRef.current.currentTime
        : currentTimeRef.current);

    const updatedQueue = curQueue.map(item => applyQualityToTrack(item, valid));
    const updatedTrack = activeTrack ? applyQualityToTrack(activeTrack, valid) : null;

    if (updatedQueue.length > 0) {
      setQueue(updatedQueue);
      queueRef.current = updatedQueue;
    }
    if (updatedTrack) {
      setCurrentTrack(updatedTrack);
      currentTrackRef.current = updatedTrack;
      persistLastSession({ track: updatedTrack, queue: updatedQueue, currentTime: posSec });
    }

    const oldTier = prevQuality === '96kbps' ? '96kbps' : 'high';
    const newTier = valid === '96kbps' ? '96kbps' : 'high';

    if (isNative && activeTrack?.youtubeId && oldTier !== newTier) {
      resolveTrackStream(updatedTrack, valid).then((resolved) => {
        if (!resolved || resolved.mode !== 'audio' || !resolved.url) return;
        if (currentTrackRef.current?.id !== activeTrack.id) return;
        const freshTrack = { ...updatedTrack, audioUrl: resolved.url };
        const freshQueue = (queueRef.current || []).map(item =>
          item.id === freshTrack.id ? freshTrack : item
        );
        setCurrentTrack(freshTrack);
        currentTrackRef.current = freshTrack;
        setQueue(freshQueue);
        queueRef.current = freshQueue;
        const readyTracks = freshQueue.filter(item => Boolean(item?.audioUrl));
        const safeStart = Math.max(0, readyTracks.findIndex(item => item.id === freshTrack.id));
        AurexAudio.setQueueAndPlay({
          tracks: readyTracks.length > 0 ? readyTracks : [freshTrack],
          startIndex: safeStart,
          startPositionSec: Math.max(0, posSec || 0),
          autoPlay: wasPlaying,
          shuffle: isShuffleRef.current,
          repeatMode: repeatModeRef.current,
          playbackRate: playbackRateRef.current,
          volume: isMutedRef.current ? 0 : volumeRef.current
        }).catch(() => {});
      }).catch(() => {});
    } else if (updatedTrack && activeTrack && updatedTrack.audioUrl !== activeTrack.audioUrl) {
      if (isNative) {
        AurexAudio.setQueueAndPlay({
          tracks: updatedQueue.length > 0 ? updatedQueue : [updatedTrack],
          startIndex: updatedQueue.length > 0 ? curIdx : 0,
          startPositionSec: Math.max(0, posSec || 0),
          autoPlay: wasPlaying,
          shuffle: isShuffleRef.current,
          repeatMode: repeatModeRef.current,
          playbackRate: playbackRateRef.current,
          volume: isMutedRef.current ? 0 : volumeRef.current
        }).catch(() => {});
      } else if (audioRef.current && webPlayModeRef.current === 'audio') {
        const audio = audioRef.current;
        pendingResumeTimeRef.current = Math.max(0, posSec || 0);
        if (isDspModified(audioFxRef.current) || webAudioGraphRef.current) {
          audio.crossOrigin = 'anonymous';
        } else {
          audio.removeAttribute('crossorigin');
        }
        audio.src = updatedTrack.audioUrl;
        audio.playbackRate = playbackRateRef.current;
        if (wasPlaying) {
          audio.play().catch(() => {});
        } else {
          audio.load();
        }
      }
    }

    const isYtmOnly = Boolean(
      (activeTrack?.youtubeId || activeTrack?.source === 'ytm') &&
      (!updatedTrack?.audioUrl || !updatedTrack.audioUrl.includes('saavncdn.com'))
    );
    const label = isYtmOnly
      ? (valid === '96kbps' ? 'YouTube Music Saver Audio' : 'YouTube Music Full HD Audio')
      : (valid === '320kbps'
        ? '320kbps AAC Ultra HD'
        : valid === '160kbps'
          ? '160kbps AAC High'
          : '96kbps AAC Data Saver');
    showToast(`Streaming quality: ${label}`);
  }, [isNative, persistLastSession, queueCloudSync, showToast]);

  const setRepeatMode = useCallback((mode) => {
    setRepeatModeState(mode);
    repeatModeRef.current = mode;
    if (isNative) {
      AurexAudio.setRepeatMode({ mode }).catch(() => {});
    }
    persistLastSession({ repeatMode: mode });
    const label = mode === 'one' ? 'Repeat: Current Song' : mode === 'all' ? 'Repeat: Queue' : 'Repeat: Off';
    showToast(label);
  }, [isNative, persistLastSession, showToast]);

  const openCollection = useCallback(async (item) => {
    if (!item) return;
    if (Array.isArray(item.songs) && item.songs.length > 0) {
      playTrack(item.songs[0], item.songs, { keepQueue: true, sourceName: item.title });
      return;
    }
    if (item.browseId) {
      showToast(`Loading ${item.title}...`);
      const data = await fetchYtBrowseCollection(item.browseId, item.title);
      if (data?.tracks?.length > 0) {
        playTrack(data.tracks[0], data.tracks, {
          keepQueue: true,
          sourceName: data.title || item.title
        });
        return;
      }
    }
    handleSearch(item.searchTerm || item.title, true);
  }, [handleSearch, playTrack, showToast]);

  const handleYtStateChange = useCallback(({ isPlaying: nextPlaying, isBuffering: nextBuffering, currentTime: cur, duration: dur }) => {
    if (webPlayModeRef.current !== 'iframe') return;
    if (nextPlaying && !nextBuffering) {
      clearSwitchGuard();
      consecutiveErrorCountRef.current = 0;
    }
    if (typeof nextPlaying === 'boolean') {
      setIsPlaying(nextPlaying);
      isPlayingRef.current = nextPlaying;
    }
    if (typeof nextBuffering === 'boolean') {
      setIsBuffering(nextBuffering);
    }
    if (typeof dur === 'number' && dur > 0) {
      setDuration(dur);
      durationRef.current = dur;
    }
    if (typeof cur === 'number' && Number.isFinite(cur)) {
      setCurrentTime(cur);
      currentTimeRef.current = cur;
    }
    if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = nextPlaying ? 'playing' : 'paused';
      } catch {
        // ignore
      }
    }
    syncMediaSessionPosition(cur || 0, dur || durationRef.current, playbackRateRef.current);
  }, [clearSwitchGuard, syncMediaSessionPosition]);

  const handleYtProgress = useCallback(({ currentTime: cur, duration: dur }) => {
    if (webPlayModeRef.current !== 'iframe') return;
    if (typeof cur === 'number' && Number.isFinite(cur)) {
      setCurrentTime(cur);
      currentTimeRef.current = cur;
    }
    const effectiveDur = dur > 0 ? dur : durationRef.current;
    if (dur > 0 && Math.abs(dur - durationRef.current) > 1) {
      setDuration(dur);
      durationRef.current = dur;
    }
    const now = Date.now();
    if (now - lastPositionSyncAtRef.current >= 1000) {
      lastPositionSyncAtRef.current = now;
      syncMediaSessionPosition(cur || 0, effectiveDur, playbackRateRef.current);
    }
    if (now - lastSessionSaveAtRef.current >= SESSION_SAVE_THROTTLE_MS && currentTrackRef.current) {
      lastSessionSaveAtRef.current = now;
      const shouldCloudSync = now - lastCloudPositionSyncAtRef.current >= 15000;
      persistLastSession({ currentTime: cur || 0, duration: effectiveDur }, shouldCloudSync);
    }
  }, [persistLastSession, syncMediaSessionPosition]);

  const handleYtEnded = useCallback(() => {
    if (webPlayModeRef.current !== 'iframe') return;
    if (sleepTimerRef.current === 'end') {
      clearSwitchGuard();
      setIsPlaying(false);
      isPlayingRef.current = false;
      if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'paused';
        } catch {
          // ignore
        }
      }
      setSleepTimer(null);
      return;
    }
    isSwitchingTrackRef.current = true;
    handleNextTrack({ fromEnded: true });
  }, [clearSwitchGuard, handleNextTrack]);

  const handleYtError = useCallback(() => {
    if (webPlayModeRef.current !== 'iframe') return;
    clearSwitchGuard();
    setIsBuffering(false);
    consecutiveErrorCountRef.current += 1;
    if (consecutiveErrorCountRef.current < 3 && (queueRef.current?.length || 0) > currentIndexRef.current + 1) {
      handleNextTrack();
      return;
    }
    setIsPlaying(false);
    isPlayingRef.current = false;
    showToast('Playback unavailable for this track — try another song');
  }, [clearSwitchGuard, handleNextTrack, showToast]);

  const contextValue = useMemo(() => ({
    audioRef,
    currentTrack,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    volume,
    isMuted,
    playbackRate,
    audioQuality,
    audioFx,
    isAudioStudioOpen,
    sleepTimer,
    isFullSongEngine,
    queue,
    queueSource,
    isPlaylistQueue,
    history,
    currentIndex,
    isShuffle,
    repeatMode,
    likedTracks,
    likedTrackIds,
    userPlaylists,
    isExpandedPlayerOpen,
    expandedTab,
    toastMessage,
    searchQuery,
    isSearching,
    searchResults,
    activeFilter,
    relatedData,
    isAutoplay,

    playTrack,
    startRadio,
    refreshRelatedQueue,
    togglePlay,
    pausePlayback,
    resumePlayback,
    handleNextTrack,
    handlePrevTrack,
    seekTo,
    seekForward10,
    seekBackward10,
    setVolumeLevel,
    toggleMute,
    toggleLike,
    setPlaybackRate,
    setAudioQuality,
    updateAudioFx,
    setIsAudioStudioOpen,
    setTimerMinutes,
    setIsAutoplay,
    addToQueue,
    playNextInQueue,
    removeFromQueue,
    createPlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    deletePlaylist,
    clearHistory,
    showToast,
    setIsShuffle,
    setRepeatMode,
    setIsExpandedPlayerOpen,
    setExpandedTab,
    handleSearch,
    setActiveFilter,
    openCollection
  }), [
    activeFilter,
    addToQueue,
    addTrackToPlaylist,
    audioFx,
    audioQuality,
    clearHistory,
    createPlaylist,
    currentIndex,
    currentTime,
    currentTrack,
    deletePlaylist,
    duration,
    expandedTab,
    handleNextTrack,
    handlePrevTrack,
    handleSearch,
    history,
    openCollection,
    isAudioStudioOpen,
    isAutoplay,
    isBuffering,
    isExpandedPlayerOpen,
    isFullSongEngine,
    isMuted,
    isPlaying,
    isPlaylistQueue,
    isShuffle,
    likedTrackIds,
    likedTracks,
    playNextInQueue,
    playTrack,
    pausePlayback,
    resumePlayback,
    playbackRate,
    queue,
    queueSource,
    refreshRelatedQueue,
    relatedData,
    removeFromQueue,
    removeTrackFromPlaylist,
    repeatMode,
    searchQuery,
    searchResults,
    isSearching,
    seekBackward10,
    seekForward10,
    seekTo,
    setActiveFilter,
    setAudioQuality,
    setIsAudioStudioOpen,
    setIsAutoplay,
    setIsShuffle,
    setPlaybackRate,
    setRepeatMode,
    setTimerMinutes,
    setVolumeLevel,
    showToast,
    sleepTimer,
    startRadio,
    toastMessage,
    toggleLike,
    toggleMute,
    togglePlay,
    updateAudioFx,
    userPlaylists,
    volume
  ]);

  return (
    <PlayerContext.Provider value={contextValue}>
      <YouTubeEngine
        bridgeRef={ytBridgeRef}
        onStateChange={handleYtStateChange}
        onProgress={handleYtProgress}
        onEnded={handleYtEnded}
        onError={handleYtError}
      />
      {children}
    </PlayerContext.Provider>
  );
}

export function usePlayer() {
  return useContext(PlayerContext);
}
