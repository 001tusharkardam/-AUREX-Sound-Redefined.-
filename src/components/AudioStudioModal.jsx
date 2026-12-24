import React, { useEffect } from 'react';
import { X, SlidersHorizontal, Sparkles, CheckCircle2, Volume2, RotateCcw } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { getTrackQualityDisplay } from '../services/musicApi';
import {
  AUDIO_QUALITY_OPTIONS,
  EQ_BAND_FREQUENCIES,
  EQ_PRESETS,
  DEFAULT_AUDIO_FX
} from '../services/audioEffects';

export default function AudioStudioModal() {
  const {
    currentTrack,
    audioQuality,
    setAudioQuality,
    audioFx,
    updateAudioFx,
    isAudioStudioOpen,
    setIsAudioStudioOpen,
    showToast
  } = usePlayer();

  useEffect(() => {
    if (!isAudioStudioOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setIsAudioStudioOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAudioStudioOpen, setIsAudioStudioOpen]);

  if (!isAudioStudioOpen) return null;

  const trackQuality = currentTrack
    ? getTrackQualityDisplay(currentTrack, audioQuality)
    : { bannerLabel: '320kbps AAC Ultra HD • Original Audio' };

  const applyPreset = (presetKey) => {
    const preset = EQ_PRESETS[presetKey];
    if (!preset) return;
    updateAudioFx(prev => ({
      ...prev,
      eqEnabled: presetKey === 'flat' ? false : true,
      preset: presetKey,
      bands: [...preset.bands],
      bassBoost: preset.bassBoost
    }));
    showToast(`Sound profile: ${preset.label}`);
  };

  const handleBandChange = (bandIdx, value) => {
    const numVal = Number(value);
    updateAudioFx(prev => {
      const nextBands = [...prev.bands];
      nextBands[bandIdx] = numVal;
      return {
        ...prev,
        eqEnabled: true,
        preset: 'custom',
        bands: nextBands
      };
    });
  };

  const handleBassChange = (value) => {
    const bassVal = Math.max(0, Math.min(100, Number(value) || 0));
    updateAudioFx(prev => ({
      ...prev,
      eqEnabled: bassVal > 0 ? true : prev.eqEnabled,
      preset: 'custom',
      bassBoost: bassVal
    }));
  };

  return (
    <div
      className="audio-studio-backdrop"
      onClick={() => setIsAudioStudioOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="AUREX Studio Audio & Equalizer"
    >
      <div
        className="audio-studio-card glass-panel"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="audio-studio-header">
          <div className="audio-studio-title-wrap">
            <div className="audio-studio-icon-badge">
              <SlidersHorizontal size={18} />
            </div>
            <div>
              <h3>AUREX Studio Audio</h3>
              <p>Bitrate Engine, Equalizer &amp; Loudness Control</p>
            </div>
          </div>
          <button
            className="audio-studio-close"
            onClick={() => setIsAudioStudioOpen(false)}
            aria-label="Close Studio Audio"
          >
            <X size={20} />
          </button>
        </div>

        {/* Active Stream Banner */}
        <div className="audio-studio-stream-pill">
          <Sparkles size={14} />
          <span>{trackQuality.bannerLabel}</span>
        </div>

        <div className="audio-studio-body">
          {/* 1. Streaming Quality */}
          <div className="studio-section">
            <span className="studio-section-label">Streaming Audio Quality</span>
            <div className="quality-cards-grid">
              {AUDIO_QUALITY_OPTIONS.map((opt) => {
                const selected = audioQuality === opt.id;
                return (
                  <button
                    key={opt.id}
                    className={`quality-option-card ${selected ? 'selected' : ''}`}
                    onClick={() => setAudioQuality(opt.id)}
                  >
                    <div className="quality-card-top">
                      <strong>{opt.label}</strong>
                      {selected && <CheckCircle2 size={16} color="var(--flipkart-yellow)" />}
                    </div>
                    <span>{opt.detail}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Loudness Normalization */}
          <div className="studio-section studio-switch-row">
            <div className="studio-switch-text">
              <div className="studio-switch-title">
                <Volume2 size={16} color="var(--flipkart-yellow)" />
                <strong>Volume Normalization</strong>
              </div>
              <span>Balances quiet &amp; loud songs with soft-peak protection</span>
            </div>
            <button
              className={`autoplay-switch ${audioFx.loudnessNorm ? 'on' : 'off'}`}
              onClick={() => {
                const nextNorm = !audioFx.loudnessNorm;
                updateAudioFx(prev => ({ ...prev, loudnessNorm: nextNorm }));
                showToast(nextNorm ? 'Volume Normalization enabled' : 'Volume Normalization off');
              }}
              aria-label="Toggle Volume Normalization"
            >
              <span className="switch-thumb" />
            </button>
          </div>

          {/* 3. Studio 5-Band Equalizer & Bass Boost */}
          <div className="studio-section">
            <div className="studio-eq-top">
              <div>
                <span className="studio-section-label" style={{ marginBottom: 0 }}>
                  5-Band Equalizer
                </span>
                <small className="studio-eq-sub">
                  {audioFx.eqEnabled ? 'Active on hardware & stream output' : 'Bypassed (Original Studio Master)'}
                </small>
              </div>
              <div className="studio-eq-actions">
                <button
                  className="eq-reset-btn"
                  onClick={() => {
                    updateAudioFx({ ...DEFAULT_AUDIO_FX, loudnessNorm: audioFx.loudnessNorm });
                    showToast('Equalizer reset to Flat');
                  }}
                  title="Reset Equalizer"
                >
                  <RotateCcw size={13} />
                  <span>Reset</span>
                </button>
                <button
                  className={`autoplay-switch ${audioFx.eqEnabled ? 'on' : 'off'}`}
                  onClick={() => {
                    const nextEn = !audioFx.eqEnabled;
                    updateAudioFx(prev => ({ ...prev, eqEnabled: nextEn }));
                    showToast(nextEn ? 'Equalizer ON' : 'Equalizer OFF');
                  }}
                  aria-label="Toggle Equalizer"
                >
                  <span className="switch-thumb" />
                </button>
              </div>
            </div>

            {/* Presets */}
            <div className="eq-presets-row">
              {Object.entries(EQ_PRESETS).map(([key, item]) => (
                <button
                  key={key}
                  className={`eq-preset-chip ${audioFx.preset === key && (key === 'flat' ? !audioFx.eqEnabled : audioFx.eqEnabled) ? 'active' : ''}`}
                  onClick={() => applyPreset(key)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Bass Boost */}
            <div className="bass-boost-box">
              <div className="bass-boost-head">
                <span>Deep Bass Boost (75 Hz Shelf)</span>
                <strong>{audioFx.bassBoost}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={audioFx.bassBoost}
                onChange={(e) => handleBassChange(e.target.value)}
                className="bass-slider"
                style={{
                  background: `linear-gradient(to right, #ff9f00 0%, #ff9f00 ${audioFx.bassBoost}%, #2e2e36 ${audioFx.bassBoost}%, #2e2e36 100%)`
                }}
              />
            </div>

            {/* 5 Vertical EQ Bands */}
            <div className={`eq-bands-grid ${audioFx.eqEnabled ? '' : 'dimmed'}`}>
              {EQ_BAND_FREQUENCIES.map((band, idx) => {
                const dbVal = audioFx.bands[idx] ?? 0;
                const displayDb = dbVal > 0 ? `+${dbVal}` : `${dbVal}`;
                return (
                  <div key={band.freq} className="eq-band-col">
                    <span className="eq-band-db">{displayDb} dB</span>
                    <div className="eq-band-slider-wrap">
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={1}
                        value={dbVal}
                        onChange={(e) => handleBandChange(idx, e.target.value)}
                        className="eq-vertical-slider"
                        aria-label={`${band.label} gain`}
                      />
                    </div>
                    <span className="eq-band-freq">{band.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
