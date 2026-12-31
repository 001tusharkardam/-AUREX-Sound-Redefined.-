import React, { useEffect, useRef } from 'react';

let ytApiLoadPromise = null;

function loadYouTubeIframeApi() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }
  if (ytApiLoadPromise) return ytApiLoadPromise;

  ytApiLoadPromise = new Promise((resolve) => {
    const existingScript = document.querySelector('script[src*="youtube.com/iframe_api"]');
    const prevReady = window.onYouTubeIframeAPIReady;

    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevReady === 'function') {
        try {
          prevReady();
        } catch {
          // ignore
        }
      }
      resolve(window.YT || null);
    };

    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => resolve(null);
      document.head.appendChild(tag);
    }

    // Fallback poll in case onYouTubeIframeAPIReady already fired before hook attached
    const poll = setInterval(() => {
      if (window.YT && typeof window.YT.Player === 'function') {
        clearInterval(poll);
        resolve(window.YT);
      }
    }, 150);
    setTimeout(() => {
      clearInterval(poll);
      resolve(window.YT && typeof window.YT.Player === 'function' ? window.YT : null);
    }, 10000);
  });

  return ytApiLoadPromise;
}

/**
 * Full-Length YouTube Music Web Playback Engine (Official YouTube IFrame Player API)
 * Used on Web/PWA whenever direct audio streaming is unavailable, ensuring 100% full-length songs.
 */
