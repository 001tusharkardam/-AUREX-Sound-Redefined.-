# AUREX — Sound. Redefined.

Cross-platform **Web & Native Android** music streaming application built with **React 19**, **Vite 8**, **Capacitor 8**, **AndroidX Media3 ExoPlayer**, **MongoDB Atlas**, and **real Email OTP authentication**.

- **Live Web App:** https://aurex-sound.vercel.app
- **GitHub Repository:** https://github.com/001tusharkardam/-AUREX-Sound-Redefined.-

---

## Key Features

### 1. Real Authentication & Email OTP Verification
- Sign Up, Password Login, Email OTP Login, and Password Reset backed by **MongoDB Atlas** (`users` & TTL-indexed `email_otps` collections).
- Real 6-digit HMAC-hashed OTP codes delivered directly to users' email addresses via **Nodemailer / Brevo SMTP** (strictly fail-closed when server secrets are unconfigured).
- **bcryptjs** password hashing and 30-day **JWT** sessions with isolated per-account local caches.

### 2. Multi-Device Cloud Synchronization
- Versioned atomic state sync (`syncVersion`) across browsers and the native Android APK for the same user account:
  - Liked Songs & Custom Playlists
  - Listening History (last 30 tracks)
  - Active Queue, Shuffle/Repeat state, and exact Last-Played track & timestamp
  - Streaming Quality & 5-Band EQ / DSP Audio Settings

### 3. Studio Audio Engine (Web DSP + Native Android AudioFx)
- Live bitrate switching (**320kbps AAC Ultra HD**, **160kbps High**, **96kbps Data Saver**) with automatic CDN fallback.
- Real-time 5-Band Equalizer, Bass Boost, and Loudness Normalization powered by **Web Audio API** (`BiquadFilterNode` + `DynamicsCompressorNode`) on Web and native Android `Equalizer`, `BassBoost`, and `LoudnessEnhancer` attached to ExoPlayer's `audioSessionId`.

### 4. Native Android Background Service (`Media3 ExoPlayer`)
- Single shared **ExoPlayer** managed inside a foreground `MediaSessionService` (`AurexPlaybackService.java`) connected via `MediaController`.
- Instant notification Next/Previous switches, lock-screen controls, 120 MB LRU offline disk caching (`SimpleCache`), audio-focus & headphone-disconnect handling, and clean task/process termination when swiped away from Recent Apps.

### 5. Smart Queue, Synced Lyrics & Voice Search
- Playlist-preserving queue navigation, zero-repeat smart shuffle, and anti-repeat related radio recommendations.
- Time-synced scrolling LRC lyrics in the expanded player and multi-engine voice search (Web Speech API + Android `RecognizerIntent`).

---

## Tech Stack

- **Frontend:** React 19, Vite 8, Vanilla CSS3, Web Audio API, PWA Service Worker
- **Mobile Runtime:** Capacitor 8 (`@capacitor/android`, `CapacitorHttp`), Java 21
- **Android Audio:** AndroidX Media3 (`media3-exoplayer`, `media3-session`, `media3-datasource`, `media3-database`)
- **Backend APIs:** Vercel Serverless Functions (`api/auth/*`, `server/handlers/auth.js`)
- **Database & Mail:** MongoDB Atlas (`mongodb`), Nodemailer (`nodemailer`), `bcryptjs`, `jsonwebtoken`

---

## Project Structure

```text
├── api/auth/                   # Vercel serverless auth & sync endpoints
│   ├── health.js
│   ├── login.js
│   ├── me.js
│   ├── request-otp.js
│   ├── sync.js
│   └── verify-otp.js
├── server/
│   ├── handlers/auth.js        # Unified auth, OTP & versioned sync logic
│   └── lib/
│       ├── authHelpers.js      # JWT, bcrypt, HMAC OTP, payload sanitizers
│       ├── db.js               # MongoDB Atlas connection & index management
│       └── mailer.js           # SMTP / Brevo / Resend OTP email delivery
├── android/app/src/main/java/com/aurex/music/
│   ├── AurexPlaybackService.java
│   ├── AurexAudioPlugin.java
│   └── MainActivity.java
├── src/
│   ├── components/             # UI views, AuthPortal, AudioStudioModal, ExpandedPlayer
│   ├── context/                # AuthContext & PlayerContext
│   ├── services/               # authApi, musicApi, queueEngine, audioEffects, nativeAudio
│   ├── App.jsx
│   └── App.css
├── .env.example                # Required environment variables template
├── vercel.json                 # API routing & SPA rewrites
└── vite.config.js              # Dev auth middleware & Vercel APK bundling
```

---

## Local Setup

1. **Clone & install dependencies**
   ```bash
   git clone https://github.com/001tusharkardam/-AUREX-Sound-Redefined.-.git
   cd -AUREX-Sound-Redefined.-
   npm install
   ```

2. **Configure environment variables**  
   Copy `.env.example` to `.env` and fill in your MongoDB Atlas URI, `JWT_SECRET`, and SMTP/Brevo credentials:
   ```bash
   cp .env.example .env
   ```

3. **Run local dev server**
   ```bash
   npm run dev
   ```

4. **Build for production**
   ```bash
   npm run build
   ```

---

## License

Built for educational, engineering, and portfolio showcase purposes.
