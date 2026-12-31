import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Play,
  Pause,
  ChevronLeft,
  ChevronRight,
  Heart,
  Radio,
  Search,
  Sparkles
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePlayer } from '../context/PlayerContext';
import {
  fetchRelatedMusic,
  deduplicateTracks,
  extractDedupKeys,
  getPrimaryArtist
} from '../services/musicApi';

const FALLBACK_ART = '/aurex-logo.png';

const MOOD_CHIPS = [
  { label: 'For you', mood: 'All', searchQuery: '' },
  { label: 'Romance', mood: 'Romance', searchQuery: 'Bollywood Romantic hits' },
  { label: 'Punjabi', mood: 'Punjabi', searchQuery: 'Punjabi hits' },
  { label: 'Chill', mood: 'Chill', searchQuery: 'Lo-Fi Chill Hindi' },
  { label: 'Workout', mood: 'Workout', searchQuery: 'Workout Punjabi Hip Hop' },
  { label: 'Global Pop', mood: 'Global', searchQuery: 'Global Pop hits' }
];

const VIBE_DISCOVERY_TAGS = [
  'Bollywood Romantic',
  'Punjabi Hits',
  'Karan Aujla',
  'Diljit Dosanjh',
  'Global Pop',
  'Lo-Fi Chill'
];

