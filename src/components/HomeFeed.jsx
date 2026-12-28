import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Play,
  Pause,
  Sparkles,
  Flame,
  Radio,
  TrendingUp,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Heart,
  Search
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePlayer } from '../context/PlayerContext';
import {
  fetchRelatedMusic,
  getInstantRelatedTracks,
  deduplicateTracks,
  extractDedupKeys,
  getPrimaryArtist
} from '../services/musicApi';
import {
  LOCAL_CATALOG,
  TRENDING_HITS,
  BOLLYWOOD_SPECIAL,
  TOP_CHARTS_INDIA
} from '../services/localCatalog';

const FALLBACK_ART = '/aurex-logo.png';

export default function HomeFeed() {
  const { user } = useAuth();
  const {
    currentTrack,
    isPlaying,
    playTrack,
    togglePlay,
    handleSearch,
    history,
    likedTrackIds,
    toggleLike,
    relatedData
  } = usePlayer();

  const [activeMood, setActiveMood] = useState('All');
  const [fetchedFeed, setFetchedFeed] = useState({
    seedId: null,
    moreFromArtist: [],
    youMightLike: [],
    similarArtists: []
  });
  const carouselRef = useRef(null);

  // Drive Home dynamically from whatever song the user is listening to or last played
  const seedTrack = useMemo(() => {
    if (currentTrack && currentTrack.title) return currentTrack;
    if (Array.isArray(history) && history.length > 0) return history[0];
    return null;
  }, [currentTrack, history]);

  // Fetch personalized YouTube-Music style related tracks anchored to the user's seedTrack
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
    const exclude = new Set(extractDedupKeys(seedTrack));
    const instant = getInstantRelatedTracks(seedTrack, exclude);
    return {
      moreFromArtist: instant.slice(0, 6),
      youMightLike: instant,
      similarArtists: []
    };
  }, [seedTrack, currentTrack?.id, relatedData, fetchedFeed]);

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  };

  const moodChips = [
    { label: '✨ For You', mood: 'All' },
    { label: '🔥 Trending', mood: 'Trending' },
    { label: '💖 Romance', mood: 'Romance' },
    { label: '⚡ Punjabi', mood: 'Punjabi' },
    { label: '🌙 Chill', mood: 'Chill' },
    { label: '🎧 Global Pop', mood: 'Global' }
  ];

  // Filter out pre-saved Arijit fallback dominance: 'All' adapts 100% from user's played tracks + related songs
  const quickPicksTracks = useMemo(() => {
    if (activeMood === 'All') {
      const played = (history || []).slice(0, 6);
      if (played.length >= 6 || !seedTrack) return played;
      const exclude = new Set();
      played.forEach(t => extractDedupKeys(t).forEach(k => exclude.add(k)));
      const relatedPool = deduplicateTracks(
        [...(personalizedFeed.youMightLike || []), ...(personalizedFeed.moreFromArtist || [])],
        exclude
      );
      return [...played, ...relatedPool].slice(0, 6);
    }
    if (activeMood === 'Trending') return TRENDING_HITS;
    if (activeMood === 'Romance') return BOLLYWOOD_SPECIAL;
    if (activeMood === 'Punjabi') {
      return LOCAL_CATALOG.filter(t => t.language === 'punjabi').slice(0, 6);
    }
    if (activeMood === 'Chill') {
      return LOCAL_CATALOG.filter(t => (t.genre || '').toLowerCase().includes('chill') || (t.genre || '').toLowerCase().includes('soul')).slice(0, 6);
    }
    if (activeMood === 'Global') {
      return LOCAL_CATALOG.filter(t => t.language === 'english').slice(0, 6);
    }
    return (history || []).slice(0, 6);
  }, [activeMood, history, seedTrack, personalizedFeed]);

  // Build "Inspired by What You Listen To" grid exclusively from user's played song taste
  const inspiredTracks = useMemo(() => {
    if (!seedTrack) return [];
    const exclude = new Set(extractDedupKeys(seedTrack));
    const combined = deduplicateTracks(
      [...(personalizedFeed.youMightLike || []), ...(personalizedFeed.moreFromArtist || [])],
      exclude
    );
    return combined.slice(0, 10);
  }, [seedTrack, personalizedFeed]);

  // Build clean artist row based on artists user actually listens to + similar voices
  const listenerArtists = useMemo(() => {
    if (!seedTrack) return [];
    const seen = new Set();
    const list = [];

    const pushArtist = (name, avatar, topSong = null, sub = 'Based on your taste') => {
      if (!name) return;
      const key = name.toLowerCase().trim();
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ name, avatar: avatar || FALLBACK_ART, topSong, sub });
    };

    const seedArtist = getPrimaryArtist(seedTrack);
    pushArtist(seedArtist, seedTrack.artistImage || seedTrack.artwork, seedTrack, 'Your Recent Play');

    (history || []).slice(0, 8).forEach((t) => {
      pushArtist(getPrimaryArtist(t), t.artistImage || t.artwork, t, 'Recently Played');
    });

    (personalizedFeed.similarArtists || []).forEach((art) => {
      pushArtist(art.name, art.avatar, null, art.listeners || 'Similar Artist');
    });

    return list.slice(0, 10);
  }, [seedTrack, history, personalizedFeed]);

  const scrollCarousel = (direction) => {
    if (carouselRef.current) {
      const scrollAmount = direction === 'left' ? -380 : 380;
      carouselRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  const quickDiscoveryTags = ['Punjabi Hits', 'Bollywood Romantic', 'Karan Aujla', 'Diljit Dosanjh', 'Global Pop', 'Lo-Fi Chill'];
  const seedPrimaryArtist = seedTrack ? getPrimaryArtist(seedTrack) : '';

  const firstName = user?.name ? user.name.split(/\s+/)[0] : '';

  return (
    <div className="home-feed-container">
      {/* Top Greeting Header */}
      <div className="home-greeting-row">
        <div className="greeting-text-wrap">
          <span className="greeting-pill">
            <Sparkles size={13} className="sparkle-gold" />
            <span>A U R E X • SOUND. REDEFINED.</span>
          </span>
          <h1 className="greeting-heading">{firstName ? `${getGreeting()}, ${firstName}` : getGreeting()}</h1>
        </div>
      </div>

      {/* Mood Filter Chips */}
      <div className="mood-chips-bar">
        {moodChips.map((chip, idx) => (
          <button
            key={idx}
            className={`mood-chip ${activeMood === chip.mood ? 'active-mood-chip' : ''}`}
            onClick={() => setActiveMood(chip.mood)}
          >
            <span>{chip.label}</span>
          </button>
        ))}
      </div>

      {/* Personalized Dynamic Hero: Mirrors User's Own Active / Recent Track (Never pre-saved Arijit!) */}
      {seedTrack ? (
        <div className="hero-banner glass-panel">
          <div
            className="hero-ambient-glow"
            style={{ backgroundImage: `url(${seedTrack.artwork || FALLBACK_ART})` }}
          />
          <div className="banner-content">
            <div className="banner-badge-row">
              <span className="banner-badge gold-badge">
                <Radio size={13} />
                <span>{currentTrack?.id === seedTrack.id && isPlaying ? 'NOW PLAYING' : 'BASED ON YOUR LISTENING'}</span>
              </span>
            </div>

            <h1 className="banner-title">{seedTrack.title}</h1>
            <p className="banner-artist-text">{seedTrack.artist}</p>
            <p className="banner-sub">
              Personalized Home radio and mixes curated automatically from what you listen to.
            </p>

            <div className="banner-buttons">
              <button
                className="banner-play-btn glow-yellow"
                onClick={() => {
                  if (currentTrack?.id === seedTrack.id) {
                    togglePlay();
                  } else {
                    playTrack(seedTrack);
                  }
                }}
              >
                {currentTrack?.id === seedTrack.id && isPlaying ? (
                  <>
                    <Pause size={20} fill="currentColor" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play size={20} fill="currentColor" className="play-icon-offset" />
                    <span>{currentTrack?.id === seedTrack.id ? 'Resume' : 'Play'}</span>
                  </>
                )}
              </button>

              <button
                className="banner-radio-btn"
                onClick={() => handleSearch(seedPrimaryArtist)}
              >
                <Search size={16} />
                <span>More by {seedPrimaryArtist || 'Artist'}</span>
              </button>
            </div>
          </div>

          <div className="banner-art-wrap">
            <img
              src={seedTrack.artwork || FALLBACK_ART}
              onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
              alt={seedTrack.title}
              className="banner-img"
            />
            {currentTrack?.id === seedTrack.id && isPlaying && (
              <div className="banner-live-eq">
                <span className="eq-bar" />
                <span className="eq-bar" />
                <span className="eq-bar" />
                <span className="eq-bar" />
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="hero-banner hero-welcome-card glass-panel">
          <div className="banner-content" style={{ maxWidth: '100%' }}>
            <div className="banner-badge-row">
              <span className="banner-badge gold-badge">
                <Sparkles size={13} />
                <span>YOUR PERSONALIZED MUSIC SPACE</span>
              </span>
            </div>
            <h1 className="banner-title">Play What You Love</h1>
            <p className="banner-artist-text">
              Search any song above or tap a vibe below — your Home screen instantly builds around your taste.
            </p>
            <div className="mood-chips-bar" style={{ marginTop: 8 }}>
              {quickDiscoveryTags.map((tag) => (
                <button
                  key={tag}
                  className="mood-chip"
                  onClick={() => handleSearch(tag)}
                >
                  <Search size={12} style={{ marginRight: 6 }} />
                  <span>{tag}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Quick Picks Grid (Driven by Played History + Related Recommendations, or Selected Mood Filter) */}
      {quickPicksTracks.length > 0 && (
        <div className="quick-tiles-grid">
          {quickPicksTracks.map((track, idx) => {
            const isCurrent = currentTrack?.id === track.id;
            const isCurrentPlaying = isCurrent && isPlaying;

            return (
              <div
                key={`${track.id || idx}-${idx}`}
                className={`quick-tile-card ${isCurrent ? 'active-quick-tile' : ''}`}
                onClick={() => {
                  if (isCurrent) {
                    togglePlay();
                  } else {
                    playTrack(track);
                  }
                }}
              >
                <img
                  src={track.artwork || FALLBACK_ART}
                  onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                  alt={track.title}
                  className="quick-tile-thumb"
                />
                <div className="quick-tile-info">
                  <span className="quick-tile-title">{track.title}</span>
                  <span className="quick-tile-artist">{track.artist}</span>
                </div>
                <button
                  className={`quick-tile-play-btn ${isCurrentPlaying ? 'tile-playing' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isCurrent) {
                      togglePlay();
                    } else {
                      playTrack(track);
                    }
                  }}
                >
                  {isCurrentPlaying ? (
                    <Pause size={18} fill="currentColor" />
                  ) : (
                    <Play size={18} fill="currentColor" className="play-icon-offset" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* "Listen Again" Horizontal Carousel (Strictly User's Real Played Songs) */}
      {history && history.length > 0 && (
        <div className="home-section listen-again-section">
          <div className="section-title-wrap">
            <div className="section-left-title">
              <RotateCcw size={22} className="section-title-icon" />
              <h2 className="home-section-title">Listen Again</h2>
            </div>
            <div className="carousel-nav-arrows">
              <button
                className="carousel-arrow-btn"
                onClick={() => scrollCarousel('left')}
                title="Previous"
              >
                <ChevronLeft size={20} />
              </button>
              <button
                className="carousel-arrow-btn"
                onClick={() => scrollCarousel('right')}
                title="Next"
              >
                <ChevronRight size={20} />
              </button>
            </div>
          </div>

          <div className="listen-again-carousel" ref={carouselRef}>
            {history.slice(0, 16).map((track, idx) => {
              const isCurrent = currentTrack?.id === track.id;
              const isCurrentPlaying = isCurrent && isPlaying;

              return (
                <div
                  key={`${track.id || idx}-${idx}`}
                  className={`listen-again-card ${isCurrent ? 'active-history-card' : ''}`}
                  onClick={() => {
                    if (isCurrent) {
                      togglePlay();
                    } else {
                      playTrack(track);
                    }
                  }}
                >
                  <div className="listen-card-thumb-wrap">
                    <img
                      src={track.artwork || FALLBACK_ART}
                      onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                      alt={track.title}
                      className="listen-card-thumb"
                    />
                    <div className="listen-card-overlay">
                      <button className="listen-play-btn glow-yellow">
                        {isCurrentPlaying ? (
                          <Pause size={20} fill="currentColor" />
                        ) : (
                          <Play size={20} fill="currentColor" className="play-icon-offset" />
                        )}
                      </button>
                    </div>
                    {isCurrentPlaying && (
                      <div className="listen-card-eq">
                        <span className="mini-eq-bar" />
                        <span className="mini-eq-bar" />
                        <span className="mini-eq-bar" />
                      </div>
                    )}
                  </div>
                  <div className="listen-card-info">
                    <span className="listen-card-title">{track.title}</span>
                    <span className="listen-card-artist">{track.artist}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dynamic Related Recommendations Based on User's Listening (YouTube Music Style) */}
      {seedTrack && inspiredTracks.length > 0 && (
        <div className="home-section">
          <div className="section-title-wrap">
            <div className="section-left-title">
              <Sparkles size={22} className="section-title-icon" />
              <div>
                <h2 className="home-section-title">Inspired by {seedTrack.title}</h2>
                <span className="section-subtitle">Recommended tracks matched to what you listen to</span>
              </div>
            </div>
            <button
              className="play-all-pill-btn"
              onClick={() =>
                playTrack(inspiredTracks[0], inspiredTracks, {
                  keepQueue: true,
                  sourceName: `Inspired by ${seedTrack.title}`
                })
              }
            >
              <Play size={14} fill="currentColor" />
              <span>Play Mix</span>
            </button>
          </div>

          <div className="listen-again-carousel">
            {inspiredTracks.map((track, idx) => {
              const isCurrent = currentTrack?.id === track.id;
              const isCurrentPlaying = isCurrent && isPlaying;

              return (
                <div
                  key={`${track.id || idx}-rec-${idx}`}
                  className={`listen-again-card ${isCurrent ? 'active-history-card' : ''}`}
                  onClick={() => {
                    if (isCurrent) {
                      togglePlay();
                    } else {
                      playTrack(track);
                    }
                  }}
                >
                  <div className="listen-card-thumb-wrap">
                    <img
                      src={track.artwork || FALLBACK_ART}
                      onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                      alt={track.title}
                      className="listen-card-thumb"
                    />
                    <div className="listen-card-overlay">
                      <button className="listen-play-btn glow-yellow">
                        {isCurrentPlaying ? (
                          <Pause size={20} fill="currentColor" />
                        ) : (
                          <Play size={20} fill="currentColor" className="play-icon-offset" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div className="listen-card-info">
                    <span className="listen-card-title">{track.title}</span>
                    <span className="listen-card-artist">{track.artist}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Artists Tailored From User's Taste */}
      {listenerArtists.length > 0 && (
        <div className="home-section">
          <div className="section-title-wrap">
            <div className="section-left-title">
              <Flame size={22} className="section-title-icon" />
              <div>
                <h2 className="home-section-title">Artists From Your Listening</h2>
                <span className="section-subtitle">Tap any artist to explore more of their songs</span>
              </div>
            </div>
          </div>

          <div className="artists-row">
            {listenerArtists.map((artist, idx) => (
              <div
                key={`${artist.name}-${idx}`}
                className="artist-circle-card"
                onClick={() => handleSearch(artist.name)}
              >
                <div className="artist-avatar-container">
                  <img
                    src={artist.avatar || FALLBACK_ART}
                    onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                    alt={artist.name}
                    className="artist-circle-avatar"
                  />
                  <div className="artist-play-overlay">
                    <Play size={22} fill="currentColor" />
                  </div>
                </div>
                <span className="artist-circle-name">{artist.name}</span>
                <span className="artist-circle-stat">{artist.sub}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* General Discovery Charts (Shown prominently for new listeners or below personalized sections) */}
      <div className="home-section">
        <div className="section-title-wrap">
          <div className="section-left-title">
            <TrendingUp size={22} className="section-title-icon" />
            <div>
              <h2 className="home-section-title">
                {seedTrack ? 'Explore Charts' : 'Trending on AUREX'}
              </h2>
              <span className="section-subtitle">Tap any song to start listening</span>
            </div>
          </div>
          <button
            className="play-all-pill-btn"
            onClick={() => playTrack(TOP_CHARTS_INDIA[0], TOP_CHARTS_INDIA, { keepQueue: true, sourceName: 'Explore Charts' })}
          >
            <Play size={14} fill="currentColor" />
            <span>Play All</span>
          </button>
        </div>

        <div className="charts-table">
          {TOP_CHARTS_INDIA.map((track, idx) => {
            const isCurrent = currentTrack?.id === track.id;
            const isCurrentPlaying = isCurrent && isPlaying;
            const isLiked = likedTrackIds.has(track.id);

            return (
              <div
                key={track.id || idx}
                className={`chart-row ${isCurrent ? 'active-chart-row' : ''}`}
                onClick={() => {
                  if (isCurrent) {
                    togglePlay();
                  } else {
                    playTrack(track);
                  }
                }}
              >
                <div className="chart-rank-col">
                  {isCurrentPlaying ? (
                    <div className="chart-eq">
                      <span className="mini-eq-bar" />
                      <span className="mini-eq-bar" />
                      <span className="mini-eq-bar" />
                    </div>
                  ) : (
                    <span className={`rank-number ${idx < 3 ? 'top-three-rank' : ''}`}>
                      #{track.rank}
                    </span>
                  )}
                  <button
                    className="chart-play-icon"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isCurrent) {
                        togglePlay();
                      } else {
                        playTrack(track);
                      }
                    }}
                  >
                    {isCurrentPlaying ? (
                      <Pause size={16} fill="currentColor" />
                    ) : (
                      <Play size={16} fill="currentColor" />
                    )}
                  </button>
                </div>

                <div className="chart-info-col">
                  <img
                    src={track.artwork || FALLBACK_ART}
                    onError={(e) => { e.currentTarget.src = FALLBACK_ART; }}
                    alt={track.title}
                    className="chart-thumb"
                  />
                  <div className="chart-meta">
                    <span className="chart-title">{track.title}</span>
                    <span className="chart-artist">{track.artist}</span>
                  </div>
                </div>

                <div className="chart-trend-col">
                  <span className="trend-pill">{track.trend}</span>
                </div>

                <div className="chart-plays-col">
                  <span className="plays-count">{track.plays || '100M+'} plays</span>
                </div>

                <div className="chart-action-col">
                  <button
                    className={`chart-like-btn ${isLiked ? 'liked' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleLike(track);
                    }}
                    title={isLiked ? 'Unlike' : 'Like'}
                  >
                    <Heart
                      size={18}
                      fill={isLiked ? '#ff4757' : 'none'}
                      color={isLiked ? '#ff4757' : 'currentColor'}
                    />
                  </button>
                  <span className="chart-duration">{track.duration}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
