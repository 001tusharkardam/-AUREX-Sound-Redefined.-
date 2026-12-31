import React, { useState, useEffect, useRef } from 'react';
import {
  Mail,
  Lock,
  User,
  Eye,
  EyeOff,
  ShieldCheck,
  ArrowRight,
  RotateCw,
  AlertCircle,
  CheckCircle2,
  KeyRound,
  X
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function AuthPortal({ onClose = null, initialMode = 'signin' }) {
  const { requestEmailOtp, verifyEmailOtp, loginWithPassword } = useAuth();

  // mode: 'signin' | 'signup' | 'reset'
  const [mode, setMode] = useState(initialMode || 'signin');
  // signInMethod: 'password' | 'otp'
  const [signInMethod, setSignInMethod] = useState('password');
  // step: 'form' | 'otp'
  const [step, setStep] = useState('form');

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const [otpPurpose, setOtpPurpose] = useState('signup');
  const [countdown, setCountdown] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const otpRefs = useRef([]);

  useEffect(() => {
    if (!onClose) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setInterval(() => {
      setCountdown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [countdown]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setStep('form');
    setErrorMsg('');
    setStatusMsg('');
    setOtpDigits(['', '', '', '', '', '']);
  };

  const handleRequestOtpFlow = async (targetPurpose) => {
    setErrorMsg('');
    setStatusMsg('');
    setIsSubmitting(true);
    try {
      const res = await requestEmailOtp({
        email: email.trim(),
        purpose: targetPurpose,
        name: name.trim(),
        password
      });
      setOtpPurpose(targetPurpose);
      setOtpDigits(['', '', '', '', '', '']);
      setCountdown(res?.cooldownSec || 45);
      setStatusMsg(res?.message || `Verification OTP sent to ${email.trim()}`);
      setStep('otp');
      setTimeout(() => {
        otpRefs.current[0]?.focus();
      }, 120);
    } catch (err) {
      setErrorMsg(err?.message || 'Unable to send verification OTP.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg('Please enter your email address.');
      return;
    }

    if (mode === 'signup') {
      if (name.trim().length < 2) {
        setErrorMsg('Please enter your full name.');
        return;
      }
      if (password.length < 6) {
        setErrorMsg('Password must be at least 6 characters.');
        return;
      }
      await handleRequestOtpFlow('signup');
      return;
    }

    if (mode === 'reset') {
      await handleRequestOtpFlow('reset');
      return;
    }

    // Sign In
    if (signInMethod === 'otp') {
      await handleRequestOtpFlow('login');
      return;
    }

    if (!password) {
      setErrorMsg('Please enter your password.');
      return;
    }

    setIsSubmitting(true);
    try {
      await loginWithPassword({ email: cleanEmail, password });
    } catch (err) {
      if (err?.code === 'EMAIL_NOT_VERIFIED') {
        setStatusMsg('Email verification required. Send a fresh OTP to verify.');
        await handleRequestOtpFlow('login');
        return;
      }
      setErrorMsg(err?.message || 'Sign in failed. Please check your credentials.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOtpChange = (index, rawVal) => {
    const cleaned = rawVal.replace(/\D/g, '');
    if (cleaned.length > 1) {
      // Full OTP paste support
      const slice = cleaned.slice(0, 6).split('');
      const next = [...otpDigits];
      for (let i = 0; i < 6; i++) {
        next[i] = slice[i] || '';
      }
      setOtpDigits(next);
      const focusIdx = Math.min(5, slice.length);
      otpRefs.current[focusIdx]?.focus();
      return;
    }

    const next = [...otpDigits];
    next[index] = cleaned;
    setOtpDigits(next);
    if (cleaned && index < 5) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index, e) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    }
  };

  const handleVerifySubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setErrorMsg('Please enter all 6 digits from your email.');
      return;
    }
    if (otpPurpose === 'reset' && newPassword.length < 6) {
      setErrorMsg('Please set a new password (at least 6 characters).');
      return;
    }

    setIsSubmitting(true);
    try {
      await verifyEmailOtp({
        email: email.trim(),
        purpose: otpPurpose,
        otp: code,
        newPassword: otpPurpose === 'reset' ? newPassword : ''
      });
    } catch (err) {
      setErrorMsg(err?.message || 'OTP verification failed. Please check the code.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const otpTitle =
    otpPurpose === 'reset'
      ? 'Verify & Reset Password'
      : otpPurpose === 'login'
        ? 'Sign In Verification'
        : 'Verify Your Email';

  return (
    <div
      className={`auth-portal-page ${onClose ? 'auth-portal-modal-overlay' : ''}`}
      onClick={onClose ? () => onClose() : undefined}
      role={onClose ? 'dialog' : undefined}
      aria-modal={onClose ? 'true' : undefined}
      aria-label="AUREX Account Sign In"
    >
      <div className="auth-ambient-blob blob-1" />
      <div className="auth-ambient-blob blob-2" />

      <div className="auth-modal-card glass-panel" onClick={(e) => e.stopPropagation()}>
        {onClose && (
          <button
            type="button"
            className="auth-modal-close-btn"
            onClick={onClose}
            aria-label="Close sign in"
            title="Continue without signing in"
          >
            <X size={20} />
          </button>
        )}
        {/* Brand Header */}
        <div className="auth-brand-header">
          <div className="auth-logo-badge">
            <div className="logo-icon aurex-logo-icon">
              <img src="/aurex-logo.png" alt="AUREX" className="logo-brand-img" />
            </div>
            <div className="logo-wordmark" style={{ textAlign: 'left' }}>
              <span className="brand-aurex">A U R E X</span>
              <span className="brand-tagline">SOUND. REDEFINED.</span>
            </div>
          </div>
          <p className="auth-tagline">
            Stream 320kbps Studio Audio, Synced Lyrics &amp; Cloud Playlists
          </p>
        </div>

        {/* Mode Switcher */}
        {step === 'form' && mode !== 'reset' && (
          <div className="auth-tab-switcher">
            <button
              type="button"
              className={`auth-tab-btn ${mode === 'signin' ? 'active' : ''}`}
              onClick={() => switchMode('signin')}
            >
              Sign In
            </button>
            <button
              type="button"
              className={`auth-tab-btn ${mode === 'signup' ? 'active' : ''}`}
              onClick={() => switchMode('signup')}
            >
              Create Account
            </button>
          </div>
        )}

        {/* Error / Status Banners */}
        {errorMsg && (
          <div className="auth-error-banner" role="alert">
            <AlertCircle size={17} style={{ flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}

        {statusMsg && !errorMsg && (
          <div className="auth-success-banner">
            <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
            <span>{statusMsg}</span>
          </div>
        )}

        {step === 'form' ? (
          <form onSubmit={handleFormSubmit} className="auth-fields-form">
            {mode === 'reset' && (
              <div className="auth-reset-header">
                <h3>Reset Password</h3>
                <p>Enter your registered email to receive a real 6-digit verification code.</p>
              </div>
            )}

            {mode === 'signup' && (
              <div className="input-group">
                <label className="field-label" htmlFor="auth-name">Full Name</label>
                <div className="input-field-wrap">
                  <User size={17} className="field-icon" />
                  <input
                    id="auth-name"
                    type="text"
                    className="auth-input"
                    placeholder="Enter your name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    required
                  />
                </div>
              </div>
            )}

            <div className="input-group">
              <label className="field-label" htmlFor="auth-email">Email Address</label>
              <div className="input-field-wrap">
                <Mail size={17} className="field-icon" />
                <input
                  id="auth-email"
                  type="email"
                  className="auth-input"
                  placeholder="name@gmail.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                  required
                />
              </div>
              {mode === 'signup' && (
                <span className="field-hint">A real 6-digit OTP will be emailed here for verification.</span>
              )}
            </div>

            {mode === 'signin' && (
              <div className="auth-method-row">
                <button
                  type="button"
                  className={`auth-method-chip ${signInMethod === 'password' ? 'active' : ''}`}
                  onClick={() => {
                    setSignInMethod('password');
                    setErrorMsg('');
                  }}
                >
                  Password Login
                </button>
                <button
                  type="button"
                  className={`auth-method-chip ${signInMethod === 'otp' ? 'active' : ''}`}
                  onClick={() => {
                    setSignInMethod('otp');
                    setErrorMsg('');
                  }}
                >
                  Email OTP Login
                </button>
              </div>
            )}

            {(mode === 'signup' || (mode === 'signin' && signInMethod === 'password')) && (
              <div className="input-group">
                <div className="label-row">
                  <label className="field-label" htmlFor="auth-password">Password</label>
                  {mode === 'signin' && (
                    <button
                      type="button"
                      className="text-link-btn"
                      onClick={() => switchMode('reset')}
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="input-field-wrap">
                  <Lock size={17} className="field-icon" />
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    className="auth-input"
                    placeholder={mode === 'signup' ? 'Create password (min 6 chars)' : 'Enter password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    required
                  />
                  <button
                    type="button"
                    className="toggle-pw-btn"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              className="auth-primary-btn"
              disabled={isSubmitting}
            >
              <span>
                {isSubmitting
                  ? 'Sending / Verifying...'
                  : mode === 'signup'
                    ? 'Continue & Send Real OTP'
                    : mode === 'reset'
                      ? 'Send Password Reset OTP'
                      : signInMethod === 'otp'
                        ? 'Send Login OTP to Email'
                        : 'Sign In to AUREX'}
              </span>
              <ArrowRight size={18} />
            </button>

            {mode === 'reset' && (
              <button
                type="button"
                className="cancel-auth-btn"
                onClick={() => switchMode('signin')}
              >
                Back to Sign In
              </button>
            )}
          </form>
        ) : (
          <div className="otp-verification-container">
            <div className="otp-icon-header">
              <div className="shield-icon-circle">
                <ShieldCheck size={30} className="shield-accent" />
              </div>
              <h2 className="otp-title">{otpTitle}</h2>
              <p className="otp-subtitle">
                Enter the real 6-digit code sent to{' '}
                <strong className="highlight-email">{email.trim()}</strong>
              </p>
            </div>

            <form onSubmit={handleVerifySubmit} className="otp-form">
              <div className="otp-inputs-row">
                {otpDigits.map((digit, i) => (
                  <input
                    key={i}
                    ref={(el) => { otpRefs.current[i] = el; }}
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={digit}
                    onChange={(e) => handleOtpChange(i, e.target.value)}
                    onKeyDown={(e) => handleOtpKeyDown(i, e)}
                    className={`otp-digit-box ${digit ? 'filled' : ''}`}
                    aria-label={`OTP digit ${i + 1}`}
                  />
                ))}
              </div>

              {otpPurpose === 'reset' && (
                <div className="input-group">
                  <label className="field-label" htmlFor="auth-new-pw">New Password</label>
                  <div className="input-field-wrap">
                    <KeyRound size={17} className="field-icon" />
                    <input
                      id="auth-new-pw"
                      type={showPassword ? 'text' : 'password'}
                      className="auth-input"
                      placeholder="New password (min 6 chars)"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      className="toggle-pw-btn"
                      onClick={() => setShowPassword(!showPassword)}
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                className="auth-primary-btn"
                disabled={isSubmitting}
              >
                <span>{isSubmitting ? 'Verifying OTP...' : 'Verify & Enter AUREX'}</span>
                <CheckCircle2 size={18} />
              </button>

              <div className="otp-footer-options">
                {countdown > 0 ? (
                  <span className="countdown-text">
                    Resend code in <strong>{countdown}s</strong>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="resend-code-btn"
                    onClick={() => handleRequestOtpFlow(otpPurpose)}
                    disabled={isSubmitting}
                  >
                    <RotateCw size={14} />
                    <span>Resend Real OTP</span>
                  </button>
                )}

                <button
                  type="button"
                  className="cancel-auth-btn"
                  onClick={() => {
                    setStep('form');
                    setErrorMsg('');
                    setStatusMsg('');
                  }}
                >
                  Change Email Address
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Optional Guest Continue Action */}
        {onClose && (
          <button
            type="button"
            className="auth-guest-skip-btn"
            onClick={onClose}
          >
            Continue without signing in
          </button>
        )}
      </div>
    </div>
  );
}
