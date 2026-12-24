// Shared Studio Audio Quality tiers & 5-band Equalizer presets (Web Audio + Android Media3 AudioFx)

export const AUDIO_QUALITY_OPTIONS = [
  {
    id: '320kbps',
    label: '320kbps Ultra HD',
    shortLabel: '320kbps HD',
    detail: 'AAC-LC • 44.1 kHz Studio Master'
  },
  {
    id: '160kbps',
    label: '160kbps High',
    shortLabel: '160kbps',
    detail: 'AAC-LC • Balanced Mobile Stream'
  },
  {
    id: '96kbps',
    label: '96kbps Data Saver',
    shortLabel: '96kbps',
    detail: 'AAC-LC • Low Data (~1 MB/min)'
  }
];

export const EQ_BAND_FREQUENCIES = [
  { freq: 60, label: '60 Hz', type: 'lowshelf' },
  { freq: 230, label: '230 Hz', type: 'peaking' },
  { freq: 910, label: '910 Hz', type: 'peaking' },
  { freq: 3600, label: '3.6 kHz', type: 'peaking' },
  { freq: 14000, label: '14 kHz', type: 'highshelf' }
];

export const EQ_PRESETS = {
  flat: {
    label: 'Flat (Original)',
    bands: [0, 0, 0, 0, 0],
    bassBoost: 0
  },
  studio: {
    label: 'Studio Punch',
    bands: [3, 1, 0, 2, 3],
    bassBoost: 25
  },
  bass: {
    label: 'Deep Bass',
    bands: [7, 4, 0, 1, 2],
    bassBoost: 70
  },
  vocal: {
    label: 'Vocal Clear',
    bands: [-2, 0, 4, 4, 1],
    bassBoost: 0
  },
  night: {
    label: 'Late Night',
    bands: [2, 1, 2, 1, -1],
    bassBoost: 15
  }
};

export const DEFAULT_AUDIO_FX = {
  eqEnabled: false,
  preset: 'flat',
  bands: [0, 0, 0, 0, 0],
  bassBoost: 0,
  loudnessNorm: false
};

export function clampEqGain(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-12, Math.min(12, Math.round(n)));
}

export function normalizeAudioFxConfig(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AUDIO_FX };
  const bands = Array.isArray(raw.bands) && raw.bands.length === 5
    ? raw.bands.map(clampEqGain)
    : [...DEFAULT_AUDIO_FX.bands];
  const bass = Math.max(0, Math.min(100, Math.round(Number(raw.bassBoost) || 0)));
  return {
    eqEnabled: Boolean(raw.eqEnabled),
    preset: typeof raw.preset === 'string' ? raw.preset : 'custom',
    bands,
    bassBoost: bass,
    loudnessNorm: Boolean(raw.loudnessNorm)
  };
}

export function isDspModified(fx) {
  if (!fx) return false;
  if (fx.loudnessNorm) return true;
  if (!fx.eqEnabled) return false;
  return fx.bassBoost > 0 || fx.bands.some(v => v !== 0);
}
