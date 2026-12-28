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
  USER: 'aurex_auth_user'
};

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
  const [isAuthChecking, setIsAuthChecking] = useState(() => {
    try {
      return Boolean(localStorage.getItem(AUTH_STORAGE.TOKEN));
    } catch {
      return false;
    }
  });

  const tokenRef = useRef(token);
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  const persistSession = useCallback((nextToken, nextUser) => {
    setToken(nextToken || '');
    setUser(nextUser || null);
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
    if (!activeToken) return;
    try {
      await syncCloudLibraryApi(activeToken, payload);
      setUser((prev) => {
        if (!prev) return prev;
        const nextUser = { ...prev, ...payload };
        try {
          localStorage.setItem(AUTH_STORAGE.USER, JSON.stringify(nextUser));
        } catch {
          // ignore
        }
        return nextUser;
      });
    } catch {
      // ignore transient offline sync error; localStorage retains changes
    }
  }, []);

  const logout = useCallback(() => {
    persistSession('', null);
  }, [persistSession]);

  const value = useMemo(() => ({
    user,
    token,
    isAuthenticated: Boolean(user && token),
    isAuthChecking,
    requestEmailOtp,
    verifyEmailOtp,
    loginWithPassword,
    syncCloudLibrary,
    logout
  }), [
    user,
    token,
    isAuthChecking,
    requestEmailOtp,
    verifyEmailOtp,
    loginWithPassword,
    syncCloudLibrary,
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