export default function HomeFeed() {
  const { user, isAuthenticated } = useAuth();
  const {
    currentTrack,
    isPlaying,
    playTrack,
    togglePlay,
    handleSearch,
    history,
    likedTracks,
    likedTrackIds,
    toggleLike,
    relatedData,
    startRadio
  } = usePlayer();

  const [activeMood, setActiveMood] = useState('All');
  const [fetchedFeed, setFetchedFeed] = useState({
    seedId: null,
    moreFromArtist: [],
    youMightLike: [],
    similarArtists: []
  });

  const listenAgainRef = useRef(null);
  const quickPicksRef = useRef(null);
  const inspiredRef = useRef(null);
  const artistsRef = useRef(null);

  const seedTrack = useMemo(() => {
    if (currentTrack && currentTrack.title) return currentTrack;
    if (Array.isArray(history) && history.length > 0) return history[0];
    if (Array.isArray(likedTracks) && likedTracks.length > 0) return likedTracks[0];
    return null;
  }, [currentTrack, history, likedTracks]);

  // Fetch live personalized recommendations anchored to the user's active or recent song
  useEffect(() => {
    if (!seedTrack) return;
    if (
      currentTrack?.id === seedTrack.id &&
      (relatedData?.youMightLike?.length || relatedData?.moreFromArtist?.length)
    ) {
      return;
    }

    const controller = new AbortController();
    const exclude = new Set(extractDedupKeys(seedTrack));

    fetchRelatedMusic(seedTrack, exclude, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || !res) return;
        setFetchedFeed({
          seedId: seedTrack.id,
          moreFromArtist: res.moreFromArtist || [],
          youMightLike: res.youMightLike || [],
          similarArtists: res.similarArtists || []
        });
      })
      .catch(() => {});

    return () => controller.abort();
  }, [seedTrack, currentTrack?.id, relatedData]);

  const personalizedFeed = useMemo(() => {
    if (!seedTrack) {
      return { moreFromArtist: [], youMightLike: [], similarArtists: [] };
    }
    if (
      currentTrack?.id === seedTrack.id &&
      (relatedData?.youMightLike?.length || relatedData?.moreFromArtist?.length)
    ) {
      return {
        moreFromArtist: relatedData.moreFromArtist || [],
        youMightLike: relatedData.youMightLike || [],
        similarArtists: relatedData.similarArtists || []
      };
    }
    if (fetchedFeed.seedId === seedTrack.id) {
      return fetchedFeed;
    }
    return { moreFromArtist: [], youMightLike: [], similarArtists: [] };
  }, [seedTrack, currentTrack?.id, relatedData, fetchedFeed]);

  // Quick Picks built 100% from the user's real listening history, likes, and live API recommendations
  const quickPicksTracks = useMemo(() => {
    const userPool = deduplicateTracks([
      ...(history || []).slice(0, 8),
      ...(likedTracks || []).slice(0, 6),
      ...(personalizedFeed.youMightLike || []),
      ...(personalizedFeed.moreFromArtist || [])
    ]);

    if (activeMood === 'All') {
      return userPool.slice(0, 12);
    }

    const moodKey = activeMood.toLowerCase();
    const filtered = userPool.filter((t) => {
      const hay = `${t.genre || ''} ${t.language || ''} ${t.title || ''} ${t.artist || ''}`.toLowerCase();
      if (moodKey === 'romance') return hay.includes('roman') || hay.includes('love') || hay.includes('hindi');
      if (moodKey === 'punjabi') return hay.includes('punjabi');
      if (moodKey === 'chill') return hay.includes('chill') || hay.includes('soul') || hay.includes('indie') || hay.includes('lofi');
      if (moodKey === 'workout') return hay.includes('hip') || hay.includes('dance') || hay.includes('synth') || hay.includes('punjabi');
      if (moodKey === 'global') return hay.includes('english') || hay.includes('pop') || hay.includes('synth');
      return true;
    });

    return filtered.slice(0, 12);
  }, [activeMood, history, likedTracks, personalizedFeed]);

  const inspiredTracks = useMemo(() => {
    if (!seedTrack) return [];
    const exclude = new Set(extractDedupKeys(seedTrack));
    return deduplicateTracks(
      [...(personalizedFeed.youMightLike || []), ...(personalizedFeed.moreFromArtist || [])],
      exclude
    ).slice(0, 12);
  }, [seedTrack, personalizedFeed]);

  const listenerArtists = useMemo(() => {
    if (!seedTrack) return [];
    const seen = new Set();
    const list = [];

    const pushArtist = (name, avatar, sub = 'Artist') => {
      if (!name) return;
      const clean = name.trim();
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ name: clean, avatar: avatar || FALLBACK_ART, sub });
    };

    pushArtist(getPrimaryArtist(seedTrack), seedTrack.artistImage || seedTrack.artwork, 'Recently played');

    (history || []).slice(0, 8).forEach((t) => {
      pushArtist(getPrimaryArtist(t), t.artistImage || t.artwork, 'From your history');
    });

    (personalizedFeed.similarArtists || []).forEach((art) => {
      pushArtist(art.name, art.avatar, art.listeners || 'Similar artist');
    });

    return list.slice(0, 12);
  }, [seedTrack, history, personalizedFeed]);

  const scrollShelf = (ref, direction) => {
    if (!ref?.current) return;
    const distance = direction === 'left' ? -420 : 420;
    ref.current.scrollBy({ left: distance, behavior: 'smooth' });
  };

  const handlePlayOrToggle = (track) => {
    if (!track) return;
    if (currentTrack?.id === track.id) {
      togglePlay();
    } else {
      playTrack(track);
    }
  };

  const handleMoodChipClick = (chip) => {
    if (chip.mood === 'All') {
      setActiveMood('All');
      return;
    }
    if (!seedTrack && (!history || history.length === 0)) {
      handleSearch(chip.searchQuery);
      return;
    }
    setActiveMood(chip.mood);
  };

  const focusTopSearch = () => {
    const input = document.querySelector('.search-input');
    if (input) input.focus();
  };

  const userInitials = (user?.name || 'A')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(p => p[0]?.toUpperCase())
    .join('') || 'A';

  const firstName = user?.name ? user.name.split(/\s+/)[0] : '';
  const hasHistory = Array.isArray(history) && history.length > 0;
  const activeMoodChip = MOOD_CHIPS.find(c => c.mood === activeMood);

  return (
    <div className="ytm-home-container">
      {/* Subtle YouTube Music Atmospheric Top Backdrop */}
      <div className="ytm-ambient-backdrop" aria-hidden="true">
        {seedTrack?.artwork ? (
          <div
            className="ytm-ambient-art"
            style={{ backgroundImage: `url(${seedTrack.artwork})` }}
          />
        ) : (
          <div className="ytm-ambient-default" />
        )}
      </div>

      {/* 1. Mood & Activity Filter Chips */}
      <div className="ytm-chips-bar" role="tablist" aria-label="Music moods">
        {MOOD_CHIPS.map((chip) => {
          const isActive = activeMood === chip.mood;
          return (
            <button
              key={chip.mood}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`ytm-mood-chip ${isActive ? 'active' : ''}`}
              onClick={() => handleMoodChipClick(chip)}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Empty Home State (No pre-saved / trending clutter!) */}
      {!hasHistory && !seedTrack ? (
        <section className="ytm-empty-home-card glass-panel">
          <div className="ytm-empty-home-icon">
            <Sparkles size={26} />
          </div>
          <h1 className="ytm-empty-home-title">Search and play your music</h1>
          <p className="ytm-empty-home-sub">
            Your Home screen stays completely clean without pre-saved trending lists. Search any song or tap a vibe below to start listening — Listen again, Quick picks, and mixes build live from your taste.
          </p>
          <div className="ytm-empty-home-actions">
            <button
              type="button"
              className="ytm-empty-search-btn"
              onClick={focusTopSearch}
            >
              <Search size={16} />
              <span>Search songs</span>
            </button>
          </div>
          <div className="ytm-vibe-tags-row">
            {VIBE_DISCOVERY_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                className="ytm-vibe-tag-btn"
                onClick={() => handleSearch(tag)}
              >
                <Search size={12} />
                <span>{tag}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <>
          {/* 2. Listen again Shelf (User's Real Played History) */}
          {hasHistory && (
            <section className="ytm-section">
              <div className="ytm-section-header">
                <div className="ytm-section-title-group">
                  {isAuthenticated && (
                    <div className="ytm-header-avatar">{userInitials}</div>
                  )}
                  <div className="ytm-heading-stack">
                    <span className="ytm-eyebrow">
                      {firstName ? firstName.toUpperCase() : 'YOUR HISTORY'}
                    </span>
                    <h2 className="ytm-section-title">Listen again</h2>
                  </div>
                </div>

                <div className="ytm-header-actions">
                  <div className="ytm-scroll-arrows">
                    <button
                      type="button"
                      className="ytm-arrow-btn"
                      onClick={() => scrollShelf(listenAgainRef, 'left')}
                      aria-label="Scroll left"
                    >
                      <ChevronLeft size={18} />
                    </button>
                    <button
                      type="button"
                      className="ytm-arrow-btn"
                      onClick={() => scrollShelf(listenAgainRef, 'right')}
                      aria-label="Scroll right"
                    >
                      <ChevronRight size={18} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="ytm-shelf-row" ref={listenAgainRef}>
                {history.slice(0, 16).map((track, idx) => {
                  const isCurrent = currentTrack?.id === track.id;
                  const isCurrentPlaying = isCurrent && isPlaying;

                  return (
                    <div
                      key={`${track.id || idx}-top-${idx}`}
                      className={`ytm-square-card ${isCurrent ? 'is-active' : ''}`}
                      onClick={() => handlePlayOrToggle(track)}
                    >
                      <div className="ytm-square-art-wrap">
                        <img
                          src={track.artwork || FALLBACK_ART}
                          onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                          alt={track.title}
                          className="ytm-square-art"
                          loading="lazy"
                        />
                        <div className="ytm-square-scrim">
                          <button
                            type="button"
                            className="ytm-card-play-fab"
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePlayOrToggle(track);
                            }}
                            aria-label={isCurrentPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                          >
                            {isCurrentPlaying ? (
                              <Pause size={18} fill="currentColor" />
                            ) : (
                              <Play size={18} fill="currentColor" className="play-icon-offset" />
                            )}
                          </button>
                        </div>
                        {isCurrentPlaying && (
                          <div className="ytm-live-eq-badge">
                            <span className="mini-eq-bar" />
                            <span className="mini-eq-bar" />
                            <span className="mini-eq-bar" />
                          </div>
                        )}
                      </div>
                      <div className="ytm-card-meta">
                        <span className="ytm-card-title">{track.title}</span>
                        <span className="ytm-card-subtitle">{track.artist}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 3. Quick picks (Live Personalized 4-Row Column Grid) */}
          <section className="ytm-section">
            <div className="ytm-section-header">
              <div className="ytm-heading-stack">
                <span className="ytm-eyebrow">
                  {activeMood === 'All'
                    ? 'START RADIO FROM A SONG'
                    : `${activeMood.toUpperCase()} IN YOUR MIX`}
                </span>
                <h2 className="ytm-section-title">
                  {activeMood === 'All' ? 'Quick picks' : `${activeMood} quick picks`}
                </h2>
              </div>

              <div className="ytm-header-actions">
                {quickPicksTracks.length > 0 ? (
                  <>
                    <button
                      type="button"
                      className="ytm-outline-pill-btn"
                      onClick={() =>
                        playTrack(quickPicksTracks[0], quickPicksTracks, {
                          keepQueue: true,
                          sourceName: activeMood === 'All' ? 'Quick picks' : `${activeMood} quick picks`
                        })
                      }
                    >
                      Play all
                    </button>
                    {quickPicksTracks.length > 4 && (
                      <div className="ytm-scroll-arrows">
                        <button
                          type="button"
                          className="ytm-arrow-btn"
                          onClick={() => scrollShelf(quickPicksRef, 'left')}
                          aria-label="Scroll Quick picks left"
                        >
                          <ChevronLeft size={18} />
                        </button>
                        <button
                          type="button"
                          className="ytm-arrow-btn"
                          onClick={() => scrollShelf(quickPicksRef, 'right')}
                          aria-label="Scroll Quick picks right"
                        >
                          <ChevronRight size={18} />
                        </button>
                      </div>
                    )}
                  </>
                ) : activeMoodChip?.searchQuery ? (
                  <button
                    type="button"
                    className="ytm-outline-pill-btn"
                    onClick={() => handleSearch(activeMoodChip.searchQuery)}
                  >
                    Search {activeMood}
                  </button>
                ) : null}
              </div>
            </div>

            {quickPicksTracks.length > 0 ? (
              <div
                className={`ytm-quick-picks-grid ${quickPicksTracks.length <= 4 ? 'ytm-quick-picks-grid--compact' : ''}`}
                ref={quickPicksRef}
              >
                {quickPicksTracks.map((track, idx) => {
                  const isCurrent = currentTrack?.id === track.id;
                  const isCurrentPlaying = isCurrent && isPlaying;
                  const isLiked = likedTrackIds.has(track.id);

                  return (
                    <div
                      key={`${track.id || idx}-qp-${idx}`}
                      className={`ytm-quick-row ${isCurrent ? 'is-active' : ''}`}
                      onClick={() => handlePlayOrToggle(track)}
                    >
                      <div className="ytm-quick-thumb-wrap">
                        <img
                          src={track.artwork || FALLBACK_ART}
                          onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                          alt={track.title}
                          className="ytm-quick-thumb"
                          loading="lazy"
                        />
                        <div className="ytm-quick-thumb-overlay">
                          {isCurrentPlaying ? (
                            <div className="mini-eq">
                              <span className="mini-eq-bar" />
                              <span className="mini-eq-bar" />
                              <span className="mini-eq-bar" />
                            </div>
                          ) : (
                            <Play size={16} fill="currentColor" className="play-icon-offset" />
                          )}
                        </div>
                      </div>

                      <div className="ytm-quick-info">
                        <span className="ytm-quick-title">{track.title}</span>
                        <span className="ytm-quick-sub">
                          {track.artist}
                          {track.plays ? ` • ${track.plays} plays` : ''}
                        </span>
                      </div>

                      <div className="ytm-quick-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className={`ytm-row-icon-btn ${isLiked ? 'liked' : ''}`}
                          onClick={() => toggleLike(track)}
                          title={isLiked ? 'Remove from liked' : 'Like song'}
                        >
                          <Heart
                            size={16}
                            fill={isLiked ? '#ff0033' : 'none'}
                            color={isLiked ? '#ff0033' : 'currentColor'}
                          />
                        </button>
                        <button
                          type="button"
                          className="ytm-row-icon-btn"
                          onClick={() => startRadio(track)}
                          title="Start radio from this song"
                        >
                          <Radio size={16} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="ytm-mood-empty-box">
                <span>No {activeMood} songs in your listening history yet.</span>
                {activeMoodChip?.searchQuery && (
                  <button
                    type="button"
                    className="ytm-outline-pill-btn"
                    onClick={() => handleSearch(activeMoodChip.searchQuery)}
                  >
                    Find {activeMood} songs
                  </button>
                )}
              </div>
            )}
          </section>

          {/* 4. Inspired by Active / Recent Song */}
          {seedTrack && inspiredTracks.length > 0 && activeMood === 'All' && (
            <section className="ytm-section">
              <div className="ytm-section-header">
                <div className="ytm-heading-stack">
                  <span className="ytm-eyebrow">SIMILAR TO WHAT YOU LISTEN TO</span>
                  <h2 className="ytm-section-title">Inspired by {seedTrack.title}</h2>
                </div>

                <div className="ytm-header-actions">
                  <button
                    type="button"
                    className="ytm-outline-pill-btn"
                    onClick={() =>
                      playTrack(inspiredTracks[0], inspiredTracks, {
                        keepQueue: true,
                        sourceName: `Inspired by ${seedTrack.title}`
                      })
                    }
                  >
                    Play mix
                  </button>
                  <div className="ytm-scroll-arrows">
                    <button
                      type="button"
                      className="ytm-arrow-btn"
                      onClick={() => scrollShelf(inspiredRef, 'left')}
                      aria-label="Scroll left"
                    >
                      <ChevronLeft size={18} />
                    </button>
                    <button
                      type="button"
                      className="ytm-arrow-btn"
                      onClick={() => scrollShelf(inspiredRef, 'right')}
                      aria-label="Scroll right"
                    >
                      <ChevronRight size={18} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="ytm-shelf-row" ref={inspiredRef}>
                {inspiredTracks.map((track, idx) => {
                  const isCurrent = currentTrack?.id === track.id;
                  const isCurrentPlaying = isCurrent && isPlaying;

                  return (
                    <div
                      key={`${track.id || idx}-rec-${idx}`}
                      className={`ytm-square-card ${isCurrent ? 'is-active' : ''}`}
                      onClick={() => handlePlayOrToggle(track)}
                    >
                      <div className="ytm-square-art-wrap">
                        <img
                          src={track.artwork || FALLBACK_ART}
                          onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                          alt={track.title}
                          className="ytm-square-art"
                          loading="lazy"
                        />
                        <div className="ytm-square-scrim">
                          <button
                            type="button"
                            className="ytm-card-play-fab"
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePlayOrToggle(track);
                            }}
                            aria-label={isCurrentPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                          >
                            {isCurrentPlaying ? (
                              <Pause size={18} fill="currentColor" />
                            ) : (
                              <Play size={18} fill="currentColor" className="play-icon-offset" />
                            )}
                          </button>
                        </div>
                      </div>
                      <div className="ytm-card-meta">
                        <span className="ytm-card-title">{track.title}</span>
                        <span className="ytm-card-subtitle">{track.artist}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 5. Artists From Your Listening */}
          {listenerArtists.length > 0 && (
            <section className="ytm-section">
              <div className="ytm-section-header">
                <div className="ytm-heading-stack">
                  <span className="ytm-eyebrow">FROM YOUR LISTENING</span>
                  <h2 className="ytm-section-title">Artists</h2>
                </div>

                <div className="ytm-header-actions">
                  <div className="ytm-scroll-arrows">
                    <button
                      type="button"
                      className="ytm-arrow-btn"
                      onClick={() => scrollShelf(artistsRef, 'left')}
                      aria-label="Scroll artists left"
                    >
                      <ChevronLeft size={18} />
                    </button>
                    <button
                      type="button"
                      className="ytm-arrow-btn"
                      onClick={() => scrollShelf(artistsRef, 'right')}
                      aria-label="Scroll artists right"
                    >
                      <ChevronRight size={18} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="ytm-shelf-row" ref={artistsRef}>
                {listenerArtists.map((artist, idx) => (
                  <div
                    key={`${artist.name}-${idx}`}
                    className="ytm-artist-card"
                    onClick={() => handleSearch(artist.name)}
                  >
                    <div className="ytm-artist-avatar-wrap">
                      <img
                        src={artist.avatar || FALLBACK_ART}
                        onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                        alt={artist.name}
                        className="ytm-artist-avatar"
                        loading="lazy"
                      />
                      <div className="ytm-artist-overlay">
                        <Play size={22} fill="currentColor" className="play-icon-offset" />
                      </div>
                    </div>
                    <span className="ytm-artist-name">{artist.name}</span>
                    <span className="ytm-artist-sub">{artist.sub}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