export default function YouTubeEngine({
  bridgeRef,
  onStateChange,
  onProgress,
  onEnded,
  onError
}) {
  const hostRef = useRef(null);
  const playerRef = useRef(null);
  const isReadyRef = useRef(false);
  const isActiveRef = useRef(false);
  const wantPlayingRef = useRef(false);
  const pendingCmdRef = useRef(null);
  const tickerRef = useRef(null);

  const callbacksRef = useRef({ onStateChange, onProgress, onEnded, onError });
  useEffect(() => {
    callbacksRef.current = { onStateChange, onProgress, onEnded, onError };
  }, [onStateChange, onProgress, onEnded, onError]);

  const stopTicker = () => {
    if (tickerRef.current) {
      clearInterval(tickerRef.current);
      tickerRef.current = null;
    }
  };

  const startTicker = () => {
    stopTicker();
    tickerRef.current = setInterval(() => {
      const p = playerRef.current;
      if (!p || !isReadyRef.current || !isActiveRef.current) return;
      try {
        const cur = typeof p.getCurrentTime === 'function' ? p.getCurrentTime() : 0;
        const dur = typeof p.getDuration === 'function' ? p.getDuration() : 0;
        if (Number.isFinite(cur) || Number.isFinite(dur)) {
          callbacksRef.current.onProgress?.({
            currentTime: Number.isFinite(cur) ? cur : 0,
            duration: Number.isFinite(dur) && dur > 0 ? dur : 0
          });
        }
      } catch {
        // ignore transient iframe read error
      }
    }, 250);
  };

  const applyPendingCommand = (player) => {
    const cmd = pendingCmdRef.current;
    if (!cmd || !player) return;
    pendingCmdRef.current = null;

    if (cmd.type === 'load') {
      isActiveRef.current = true;
      wantPlayingRef.current = Boolean(cmd.autoPlay);
      try {
        if (typeof player.setVolume === 'function' && typeof cmd.volume === 'number') {
          if (cmd.muted) player.mute();
          else {
            player.unMute();
            player.setVolume(Math.round(Math.max(0, Math.min(1, cmd.volume)) * 100));
          }
        }
        if (typeof player.setPlaybackRate === 'function' && cmd.playbackRate) {
          player.setPlaybackRate(cmd.playbackRate);
        }
        if (cmd.autoPlay) {
          player.loadVideoById({ videoId: cmd.videoId, startSeconds: cmd.startSec || 0 });
        } else {
          player.cueVideoById({ videoId: cmd.videoId, startSeconds: cmd.startSec || 0 });
        }
      } catch {
        // ignore
      }
    }
  };

  useEffect(() => {
    let mounted = true;

    loadYouTubeIframeApi().then((YT) => {
      if (!mounted || !YT || !hostRef.current) return;

      const mountEl = document.createElement('div');
      hostRef.current.innerHTML = '';
      hostRef.current.appendChild(mountEl);

      playerRef.current = new YT.Player(mountEl, {
        width: '240',
        height: '135',
        playerVars: {
          autoplay: 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          iv_load_policy: 3,
          modestbranding: 1,
          playsinline: 1,
          rel: 0,
          enablejsapi: 1,
          origin: typeof window !== 'undefined' ? window.location.origin : ''
        },
        events: {
          onReady: (event) => {
            if (!mounted) return;
            isReadyRef.current = true;
            applyPendingCommand(event.target);
          },
          onStateChange: (event) => {
            if (!mounted || !isActiveRef.current) return;
            const state = event.data;
            const p = event.target;
            const dur = typeof p.getDuration === 'function' ? p.getDuration() : 0;
            const cur = typeof p.getCurrentTime === 'function' ? p.getCurrentTime() : 0;

            if (state === YT.PlayerState.PLAYING) {
              wantPlayingRef.current = true;
              startTicker();
              callbacksRef.current.onStateChange?.({
                isPlaying: true,
                isBuffering: false,
                currentTime: Number.isFinite(cur) ? cur : 0,
                duration: Number.isFinite(dur) && dur > 0 ? dur : 0
              });
            } else if (state === YT.PlayerState.BUFFERING) {
              callbacksRef.current.onStateChange?.({
                isPlaying: true,
                isBuffering: true,
                currentTime: Number.isFinite(cur) ? cur : 0,
                duration: Number.isFinite(dur) && dur > 0 ? dur : 0
              });
            } else if (state === YT.PlayerState.PAUSED) {
              wantPlayingRef.current = false;
              stopTicker();
              callbacksRef.current.onStateChange?.({
                isPlaying: false,
                isBuffering: false,
                currentTime: Number.isFinite(cur) ? cur : 0,
                duration: Number.isFinite(dur) && dur > 0 ? dur : 0
              });
            } else if (state === YT.PlayerState.ENDED) {
              wantPlayingRef.current = false;
              stopTicker();
              callbacksRef.current.onEnded?.();
            } else if (state === YT.PlayerState.CUED) {
              if (wantPlayingRef.current) {
                try {
                  p.playVideo();
                } catch {
                  // ignore
                }
              } else {
                callbacksRef.current.onStateChange?.({
                  isPlaying: false,
                  isBuffering: false,
                  currentTime: Number.isFinite(cur) ? cur : 0,
                  duration: Number.isFinite(dur) && dur > 0 ? dur : 0
                });
              }
            }
          },
          onError: (event) => {
            if (!mounted || !isActiveRef.current) return;
            stopTicker();
            callbacksRef.current.onError?.(event?.data);
          }
        }
      });
    });

    const bridge = {
      loadVideo: (videoId, startSec = 0, autoPlay = true, volume = 0.85, muted = false, playbackRate = 1.0) => {
        if (!videoId) return;
        isActiveRef.current = true;
        wantPlayingRef.current = Boolean(autoPlay);
        const p = playerRef.current;
        if (!p || !isReadyRef.current) {
          pendingCmdRef.current = { type: 'load', videoId, startSec, autoPlay, volume, muted, playbackRate };
          return;
        }
        try {
          if (muted) p.mute();
          else {
            p.unMute();
            p.setVolume(Math.round(Math.max(0, Math.min(1, volume)) * 100));
          }
          if (playbackRate) p.setPlaybackRate(playbackRate);
          if (autoPlay) {
            p.loadVideoById({ videoId, startSeconds: Math.max(0, startSec || 0) });
          } else {
            p.cueVideoById({ videoId, startSeconds: Math.max(0, startSec || 0) });
          }
        } catch {
          // ignore
        }
      },
      play: () => {
        isActiveRef.current = true;
        wantPlayingRef.current = true;
        const p = playerRef.current;
        if (p && isReadyRef.current && typeof p.playVideo === 'function') {
          try {
            p.playVideo();
          } catch {
            // ignore
          }
        }
      },
      pause: () => {
        wantPlayingRef.current = false;
        stopTicker();
        const p = playerRef.current;
        if (p && isReadyRef.current && typeof p.pauseVideo === 'function') {
          try {
            p.pauseVideo();
          } catch {
            // ignore
          }
        }
      },
      stop: () => {
        isActiveRef.current = false;
        wantPlayingRef.current = false;
        pendingCmdRef.current = null;
        stopTicker();
        const p = playerRef.current;
        if (p && isReadyRef.current && typeof p.stopVideo === 'function') {
          try {
            p.stopVideo();
          } catch {
            // ignore
          }
        }
      },
      seekTo: (seconds) => {
        const p = playerRef.current;
        if (p && isReadyRef.current && typeof p.seekTo === 'function') {
          try {
            p.seekTo(Math.max(0, Number(seconds) || 0), true);
          } catch {
            // ignore
          }
        }
      },
      setVolume: (vol, muted = false) => {
        const p = playerRef.current;
        if (!p || !isReadyRef.current) return;
        try {
          if (muted || vol <= 0) {
            p.mute();
          } else {
            p.unMute();
            p.setVolume(Math.round(Math.max(0, Math.min(1, vol)) * 100));
          }
        } catch {
          // ignore
        }
      },
      setPlaybackRate: (rate) => {
        const p = playerRef.current;
        if (p && isReadyRef.current && typeof p.setPlaybackRate === 'function') {
          try {
            p.setPlaybackRate(rate || 1);
          } catch {
            // ignore
          }
        }
      },
      getCurrentTime: () => {
        const p = playerRef.current;
        if (p && isReadyRef.current && typeof p.getCurrentTime === 'function') {
          try {
            const t = p.getCurrentTime();
            return Number.isFinite(t) ? t : 0;
          } catch {
            return 0;
          }
        }
        return 0;
      }
    };

    if (bridgeRef) {
      bridgeRef.current = bridge;
    }

    return () => {
      mounted = false;
      stopTicker();
      if (bridgeRef) bridgeRef.current = null;
      if (playerRef.current && typeof playerRef.current.destroy === 'function') {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore
        }
      }
      playerRef.current = null;
      isReadyRef.current = false;
    };
  }, [bridgeRef]);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        bottom: -400,
        left: -400,
        width: 240,
        height: 135,
        opacity: 0.01,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: -1
      }}
    />
  );
}
