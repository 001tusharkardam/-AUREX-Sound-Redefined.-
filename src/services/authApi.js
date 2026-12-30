import { Capacitor, CapacitorHttp } from '@capacitor/core';

const NATIVE_API_ORIGIN = 'https://flipkart-music.vercel.app';

function resolveApiUrl(path) {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
    return `${NATIVE_API_ORIGIN}${cleanPath}`;
  }
  return cleanPath;
}

async function apiRequest(path, { method = 'GET', body = null, token = '' } = {}) {
  const url = resolveApiUrl(path);
  const headers = {};
  if (body !== null && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();
  if (isNative) {
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: body ?? undefined,
      connectTimeout: 12000,
      readTimeout: 12000
    });
    const parsed = typeof res.data === 'string'
      ? (() => {
          try {
            return JSON.parse(res.data);
          } catch {
            return { error: res.data };
          }
        })()
      : (res.data || {});

    if (res.status < 200 || res.status >= 300) {
      const err = new Error(parsed?.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = parsed?.code;
      err.retryAfterSec = parsed?.retryAfterSec;
      throw err;
    }
    return parsed;
  }

  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data?.error || `Request failed (${response.status})`);
    err.status = response.status;
    err.code = data?.code;
    err.retryAfterSec = data?.retryAfterSec;
    throw err;
  }
  return data;
}

export function requestOtpApi({ email, purpose, name, password }) {
  return apiRequest('/api/auth/request-otp', {
    method: 'POST',
    body: { email, purpose, name, password }
  });
}

export function verifyOtpApi({ email, purpose, otp, newPassword }) {
  return apiRequest('/api/auth/verify-otp', {
    method: 'POST',
    body: { email, purpose, otp, newPassword }
  });
}

export function loginWithPasswordApi({ email, password }) {
  return apiRequest('/api/auth/login', {
    method: 'POST',
    body: { email, password }
  });
}

export function fetchCurrentUserApi(token, sinceVersion = null) {
  const hasSince = sinceVersion !== null && sinceVersion !== undefined && Number.isFinite(Number(sinceVersion));
  const query = hasSince ? `?sinceVersion=${encodeURIComponent(String(Number(sinceVersion)))}` : '';
  return apiRequest(`/api/auth/me${query}`, {
    method: 'GET',
    token
  });
}

export function syncCloudLibraryApi(token, payload) {
  return apiRequest('/api/auth/sync', {
    method: 'POST',
    token,
    body: payload
  });
}
