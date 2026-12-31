import React, { useState, useEffect, useRef } from 'react';
import {
  Search,
  Mic,
  MicOff,
  X,
  Clock,
  CheckCircle2,
  SlidersHorizontal,
  LogOut,
  ChevronDown,
  Database,
  RefreshCw,
  User
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePlayer } from '../context/PlayerContext';
import { fetchSearchSuggestions } from '../services/musicApi';
import { AurexAudio, isNativeAndroidAudio } from '../services/nativeAudio';

const RECENT_SEARCHES_KEY = 'aurex_recent_searches';

function loadRecentSearches() {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(s => typeof s === 'string' && s.trim()).slice(0, 6) : [];
  } catch {
    return [];
  }
}

export default function Navbar() {
  const { user, isAuthenticated, openAuthModal, logout, refreshCloudProfile } = useAuth();
  const {
    searchQuery,
    handleSearch,
    audioQuality,
    audioFx,
    likedTracks,
    userPlaylists,
    history,
    setIsAudioStudioOpen,
    pausePlayback,
    showToast
  } = usePlayer();
  const [localQuery, setLocalQuery] = useState(searchQuery);
  const [prevPropQuery, setPrevPropQuery] = useState(searchQuery);
  const [isFocused, setIsFocused] = useState(false);
  const [liveSuggestions, setLiveSuggestions] = useState([]);
  const [recentSearches, setRecentSearches] = useState(() => loadRecentSearches());
  const [isListening, setIsListening] = useState(false);
  const [speechTranscript, setSpeechTranscript] = useState('');
  const [voiceNotice, setVoiceNotice] = useState('');
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  const searchInputRef = useRef(null);
  const navRightRef = useRef(null);
  const recognitionRef = useRef(null);
  const searchDebounceRef = useRef(null);
  const suggestDebounceRef = useRef(null);
  const suggestAbortRef = useRef(null);
  const transcriptRef = useRef('');

  if (searchQuery !== prevPropQuery) {
    setPrevPropQuery(searchQuery);
    setLocalQuery(searchQuery);
  }

  const saveRecentSearch = (term) => {
    const clean = String(term || '').trim();
    if (clean.length < 2) return;
    setRecentSearches(prev => {
      const next = [clean, ...prev.filter(s => s.toLowerCase() !== clean.toLowerCase())].slice(0, 6);
      try {
        localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const removeRecentSearch = (e, term) => {
    e.preventDefault();
    e.stopPropagation();
    setRecentSearches(prev => {
      const next = prev.filter(s => s !== term);
      try {
        localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Close dropdown popovers on outside click
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (navRightRef.current && !navRightRef.current.contains(e.target)) {
        setShowProfileMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (suggestDebounceRef.current) clearTimeout(suggestDebounceRef.current);
      if (suggestAbortRef.current) {
        try {
          suggestAbortRef.current.abort();
        } catch {
          // ignore
        }
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const triggerSuggestions = (val) => {
    if (suggestDebounceRef.current) clearTimeout(suggestDebounceRef.current);
    if (suggestAbortRef.current) {
      try {
        suggestAbortRef.current.abort();
      } catch {
        // ignore
      }
    }
    const clean = String(val || '').trim();
    if (clean.length < 2) {
      setLiveSuggestions([]);
      return;
    }
    suggestDebounceRef.current = setTimeout(async () => {
      const controller = new AbortController();
      suggestAbortRef.current = controller;
      try {
        const list = await fetchSearchSuggestions(clean, { signal: controller.signal });
        if (!controller.signal.aborted && Array.isArray(list)) {
          setLiveSuggestions(list.slice(0, 7));
        }
      } catch {
        // ignore aborted suggestion fetch
      }
    }, 120);
  };

  const onChangeInput = (e) => {
    const val = e.target.value;
    setLocalQuery(val);
    triggerSuggestions(val);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (!val.trim()) {
      handleSearch('');
      return;
    }
    searchDebounceRef.current = setTimeout(() => {
      handleSearch(val);
    }, 240);
  };

  const handleSearchKeyDown = (e) => {
    if (e.key === 'Enter' && localQuery.trim()) {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (suggestDebounceRef.current) clearTimeout(suggestDebounceRef.current);
      saveRecentSearch(localQuery);
      handleSearch(localQuery);
      setIsFocused(false);
    }
  };

  const handleClear = () => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (suggestDebounceRef.current) clearTimeout(suggestDebounceRef.current);
    setLiveSuggestions([]);
    setLocalQuery('');
    handleSearch('');
    if (searchInputRef.current) {
      searchInputRef.current.focus();
    }
  };

  // Process spoken voice transcript intelligently
  const executeVoiceQuery = (rawTranscript) => {
    const text = (rawTranscript || '').trim();
    if (!text) return;

    const wantsDirectPlay = /^(play|bajao|chalao|suno)\b|\b(bajao|chalao|chala do|suna do)$/i.test(text);
    const cleanText = text
      .replace(/^(play|bajao|chalao|search for|listen to|suno|gana)\s+/i, '')
      .replace(/\s+(bajao|chalao|chala do|suna do|song|gana)$/i, '')
      .trim();

    const finalQuery = cleanText || text;
    saveRecentSearch(finalQuery);
    setLocalQuery(finalQuery);
    handleSearch(finalQuery, wantsDirectPlay);
    setIsListening(false);
  };

  // Real Web Speech API + Android Native Speech Recognizer fallback
  const startVoiceSearch = async () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition && isNativeAndroidAudio()) {
      try {
        setIsListening(true);
        setSpeechTranscript('');
        setVoiceNotice('');
        const res = await AurexAudio.startVoiceInput();
        setIsListening(false);
        if (res?.text && res.text.trim()) {
          executeVoiceQuery(res.text.trim());
        }
      } catch {
        setIsListening(false);
        setVoiceNotice('Voice recognition is unavailable on this device.');
        setTimeout(() => setVoiceNotice(''), 3500);
      }
      return;
    }

    if (!SpeechRecognition) {
      setVoiceNotice('Voice search is not supported in this browser. Please type your search.');
      setTimeout(() => setVoiceNotice(''), 4000);
      return;
    }

    try {
      if (recognitionRef.current) {
        recognitionRef.current.abort();
      }

      const recognition = new SpeechRecognition();
      recognitionRef.current = recognition;
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = 'hi-IN';

      recognition.onstart = () => {
        transcriptRef.current = '';
        setIsListening(true);
        setSpeechTranscript('');
        setVoiceNotice('');
      };

      recognition.onresult = (event) => {
        let interim = '';
        let finalText = '';

        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalText += piece + ' ';
          } else {
            interim += piece;
          }
        }

        const display = (finalText || interim).trim();
        transcriptRef.current = display;
        setSpeechTranscript(display);

        if (finalText.trim().length > 0) {
          executeVoiceQuery(finalText.trim());
          try {
            recognition.stop();
          } catch {
            // ignore
          }
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'not-allowed') {
          setVoiceNotice('Microphone permission denied. Please allow microphone access in browser settings.');
        } else if (event.error === 'no-speech') {
          setVoiceNotice('No speech detected. Please speak clearly and tap mic again.');
        } else if (event.error !== 'aborted') {
          setVoiceNotice(`Voice recognition error: ${event.error}`);
        }
        setIsListening(false);
        setTimeout(() => setVoiceNotice(''), 3500);
      };

      recognition.onend = () => {
        // If user stopped speaking while interim transcript existed, still execute search cleanly
        if (transcriptRef.current && isListening) {
          executeVoiceQuery(transcriptRef.current);
        } else {
          setIsListening(false);
        }
      };

      recognition.start();
    } catch {
      setVoiceNotice('Could not open microphone. Please check browser permissions.');
      setIsListening(false);
      setTimeout(() => setVoiceNotice(''), 3500);
    }
  };

  const stopVoiceSearch = () => {
    const pending = transcriptRef.current;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }
    setIsListening(false);
    if (pending && pending.trim().length > 1) {
      executeVoiceQuery(pending);
    }
  };

  const toggleVoiceSearch = () => {
    if (isListening) {
      stopVoiceSearch();
    } else {
      startVoiceSearch();
    }
  };

  const hasTypedQuery = localQuery.trim().length >= 2;
  const dropdownItems = hasTypedQuery
    ? liveSuggestions.map(text => ({ text, kind: 'suggest' }))
    : recentSearches.map(text => ({ text, kind: 'recent' }));

  const initials = (user?.name || 'A')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('') || 'A';
  const firstName = (user?.name || 'Account').split(/\s+/)[0];

  const handleLogout = () => {
    setShowProfileMenu(false);
    if (pausePlayback) pausePlayback();
    logout();
  };

  return (
    <nav className="navbar">
      {/* Left: Brand Logo */}
      <div className="nav-left">
        <div className="brand-logo" onClick={() => handleClear()}>
          <div className="logo-icon aurex-logo-icon">
            <img src="/aurex-logo.png" alt="AUREX" className="logo-brand-img" />
          </div>
          <div className="logo-wordmark">
            <span className="brand-aurex">A U R E X</span>
            <span className="brand-tagline">SOUND. REDEFINED.</span>
          </div>
        </div>
      </div>

      {/* Center: YT Music Style Search Bar */}
      <div className="nav-center">
        <div className={`search-container ${isFocused ? 'focused' : ''}`}>
          <Search size={18} className="search-icon" />
          <input
            ref={searchInputRef}
            type="text"
            className="search-input"
            placeholder="Search songs, artists, albums, playlists..."
            value={localQuery}
            onChange={onChangeInput}
            onKeyDown={handleSearchKeyDown}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setTimeout(() => setIsFocused(false), 200)}
          />
          {localQuery && (
            <button className="clear-btn" onClick={handleClear} title="Clear search">
              <X size={16} />
            </button>
          )}
          <button
            className={`voice-btn ${isListening ? 'listening' : ''}`}
            onClick={toggleVoiceSearch}
            title="Search with voice"
          >
            <Mic size={18} />
          </button>

          {/* Autocomplete & Recent Searches Dropdown */}
          {isFocused && dropdownItems.length > 0 && (
            <div className="suggestions-dropdown glass-panel">
              {!hasTypedQuery && (
                <div className="suggestions-section-label">Recent Searches</div>
              )}
              {dropdownItems.map((entry, idx) => (
                <div
                  key={`${entry.kind}-${entry.text}-${idx}`}
                  className="suggestion-item"
                  onMouseDown={() => {
                    saveRecentSearch(entry.text);
                    setLocalQuery(entry.text);
                    handleSearch(entry.text);
                    setIsFocused(false);
                  }}
                >
                  <div className="suggestion-item-main">
                    {entry.kind === 'recent'
                      ? <Clock size={14} className="sug-icon" />
                      : <Search size={14} className="sug-icon" />}
                    <span>{entry.text}</span>
                  </div>
                  {entry.kind === 'recent' && (
                    <button
                      type="button"
                      className="suggestion-remove-btn"
                      title="Remove recent search"
                      onMouseDown={(e) => removeRecentSearch(e, entry.text)}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right: Audio Settings & Optional Account Profile / Sign In */}
      <div className="nav-right" ref={navRightRef}>
        <button
          type="button"
          className={`icon-btn nav-eq-btn ${audioFx?.eqEnabled || audioFx?.loudnessNorm ? 'active-nav-btn' : ''}`}
          onClick={() => setIsAudioStudioOpen(true)}
          title={`Studio Audio (${audioQuality}) & Equalizer`}
          aria-label="Studio Audio & Equalizer"
        >
          <SlidersHorizontal size={19} />
        </button>

        {isAuthenticated ? (
          <div className="profile-container">
            <button
              type="button"
              className="user-profile-badge"
              onClick={() => setShowProfileMenu(!showProfileMenu)}
              title={user?.email || 'Account'}
            >
              <div className="user-avatar-initials">{initials}</div>
              <span className="user-name-abbr">{firstName}</span>
              <ChevronDown size={14} color="var(--text-secondary)" />
            </button>

            {showProfileMenu && (
              <div className="profile-dropdown glass-panel">
                <div className="dropdown-user-header">
                  <div className="user-avatar-initials lg">{initials}</div>
                  <div className="dropdown-meta">
                    <span className="dropdown-name">{user?.name || 'AUREX Member'}</span>
                    <span className="dropdown-email">{user?.email || ''}</span>
                    <div className="verified-badge-row">
                      <CheckCircle2 size={12} />
                      <span>Verified Account</span>
                    </div>
                  </div>
                </div>

                <div className="dropdown-divider" />

                <div className="dropdown-info-item">
                  <span className="plan-label">All Devices Sync</span>
                  <span className="plan-value accent-text" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Database size={11} />
                    <span>{likedTracks.length} Liked • {userPlaylists.length} Lists • {history.length} Played</span>
                  </span>
                </div>

                <div className="dropdown-menu-links">
                  <button
                    type="button"
                    className="dropdown-link-btn"
                    disabled={isSyncingNow}
                    onClick={async () => {
                      setIsSyncingNow(true);
                      await refreshCloudProfile({ force: true });
                      setIsSyncingNow(false);
                      setShowProfileMenu(false);
                      if (showToast) showToast('Account data synced across all devices');
                    }}
                  >
                    <RefreshCw size={15} />
                    <span>{isSyncingNow ? 'Syncing Devices...' : 'Sync Devices Now'}</span>
                  </button>
                  <button
                    type="button"
                    className="dropdown-link-btn"
                    onClick={() => {
                      setShowProfileMenu(false);
                      setIsAudioStudioOpen(true);
                    }}
                  >
                    <SlidersHorizontal size={15} />
                    <span>Studio Audio ({audioQuality}) &amp; EQ</span>
                  </button>
                </div>

                <div className="dropdown-divider" />

                <button
                  type="button"
                  className="dropdown-logout-btn"
                  onClick={handleLogout}
                >
                  <LogOut size={15} />
                  <span>Sign Out</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            className="ytm-signin-pill-btn"
            onClick={() => openAuthModal('signin')}
            title="Sign in or create account (Optional)"
          >
            <User size={15} />
            <span>Sign in</span>
          </button>
        )}
      </div>

      {/* Real Web Speech Voice Search Active Modal */}
      {isListening && (
        <div className="voice-modal-overlay" onClick={() => {
          transcriptRef.current = '';
          stopVoiceSearch();
        }}>
          <div className="voice-modal-card glass-panel" onClick={e => e.stopPropagation()}>
            <button
              className="voice-modal-close"
              onClick={() => {
                transcriptRef.current = '';
                stopVoiceSearch();
              }}
              title="Cancel"
            >
              <X size={20} />
            </button>

            <div className="voice-pulse-ring">
              <div className="voice-mic-active glow-accent">
                <Mic size={36} />
              </div>
            </div>

            <div className="voice-modal-text">
              <h3 className="voice-status-title">Listening to your voice...</h3>
              <p className="voice-live-transcript">
                {speechTranscript
                  ? `"${speechTranscript}"`
                  : "Speak any song or say 'Play Kesariya' / 'Tauba Tauba bajao'"}
              </p>
            </div>

            <div className="voice-eq-bars">
              <span className="v-bar" />
              <span className="v-bar" />
              <span className="v-bar" />
              <span className="v-bar" />
              <span className="v-bar" />
            </div>

            {speechTranscript && (
              <button
                type="button"
                className="voice-chip-btn active-voice-go"
                onClick={() => executeVoiceQuery(speechTranscript)}
              >
                Search "{speechTranscript}"
              </button>
            )}

            {recentSearches.length > 0 && (
              <div className="voice-quick-chips">
                <span className="voice-try-label">Recent:</span>
                {recentSearches.slice(0, 3).map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="voice-chip-btn"
                    onClick={() => executeVoiceQuery(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Voice Warning / Permission Notice Toast */}
      {voiceNotice && (
        <div className="voice-notice-toast glass-panel">
          <MicOff size={18} color="#ff4757" />
          <span>{voiceNotice}</span>
        </div>
      )}
    </nav>
  );
}
