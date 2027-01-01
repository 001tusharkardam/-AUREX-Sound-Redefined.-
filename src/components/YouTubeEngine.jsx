import React, { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';

let ytApiLoadPromise = null;
const HOSTED_EMBED_URL = 'https://aurex-sound.vercel.app/yt-embed.html';

function shouldUseHostedEmbedBridge() {
  if (typeof window === 'undefined') return false;
  if (Capacitor.isNativePlatform()) return true;
  const host = String(window.location?.hostname || '').toLowerCase();
  const proto = String(window.location?.protocol || '').toLowerCase();
  return host === 'localhost' || proto === 'capacitor:' || proto === 'file:';
}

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
 * Full-Length YouTube Music Playback Engine (Official YouTube IFrame Player API)
 * - Web hosted domains: renders in-page YT.Player directly
 * - Native Android / localhost Capacitor WebView: delegates to HTTPS Vercel-hosted yt-embed.html
 *   so YouTube receives a valid HTTPS origin & third-party cookies instead of localhost Error 152/153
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
  const frameRef = useRef(null);
  const isReadyRef = useRef(false);
  const isActiveRef = useRef(false);
  const wantPlayingRef = useRef(false);
  const pendingCmdRef = useRef(null);
  const tickerRef = useRef(null);
  const lastRemoteTimeRef = useRef(0);

  const callbacksRef = useRef({ onStateChange, onProgress, onEnded, onError });
  useEffect(() => {
    callbacksRef.current = { onStateChange, onProgress, onEnded, onError };
  }, [onStateChange, onProgress, onEnded, onError]);

  useEffect(() => {
    let mounted = true;
    const useRemoteBridge = shouldUseHostedEmbedBridge();

    let readyWatchdogTimer = null;

    const clearReadyWatchdog = () => {
      if (readyWatchdogTimer) {
        clearTimeout(readyWatchdogTimer);
        readyWatchdogTimer = null;
      }
    };

    const armReadyWatchdog = () => {
      clearReadyWatchdog();
      readyWatchdogTimer = setTimeout(() => {
        if (!mounted || isReadyRef.current || !isActiveRef.current) return;
        callbacksRef.current.onError?.(150);
      }, 12000);
    };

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

    const postRemoteCmd = (cmd, payload = {}) => {
      const iframe = frameRef.current;
      if (!iframe || !iframe.contentWindow) return;
      try {
        iframe.contentWindow.postMessage({ target: 'aurex-yt-embed', cmd, payload }, '*');
      } catch {
        // ignore postMessage failure
      }
    };

    const applyPendingCommand = (player) => {
      const cmd = pendingCmdRef.current;
      if (!cmd) return;
      pendingCmdRef.current = null;

      if (useRemoteBridge) {
        isActiveRef.current = true;
        wantPlayingRef.current = Boolean(cmd.autoPlay);
        postRemoteCmd('load', cmd);
        return;
      }

      if (!player) return;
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

    const onWindowMessage = (ev) => {
      if (!mounted || !useRemoteBridge) return;
      const msg = ev.data;
      if (!msg || msg.source !== 'aurex-yt-embed') return;

      if (msg.type === 'ready') {
        clearReadyWatchdog();
        isReadyRef.current = true;
        applyPendingCommand(null);
      } else if (msg.type === 'stateChange') {
        if (!isActiveRef.current) return;
        const p = msg.payload || {};
        if (typeof p.currentTime === 'number' && Number.isFinite(p.currentTime)) {
          lastRemoteTimeRef.current = p.currentTime;
        }
        wantPlayingRef.current = Boolean(p.isPlaying);
        callbacksRef.current.onStateChange?.(p);
      } else if (msg.type === 'progress') {
        if (!isActiveRef.current) return;
        const p = msg.payload || {};
        if (typeof p.currentTime === 'number' && Number.isFinite(p.currentTime)) {
          lastRemoteTimeRef.current = p.currentTime;
        }
        callbacksRef.current.onProgress?.(p);
      } else if (msg.type === 'ended') {
        if (!isActiveRef.current) return;
        wantPlayingRef.current = false;
        callbacksRef.current.onEnded?.();
      } else if (msg.type === 'error') {
        if (!isActiveRef.current) return;
        callbacksRef.current.onError?.(msg.payload?.code);
      }
    };

    if (useRemoteBridge) {
      window.addEventListener('message', onWindowMessage);
      if (hostRef.current) {
        const iframe = document.createElement('iframe');
        iframe.src = HOSTED_EMBED_URL;
        iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
        iframe.style.width = '240px';
        iframe.style.height = '135px';
        iframe.style.border = '0';
        iframe.referrerPolicy = 'strict-origin-when-cross-origin';
        iframe.onerror = () => {
          if (!mounted || !isActiveRef.current) return;
          clearReadyWatchdog();
          callbacksRef.current.onError?.(150);
        };
        hostRef.current.innerHTML = '';
        hostRef.current.appendChild(iframe);
        frameRef.current = iframe;
      }
    } else {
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
    }

    const bridge = {
      loadVideo: (videoId, startSec = 0, autoPlay = true, volume = 0.85, muted = false, playbackRate = 1.0) => {
        if (!videoId) return;
        isActiveRef.current = true;
        wantPlayingRef.current = Boolean(autoPlay);
        lastRemoteTimeRef.current = Math.max(0, startSec || 0);
        if (useRemoteBridge) {
          const cmd = { type: 'load', videoId, startSec, autoPlay, volume, muted, playbackRate };
          if (!isReadyRef.current || !frameRef.current?.contentWindow) {
            pendingCmdRef.current = cmd;
            armReadyWatchdog();
            return;
          }
          clearReadyWatchdog();
          postRemoteCmd('load', cmd);
          return;
        }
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
        if (useRemoteBridge) {
          postRemoteCmd('play');
          return;
        }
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
        if (useRemoteBridge) {
          postRemoteCmd('pause');
          return;
        }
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
        clearReadyWatchdog();
        stopTicker();
        if (useRemoteBridge) {
          postRemoteCmd('stop');
          return;
        }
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
        lastRemoteTimeRef.current = Math.max(0, Number(seconds) || 0);
        if (useRemoteBridge) {
          postRemoteCmd('seekTo', { seconds });
          return;
        }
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
        if (useRemoteBridge) {
          postRemoteCmd('setVolume', { volume: vol, muted });
          return;
        }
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
        if (useRemoteBridge) {
          postRemoteCmd('setPlaybackRate', { rate });
          return;
        }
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
        if (useRemoteBridge) {
          return lastRemoteTimeRef.current || 0;
        }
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
      clearReadyWatchdog();
      stopTicker();
      if (useRemoteBridge) {
        window.removeEventListener('message', onWindowMessage);
        frameRef.current = null;
      }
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
        bottom: 0,
        right: 0,
        width: 240,
        height: 135,
        opacity: 0.004,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: -1
      }}
    />
  );
}
