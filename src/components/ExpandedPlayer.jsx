import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ChevronDown,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Heart,
  Music2,
  Sparkles,
  Shuffle,
  Repeat,
  Repeat1,
  TrendingUp,
  UserCheck,
  Plus,
  X,
  Info,
  SlidersHorizontal,
  ListMusic,
  FileText
} from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { getTrackQualityDisplay } from '../services/musicApi';
import { fetchSynchronizedLyrics } from '../services/lyricsService';

const FALLBACK_ART = '/aurex-logo.png';

export default function ExpandedPlayer() {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    queue,
    queueSource,
    currentIndex,
    likedTrackIds,
    isShuffle,
    repeatMode,
    isExpandedPlayerOpen,
    expandedTab,
    audioQuality,
    audioFx,
    relatedData,

    togglePlay,
    playTrack,
    handleNextTrack,
    handlePrevTrack,
    seekTo,
    toggleLike,
    addToQueue,
    removeFromQueue,
    setIsShuffle,
    setRepeatMode,
    setIsExpandedPlayerOpen,
    setIsAudioStudioOpen,
    setExpandedTab,
    handleSearch
  } = usePlayer();

  const overlayRef = useRef(null);
  const bodyRef = useRef(null);
  const activeLyricRef = useRef(null);
  const lyricsScrollerRef = useRef(null);
  const isUserScrollingRef = useRef(false);
  const scrollTimeoutRef = useRef(null);
  const durationRef = useRef(duration);
  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  const [liveLyrics, setLiveLyrics] = useState([]);
  const [isLoadingLyrics, setIsLoadingLyrics] = useState(false);

  // Synchronized Lyrics Fetcher keyed strictly by current track
  useEffect(() => {
    if (!currentTrack) return;
    const controller = new AbortController();

    const loadLyrics = async () => {
      setIsLoadingLyrics(true);
      try {
        const lyrics = await fetchSynchronizedLyrics(
          currentTrack.title,
          currentTrack.artist,
          durationRef.current,
          { signal: controller.signal }
        );
        if (!controller.signal.aborted) {
          setLiveLyrics(lyrics || []);
        }
      } catch {
        // fallback handled inside service
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingLyrics(false);
        }
      }
    };

    loadLyrics();
    return () => controller.abort();
  }, [currentTrack]);

  // Active lyric line with 150ms vocal anticipation
  const activeLyricIndex = useMemo(() => {
    if (!liveLyrics || liveLyrics.length === 0) return -1;
    const syncTime = currentTime + 0.15;
    let activeIdx = -1;
    for (let i = 0; i < liveLyrics.length; i++) {
      if (syncTime >= liveLyrics[i].time) {
        activeIdx = i;
      } else {
        break;
      }
    }
    return activeIdx;
  }, [currentTime, liveLyrics]);

  useEffect(() => {
    if (overlayRef.current) overlayRef.current.scrollTop = 0;
    if (bodyRef.current && expandedTab !== 'player') {
      bodyRef.current.scrollTop = 0;
    }
  }, [expandedTab, isExpandedPlayerOpen]);

  useEffect(() => {
    if (expandedTab === 'lyrics' && !isUserScrollingRef.current) {
      const container = lyricsScrollerRef.current;
      const target = activeLyricRef.current;
      if (container && target) {
        const cRect = container.getBoundingClientRect();
        const tRect = target.getBoundingClientRect();
        const targetTop =
          container.scrollTop +
          (tRect.top - cRect.top) -
          container.clientHeight / 2 +
          target.offsetHeight / 2;
        container.scrollTo({
          top: Math.max(0, targetTop),
          behavior: 'smooth'
        });
      }
    }
    if (overlayRef.current && overlayRef.current.scrollTop !== 0) {
      overlayRef.current.scrollTop = 0;
    }
  }, [activeLyricIndex, expandedTab]);

  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    };
  }, []);

  const handleManualScroll = () => {
    isUserScrollingRef.current = true;
    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    scrollTimeoutRef.current = setTimeout(() => {
      isUserScrollingRef.current = false;
    }, 3500);
  };

  const [isDragging, setIsDragging] = useState(false);
  const [dragTime, setDragTime] = useState(0);

  if (!isExpandedPlayerOpen || !currentTrack) return null;

  const isLiked = likedTrackIds.has(currentTrack.id);
  const safeDuration = duration && duration > 0 ? duration : 210;
  const displayTime = isDragging ? dragTime : currentTime;
  const progressPercent = Math.min(100, Math.max(0, (displayTime / safeDuration) * 100));

  const formatSecs = (secs) => {
    if (isNaN(secs) || secs < 0) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const toggleRepeat = () => {
    if (repeatMode === 'off') setRepeatMode('all');
    else if (repeatMode === 'all') setRepeatMode('one');
    else setRepeatMode('off');
  };

  const qualityDisplay = getTrackQualityDisplay(currentTrack, audioQuality);
  const dspActive = Boolean(audioFx?.eqEnabled || audioFx?.loudnessNorm);
  const isPlayerFocusMobile = expandedTab === 'player';
  const desktopPanelTab = expandedTab === 'player' ? 'upNext' : expandedTab;

  return (
    <div
      ref={overlayRef}
      className={`expanded-player-overlay glass-panel ${
        isPlayerFocusMobile ? 'mobile-focus-player' : 'mobile-focus-panel'
      }`}
    >
      {/* Dynamic Ambient Artwork Backdrop */}
      <div
        className="ambient-bg"
        style={{ backgroundImage: `url(${currentTrack.artwork || FALLBACK_ART})` }}
      />

      {/* Clean Apple Music Style Top Bar (No Video Switcher, No Clutter) */}
      <div className="expanded-header">
        <button
          className="close-expanded-btn"
          onClick={() => setIsExpandedPlayerOpen(false)}
          title="Minimize player"
        >
          <ChevronDown size={28} />
        </button>

        <div className="tab-switcher">
          <button
            className={`tab-btn mobile-only-tab ${expandedTab === 'player' ? 'active' : ''}`}
            onClick={() => setExpandedTab('player')}
          >
            PLAYING
          </button>
          <button
            className={`tab-btn ${desktopPanelTab === 'upNext' && expandedTab !== 'player' ? 'active' : ''} ${expandedTab === 'player' ? 'desktop-default-tab' : ''}`}
            onClick={() => setExpandedTab('upNext')}
          >
            UP NEXT
          </button>
          <button
            className={`tab-btn ${expandedTab === 'lyrics' ? 'active' : ''}`}
            onClick={() => setExpandedTab('lyrics')}
          >
            LYRICS
          </button>
          <button
            className={`tab-btn ${expandedTab === 'related' ? 'active' : ''}`}
            onClick={() => setExpandedTab('related')}
          >
            RELATED
          </button>
        </div>

        <div className="expanded-header-right">
          <button
            className={`header-eq-btn ${dspActive ? 'eq-on' : ''}`}
            onClick={() => setIsAudioStudioOpen(true)}
            title="Audio Quality & Equalizer"
          >
            <SlidersHorizontal size={18} />
          </button>
          <button
            className={`header-like-btn ${isLiked ? 'liked' : ''}`}
            onClick={() => toggleLike(currentTrack)}
            title={isLiked ? 'Unlike' : 'Like'}
          >
            <Heart size={22} fill={isLiked ? '#ff4757' : 'none'} color={isLiked ? '#ff4757' : 'currentColor'} />
          </button>
        </div>
      </div>

      {/* Main Layout: Large Apple Music Player Hero + Queue/Lyrics/Related Panel */}
      <div className="expanded-body" ref={bodyRef}>
        {/* Artwork & Player Hero */}
        <div className="artwork-panel" onClick={!isPlayerFocusMobile ? () => setExpandedTab('player') : undefined}>
          <div className={`album-art-card ${isPlaying ? 'playing-art spinning-glow' : 'paused-art'}`}>
            <img
              src={currentTrack.artwork || FALLBACK_ART}
              onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
              alt={currentTrack.title}
              className="expanded-artwork"
            />
          </div>

          <div className="track-expanded-meta">
            <div className="meta-main-text">
              <h1 className="expanded-title">{currentTrack.title}</h1>
              <h3 className="expanded-artist">{currentTrack.artist}</h3>
            </div>
            {!isPlayerFocusMobile && (
              <button
                type="button"
                className="mobile-mini-play-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  togglePlay();
                }}
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" className="play-icon-offset" />}
              </button>
            )}
          </div>

          {/* Spacious Apple-Music Style Seek Bar + 5-Button Transport */}
          <div className="expanded-transport">
            <div className="expanded-seek-row">
              <input
                type="range"
                min={0}
                max={safeDuration}
                step={0.1}
                value={displayTime || 0}
                onMouseDown={(e) => {
                  setIsDragging(true);
                  setDragTime(parseFloat(e.target.value));
                }}
                onTouchStart={(e) => {
                  setIsDragging(true);
                  setDragTime(parseFloat(e.target.value));
                }}
                onChange={(e) => setDragTime(parseFloat(e.target.value))}
                onMouseUp={(e) => {
                  seekTo(parseFloat(e.target.value));
                  setIsDragging(false);
                }}
                onTouchEnd={(e) => {
                  seekTo(parseFloat(e.target.value));
                  setIsDragging(false);
                }}
                className="seek-slider expanded-slider"
                style={{
                  background: `linear-gradient(to right, #ffffff 0%, #ffffff ${progressPercent}%, rgba(255,255,255,0.22) ${progressPercent}%, rgba(255,255,255,0.22) 100%)`
                }}
              />
              <div className="seek-timestamps-pair">
                <span className="seek-timestamp">{formatSecs(displayTime)}</span>
                <button
                  type="button"
                  className="subtle-quality-link"
                  onClick={() => setIsAudioStudioOpen(true)}
                  title="Audio Quality & EQ"
                >
                  {qualityDisplay.shortLabel}
                </button>
                <span className="seek-timestamp">{formatSecs(safeDuration)}</span>
              </div>
            </div>

            <div className="expanded-btn-row">
              <button
                className={`ctrl-btn ${isShuffle ? 'active-ctrl' : ''}`}
                onClick={() => setIsShuffle(!isShuffle)}
                title="Shuffle"
              >
                <Shuffle size={20} />
              </button>

              <button className="ctrl-btn" onClick={handlePrevTrack} title="Previous">
                <SkipBack size={30} fill="currentColor" />
              </button>

              <button
                className={`play-pause-main expanded-play-btn ${isBuffering ? 'buffering-pulse' : ''}`}
                onClick={togglePlay}
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause size={32} fill="currentColor" /> : <Play size={32} fill="currentColor" className="play-icon-offset" />}
              </button>

              <button className="ctrl-btn" onClick={() => handleNextTrack()} title="Next">
                <SkipForward size={30} fill="currentColor" />
              </button>

              <button
                className={`ctrl-btn ${repeatMode !== 'off' ? 'active-ctrl' : ''}`}
                onClick={toggleRepeat}
                title={`Repeat: ${repeatMode}`}
              >
                {repeatMode === 'one' ? <Repeat1 size={20} /> : <Repeat size={20} />}
              </button>
            </div>

            {/* Clean Apple Music Bottom Action Row */}
            <div className="expanded-dock-actions">
              <button
                type="button"
                className="dock-action-btn"
                onClick={() => setExpandedTab('lyrics')}
                title="Lyrics"
              >
                <FileText size={18} />
                <span>Lyrics</span>
              </button>
              <button
                type="button"
                className={`dock-action-btn ${dspActive ? 'active' : ''}`}
                onClick={() => setIsAudioStudioOpen(true)}
                title="Audio Quality & Equalizer"
              >
                <SlidersHorizontal size={18} />
                <span>Studio EQ</span>
              </button>
              <button
                type="button"
                className="dock-action-btn"
                onClick={() => setExpandedTab('upNext')}
                title="Up Next Queue"
              >
                <ListMusic size={18} />
                <span>Up Next</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Side / Secondary View: Up Next, Lyrics, Related */}
        <div className="tab-content-panel">
          {/* UP NEXT Queue (Clean Header without Autoplay Switch or Refresh clutter) */}
          {desktopPanelTab === 'upNext' && (
            <div className="up-next-container">
              <div className="queue-header">
                <div className="queue-title-wrap">
                  <h3>Playing Next</h3>
                  <span className="queue-count">{queueSource} • {queue.length} songs</span>
                </div>
              </div>

              <div className="queue-list">
                {queue.map((track, idx) => {
                  const isCurrent = idx === currentIndex;
                  const isPast = idx < currentIndex;
                  return (
                    <div
                      key={`${track.id}-${idx}`}
                      className={`queue-item ${isCurrent ? 'current-playing' : ''} ${isPast ? 'past-queue-item' : ''}`}
                      onClick={() => playTrack(track, null, { fromQueue: true, queueIndex: idx })}
                    >
                      <span className="queue-index">
                        {isCurrent && isPlaying ? (
                          <div className="mini-eq">
                            <span className="mini-eq-bar" />
                            <span className="mini-eq-bar" />
                            <span className="mini-eq-bar" />
                          </div>
                        ) : (
                          idx + 1
                        )}
                      </span>
                      <img
                        src={track.artwork || FALLBACK_ART}
                        onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                        alt={track.title}
                        className="queue-thumb"
                      />
                      <div className="queue-info">
                        <span className="queue-song-title">
                          {track.title}
                          {track._userQueued && <span className="queued-badge">Queued</span>}
                        </span>
                        <span className="queue-artist">{track.artist}</span>
                      </div>
                      <span className="queue-duration">{track.duration}</span>
                      {!isCurrent && (
                        <button
                          className="queue-remove-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeFromQueue(idx);
                          }}
                          title="Remove from queue"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Synced Lyrics */}
          {desktopPanelTab === 'lyrics' && (
            <div className="lyrics-container">
              <div className="lyrics-header">
                <h3>Lyrics</h3>
              </div>

              {isLoadingLyrics ? (
                <div className="no-lyrics">
                  <div className="eq-container" style={{ margin: '30px auto' }}>
                    <div className="eq-bar" />
                    <div className="eq-bar" />
                    <div className="eq-bar" />
                    <div className="eq-bar" />
                  </div>
                  <p>Loading lyrics for "{currentTrack.title}"...</p>
                </div>
              ) : (
                <div
                  className="lyrics-scroller"
                  ref={lyricsScrollerRef}
                  onScroll={handleManualScroll}
                  onTouchStart={handleManualScroll}
                  onWheel={handleManualScroll}
                >
                  {liveLyrics && liveLyrics.length > 0 ? (
                    liveLyrics.map((line, idx) => {
                      const isPassed = idx < activeLyricIndex;
                      const isHighlight = idx === activeLyricIndex;

                      return (
                        <p
                          key={idx}
                          ref={isHighlight ? activeLyricRef : null}
                          onClick={() => seekTo(line.time)}
                          className={`lyric-line ${isHighlight ? 'active-lyric' : ''} ${isPassed ? 'passed-lyric' : ''}`}
                          title={`Jump to ${Math.floor(line.time / 60)}:${Math.floor(line.time % 60).toString().padStart(2, '0')}`}
                        >
                          {line.text}
                        </p>
                      );
                    })
                  ) : (
                    <div className="no-lyrics">
                      <Music2 size={48} className="no-lyrics-icon" />
                      <p>Lyrics currently unavailable for this track</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Related Tracks & Artists */}
          {desktopPanelTab === 'related' && (
            <div className="yt-related-container">
              <div className="related-sub-section">
                <div className="section-head">
                  <Sparkles size={18} className="sec-icon" />
                  <h4>Similar to "{currentTrack.title}"</h4>
                </div>
                <div className="yt-related-list">
                  {(relatedData.youMightLike || []).slice(0, 6).map((track, idx) => (
                    <div
                      key={`${track.id || idx}-${idx}`}
                      className="yt-rel-track-row"
                      onClick={() => playTrack(track)}
                    >
                      <img
                        src={track.artwork || FALLBACK_ART}
                        onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                        alt={track.title}
                        className="yt-rel-thumb"
                      />
                      <div className="yt-rel-info">
                        <span className="yt-rel-title">{track.title}</span>
                        <span className="yt-rel-artist">{track.artist}</span>
                      </div>
                      <span className="yt-rel-duration">{track.duration}</span>
                      <button
                        className="yt-rel-queue-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          addToQueue(track);
                        }}
                        title="Add to Queue"
                      >
                        <Plus size={15} />
                      </button>
                      <button
                        className="yt-rel-play-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          playTrack(track);
                        }}
                        title="Play"
                      >
                        <Play size={16} fill="currentColor" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="related-sub-section">
                <div className="section-head">
                  <TrendingUp size={18} className="sec-icon" />
                  <h4>More from {currentTrack.primarySinger || currentTrack.artist.split(/[,&]/)[0].trim()}</h4>
                </div>
                <div className="yt-related-list">
                  {(relatedData.moreFromArtist || []).slice(0, 6).map((track, idx) => (
                    <div
                      key={`${track.id || idx}-${idx}`}
                      className="yt-rel-track-row"
                      onClick={() => playTrack(track)}
                    >
                      <img
                        src={track.artwork || FALLBACK_ART}
                        onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                        alt={track.title}
                        className="yt-rel-thumb"
                      />
                      <div className="yt-rel-info">
                        <span className="yt-rel-title">{track.title}</span>
                        <span className="yt-rel-artist">{track.album || track.artist}</span>
                      </div>
                      <span className="yt-rel-duration">{track.duration}</span>
                      <button
                        className="yt-rel-queue-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          addToQueue(track);
                        }}
                        title="Add to Queue"
                      >
                        <Plus size={15} />
                      </button>
                      <button
                        className="yt-rel-play-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          playTrack(track);
                        }}
                        title="Play"
                      >
                        <Play size={16} fill="currentColor" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="related-sub-section">
                <div className="section-head">
                  <UserCheck size={18} className="sec-icon" />
                  <h4>Similar Artists</h4>
                </div>
                <div className="similar-artists-grid">
                  {(relatedData.similarArtists || []).map((art, idx) => (
                    <div
                      key={idx}
                      className="similar-artist-chip"
                      onClick={() => {
                        setIsExpandedPlayerOpen(false);
                        handleSearch(art.name);
                      }}
                      title={`Search ${art.name}`}
                    >
                      <img
                        src={art.avatar || FALLBACK_ART}
                        onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                        alt={art.name}
                        className="sim-artist-avatar"
                      />
                      <span className="sim-artist-name">{art.name}</span>
                      <span className="sim-artist-listeners">{art.listeners}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="related-sub-section">
                <div className="section-head">
                  <Info size={18} className="sec-icon" />
                  <h4>About {currentTrack.primarySinger || currentTrack.artist.split(/[,&]/)[0].trim()}</h4>
                </div>
                <div className="artist-bio-card glass-panel">
                  <p className="bio-text">
                    {relatedData.artistBio ||
                      `${currentTrack.artist} on AUREX.`}
                  </p>
                  <div className="bio-footer">
                    <span className="bio-stat">Artist</span>
                    <button
                      className="bio-view-btn"
                      onClick={() => {
                        setIsExpandedPlayerOpen(false);
                        handleSearch(currentTrack.primarySinger || currentTrack.artist.split(/[,&]/)[0].trim());
                      }}
                    >
                      View All Songs
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
