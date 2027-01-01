import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  fetchCurrentUserApi,
  loginWithPasswordApi,
  requestOtpApi,
  syncCloudLibraryApi,
  verifyOtpApi
} from '../services/authApi';

const AuthContext = createContext();

const AUTH_STORAGE = {
  TOKEN: 'aurex_auth_token',
  USER: 'aurex_auth_user',
  OWNER_ID: 'fm_v2_owner_id',
  USER_CACHE_KEYS: [
    'fm_v2_history',
    'fm_v2_liked',
    'fm_v2_playlists',
    'fm_v2_last_session'
  ]
};

const CLOUD_PULL_THROTTLE_MS = 3500;
const CLOUD_POLL_INTERVAL_MS = 10000;

function clearUserPlaybackCache() {
  try {
    localStorage.removeItem(AUTH_STORAGE.OWNER_ID);
    for (const key of AUTH_STORAGE.USER_CACHE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

function isolateOwnerPlaybackCache(nextUserId) {
  if (!nextUserId) return;
  try {
    const existingOwner = localStorage.getItem(AUTH_STORAGE.OWNER_ID);
    if (existingOwner && existingOwner !== nextUserId) {
      for (const key of AUTH_STORAGE.USER_CACHE_KEYS) {
        localStorage.removeItem(key);
      }
    }
    localStorage.setItem(AUTH_STORAGE.OWNER_ID, nextUserId);
  } catch {
    // ignore storage errors
  }
}

function readStoredUser() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE.USER);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => {
    try {
      return localStorage.getItem(AUTH_STORAGE.TOKEN) || '';
    } catch {
      return '';
    }
  });
  const [user, setUser] = useState(() => readStoredUser());
  const [cloudPullCount, setCloudPullCount] = useState(0);
  const [isAuthChecking, setIsAuthChecking] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState('signin');

  const tokenRef = useRef(token);
  const syncVersionRef = useRef(Number(user?.syncVersion) || 0);
  const inFlightPushCountRef = useRef(0);
  const mutationSeqRef = useRef(0);
  const isPullingRef = useRef(false);
  const lastPullAtRef = useRef(0);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  const persistSession = useCallback((nextToken, nextUser) => {
    if (nextToken && nextUser) {
      isolateOwnerPlaybackCache(nextUser.id);
      syncVersionRef.current = Number(nextUser.syncVersion) || 0;
      setIsAuthModalOpen(false);
    } else {
      syncVersionRef.current = 0;
      clearUserPlaybackCache();
    }

    setToken(nextToken || '');
    setUser(nextUser || null);
    setCloudPullCount(c => c + 1);
    tokenRef.current = nextToken || '';
    try {
      if (nextToken && nextUser) {
        localStorage.setItem(AUTH_STORAGE.TOKEN, nextToken);
        localStorage.setItem(AUTH_STORAGE.USER, JSON.stringify(nextUser));
      } else {
        localStorage.removeItem(AUTH_STORAGE.TOKEN);
        localStorage.removeItem(AUTH_STORAGE.USER);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const refreshCloudProfile = useCallback(async ({ force = false } = {}) => {
    const activeToken = tokenRef.current;
    if (!activeToken) return null;
    if (inFlightPushCountRef.current > 0 || isPullingRef.current) return null;

    const now = Date.now();
    if (!force && now - lastPullAtRef.current < CLOUD_PULL_THROTTLE_MS) {
      return null;
    }
    lastPullAtRef.current = now;
    isPullingRef.current = true;
    const seqAtStart = mutationSeqRef.current;

    try {
      const sinceParam = force ? null : syncVersionRef.current;
      const res = await fetchCurrentUserApi(activeToken, sinceParam);
      if (res?.unchanged) {
        if (Number.isFinite(Number(res.syncVersion))) {
          syncVersionRef.current = Number(res.syncVersion);
        }
        return null;
      }
      if (res?.user) {
        if (inFlightPushCountRef.current === 0 && mutationSeqRef.current === seqAtStart) {
          persistSession(activeToken, res.user);
        }
        return res.user;
      }
      return null;
    } catch (err) {
      if (err?.status === 401 && tokenRef.current === activeToken) {
        persistSession('', null);
      }
      return null;
    } finally {
      isPullingRef.current = false;
    }
  }, [persistSession]);

  // Revalidate saved session against MongoDB Atlas on app launch
  useEffect(() => {
    let active = true;
    const savedToken = tokenRef.current;
    if (!savedToken) {
      setIsAuthChecking(false);
      return;
    }

    fetchCurrentUserApi(savedToken)
      .then((res) => {
        if (!active) return;
        if (res?.user) {
          persistSession(savedToken, res.user);
        } else {
          persistSession('', null);
        }
      })
      .catch((err) => {
        if (!active) return;
        if (err?.status === 401) {
          persistSession('', null);
        }
      })
      .finally(() => {
        if (active) setIsAuthChecking(false);
      });

    return () => {
      active = false;
    };
  }, [persistSession]);

  // Keep same ID synchronized automatically across Phone APK & Web devices
  useEffect(() => {
    if (!token || !user?.id) return;

    const triggerPull = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refreshCloudProfile({ force: false });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshCloudProfile({ force: false });
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', triggerPull);
      window.addEventListener('online', triggerPull);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    const pollTimer = setInterval(triggerPull, CLOUD_POLL_INTERVAL_MS);

    return () => {
      clearInterval(pollTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', triggerPull);
        window.removeEventListener('online', triggerPull);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [token, user?.id, refreshCloudProfile]);

  const requestEmailOtp = useCallback(async ({ email, purpose, name, password }) => {
    return requestOtpApi({ email, purpose, name, password });
  }, []);

  const verifyEmailOtp = useCallback(async ({ email, purpose, otp, newPassword }) => {
    const res = await verifyOtpApi({ email, purpose, otp, newPassword });
    if (res?.token && res?.user) {
      persistSession(res.token, res.user);
    }
    return res;
  }, [persistSession]);

  const loginWithPassword = useCallback(async ({ email, password }) => {
    const res = await loginWithPasswordApi({ email, password });
    if (res?.token && res?.user) {
      persistSession(res.token, res.user);
    }
    return res;
  }, [persistSession]);

  const syncCloudLibrary = useCallback(async (payload) => {
    const activeToken = tokenRef.current;
    if (!activeToken || !payload || typeof payload !== 'object') return null;

    const mySeq = ++mutationSeqRef.current;
    inFlightPushCountRef.current += 1;
    try {
      const res = await syncCloudLibraryApi(activeToken, payload);
      if (Number.isFinite(Number(res?.syncVersion))) {
        syncVersionRef.current = Math.max(syncVersionRef.current, Number(res.syncVersion));
      }
      if (res?.user && mutationSeqRef.current === mySeq && tokenRef.current === activeToken) {
        setUser(res.user);
        try {
          localStorage.setItem(AUTH_STORAGE.USER, JSON.stringify(res.user));
        } catch {
          // ignore
        }
      } else {
        setUser((prev) => {
          if (!prev) return prev;
          const nextUser = {
            ...prev,
            ...payload,
            syncVersion: Math.max(Number(prev.syncVersion) || 0, syncVersionRef.current)
          };
          try {
            localStorage.setItem(AUTH_STORAGE.USER, JSON.stringify(nextUser));
          } catch {
            // ignore
          }
          return nextUser;
        });
      }
      return res;
    } catch {
      // ignore transient offline sync error; localStorage retains changes
      return null;
    } finally {
      inFlightPushCountRef.current = Math.max(0, inFlightPushCountRef.current - 1);
    }
  }, []);

  const openAuthModal = useCallback((initialMode = 'signin') => {
    setAuthModalMode(initialMode === 'signup' || initialMode === 'reset' ? initialMode : 'signin');
    setIsAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setIsAuthModalOpen(false);
  }, []);

  const logout = useCallback(() => {
    mutationSeqRef.current += 1;
    persistSession('', null);
  }, [persistSession]);

  const value = useMemo(() => ({
    user,
    token,
    cloudPullCount,
    isAuthenticated: Boolean(user && token),
    isAuthChecking,
    isAuthModalOpen,
    authModalMode,
    openAuthModal,
    closeAuthModal,
    requestEmailOtp,
    verifyEmailOtp,
    loginWithPassword,
    syncCloudLibrary,
    refreshCloudProfile,
    logout
  }), [
    user,
    token,
    cloudPullCount,
    isAuthChecking,
    isAuthModalOpen,
    authModalMode,
    openAuthModal,
    closeAuthModal,
    requestEmailOtp,
    verifyEmailOtp,
    loginWithPassword,
    syncCloudLibrary,
    refreshCloudProfile,
    logout
  ]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
