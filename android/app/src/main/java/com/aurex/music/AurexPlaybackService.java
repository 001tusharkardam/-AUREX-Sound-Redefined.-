package com.aurex.music;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.audiofx.BassBoost;
import android.media.audiofx.Equalizer;
import android.media.audiofx.LoudnessEnhancer;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.DefaultMediaNotificationProvider;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionCommands;
import androidx.media3.session.SessionResult;

import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import java.io.File;

@OptIn(markerClass = UnstableApi.class)
public class AurexPlaybackService extends MediaSessionService {

    private static final String TAG = "AurexPlaybackService";
    public static final String CMD_SET_AUDIO_FX = "com.aurex.music.SET_AUDIO_FX";
    private static final String PREFS_FX = "aurex_audio_fx_prefs";
    private static final long MAX_MEDIA_CACHE_BYTES = 120L * 1024L * 1024L; // 120 MB LRU stream/offline cache
    private static SimpleCache sharedCache;

    private ExoPlayer player;
    private MediaSession mediaSession;
    private int consecutiveErrorCount = 0;
    private String lastDowngradedUri = null;
    private volatile boolean isTaskRemoved = false;

    // Native Android AudioFx instances bound to ExoPlayer's live audioSessionId
    private Equalizer equalizer;
    private BassBoost bassBoostEffect;
    private LoudnessEnhancer loudnessEnhancer;
    private int attachedAudioSessionId = C.AUDIO_SESSION_ID_UNSET;

    private boolean eqEnabled = false;
    private final float[] eqBandGainsDb = new float[]{0f, 0f, 0f, 0f, 0f};
    private int bassBoostPct = 0;
    private boolean loudnessNorm = false;

    private static synchronized void releaseCache() {
        if (sharedCache != null) {
            try {
                sharedCache.release();
            } catch (Exception e) {
                Log.w(TAG, "Failed releasing media cache", e);
            }
            sharedCache = null;
        }
    }

    private static synchronized SimpleCache getOrCreateCache(@NonNull Context context) {
        if (sharedCache == null) {
            File cacheDir = new File(context.getCacheDir(), "aurex_media_cache");
            LeastRecentlyUsedCacheEvictor evictor = new LeastRecentlyUsedCacheEvictor(MAX_MEDIA_CACHE_BYTES);
            StandaloneDatabaseProvider dbProvider = new StandaloneDatabaseProvider(context.getApplicationContext());
            sharedCache = new SimpleCache(cacheDir, evictor, dbProvider);
        }
        return sharedCache;
    }

    private boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            Network active = cm.getActiveNetwork();
            if (active == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return true;
        }
    }

    private void loadAudioFxPrefs() {
        try {
            SharedPreferences prefs = getSharedPreferences(PREFS_FX, MODE_PRIVATE);
            eqEnabled = prefs.getBoolean("eqEnabled", false);
            bassBoostPct = Math.max(0, Math.min(100, prefs.getInt("bassBoost", 0)));
            loudnessNorm = prefs.getBoolean("loudnessNorm", false);
            for (int i = 0; i < 5; i++) {
                eqBandGainsDb[i] = Math.max(-12f, Math.min(12f, prefs.getFloat("band_" + i, 0f)));
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to load audio FX prefs", e);
        }
    }

    private void saveAudioFxPrefs() {
        try {
            SharedPreferences.Editor editor = getSharedPreferences(PREFS_FX, MODE_PRIVATE).edit();
            editor.putBoolean("eqEnabled", eqEnabled);
            editor.putInt("bassBoost", bassBoostPct);
            editor.putBoolean("loudnessNorm", loudnessNorm);
            for (int i = 0; i < 5; i++) {
                editor.putFloat("band_" + i, eqBandGainsDb[i]);
            }
            editor.apply();
        } catch (Exception e) {
            Log.w(TAG, "Unable to save audio FX prefs", e);
        }
    }

    private synchronized void releaseAudioEffects() {
        if (equalizer != null) {
            try {
                equalizer.release();
            } catch (Exception ignored) {
            }
            equalizer = null;
        }
        if (bassBoostEffect != null) {
            try {
                bassBoostEffect.release();
            } catch (Exception ignored) {
            }
            bassBoostEffect = null;
        }
        if (loudnessEnhancer != null) {
            try {
                loudnessEnhancer.release();
            } catch (Exception ignored) {
            }
            loudnessEnhancer = null;
        }
        attachedAudioSessionId = C.AUDIO_SESSION_ID_UNSET;
    }

    private synchronized void attachAudioEffects(int audioSessionId) {
        if (audioSessionId == C.AUDIO_SESSION_ID_UNSET || audioSessionId <= 0) return;
        if (audioSessionId == attachedAudioSessionId) {
            applyAudioEffectsState();
            return;
        }

        releaseAudioEffects();
        attachedAudioSessionId = audioSessionId;

        try {
            equalizer = new Equalizer(0, audioSessionId);
        } catch (Exception e) {
            Log.w(TAG, "Equalizer unsupported on session " + audioSessionId);
            equalizer = null;
        }

        try {
            bassBoostEffect = new BassBoost(0, audioSessionId);
        } catch (Exception e) {
            Log.w(TAG, "BassBoost unsupported on session " + audioSessionId);
            bassBoostEffect = null;
        }

        try {
            loudnessEnhancer = new LoudnessEnhancer(audioSessionId);
        } catch (Exception e) {
            Log.w(TAG, "LoudnessEnhancer unsupported on session " + audioSessionId);
            loudnessEnhancer = null;
        }

        applyAudioEffectsState();
    }

    private synchronized void applyAudioEffectsState() {
        if (equalizer != null) {
            try {
                equalizer.setEnabled(eqEnabled);
                if (eqEnabled) {
                    short numBands = equalizer.getNumberOfBands();
                    short[] range = equalizer.getBandLevelRange();
                    short minMb = (range != null && range.length >= 2) ? range[0] : -1200;
                    short maxMb = (range != null && range.length >= 2) ? range[1] : 1200;

                    for (short i = 0; i < numBands; i++) {
                        int mappedIdx = numBands <= 1
                                ? 0
                                : Math.round(i * 4f / (numBands - 1));
                        mappedIdx = Math.max(0, Math.min(4, mappedIdx));
                        int mb = Math.round(eqBandGainsDb[mappedIdx] * 100f);
                        short clamped = (short) Math.max(minMb, Math.min(maxMb, mb));
                        equalizer.setBandLevel(i, clamped);
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "Failed updating Equalizer levels", e);
            }
        }

        if (bassBoostEffect != null) {
            try {
                boolean activeBass = eqEnabled && bassBoostPct > 0 && bassBoostEffect.getStrengthSupported();
                bassBoostEffect.setEnabled(activeBass);
                if (activeBass) {
                    short strength = (short) Math.max(0, Math.min(1000, bassBoostPct * 10));
                    bassBoostEffect.setStrength(strength);
                }
            } catch (Exception e) {
                Log.w(TAG, "Failed updating BassBoost", e);
            }
        }

        if (loudnessEnhancer != null) {
            try {
                loudnessEnhancer.setTargetGain(loudnessNorm ? 250 : 0); // +2.5 dB soft-limited target lift
                loudnessEnhancer.setEnabled(loudnessNorm);
            } catch (Exception e) {
                Log.w(TAG, "Failed updating LoudnessEnhancer", e);
            }
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Log.i(TAG, "Creating AurexPlaybackService with single shared ExoPlayer + MediaSession");
        loadAudioFxPrefs();

        // Branded Android Media3 notification with AUREX monochrome status-bar icon
        DefaultMediaNotificationProvider notificationProvider =
                new DefaultMediaNotificationProvider.Builder(this)
                        .setChannelId("aurex_playback_channel")
                        .setChannelName(R.string.notification_channel_name)
                        .build();
        notificationProvider.setSmallIcon(R.drawable.ic_stat_aurex);
        setMediaNotificationProvider(notificationProvider);

        // Configure HTTP + Disk Cache DataSource for direct AAC/MP4 CDN streams
        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                .setUserAgent("Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")
                .setConnectTimeoutMs(10000)
                .setReadTimeoutMs(15000)
                .setAllowCrossProtocolRedirects(true);

        DefaultDataSource.Factory upstreamFactory = new DefaultDataSource.Factory(this, httpFactory);
        CacheDataSource.Factory cacheFactory = new CacheDataSource.Factory()
                .setCache(getOrCreateCache(this))
                .setUpstreamDataSourceFactory(upstreamFactory)
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);

        // Fast-start buffer tuning for instantaneous Next/Previous transitions
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(12000, 45000, 500, 1000)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build();

        AudioAttributes audioAttributes = new AudioAttributes.Builder()
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .setUsage(C.USAGE_MEDIA)
                .build();

        player = new ExoPlayer.Builder(this)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(cacheFactory))
                .setLoadControl(loadControl)
                .setAudioAttributes(audioAttributes, true) // Automatic AudioFocus handling
                .setHandleAudioBecomingNoisy(true)          // Auto-pause on headphone disconnect
                .setWakeMode(C.WAKE_MODE_NETWORK)           // Keep CPU & Wi-Fi awake when screen locked
                .build();

        int initialSessionId = player.getAudioSessionId();
        if (initialSessionId != C.AUDIO_SESSION_ID_UNSET && initialSessionId > 0) {
            attachAudioEffects(initialSessionId);
        }

        player.addListener(new Player.Listener() {
            @Override
            public void onAudioSessionIdChanged(int audioSessionId) {
                attachAudioEffects(audioSessionId);
            }

            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_READY) {
                    consecutiveErrorCount = 0;
                    lastDowngradedUri = null;
                }
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                // If a _320.mp4 stream fails on CDN (rare older track), auto-fallback cleanly to _160.mp4 once
                MediaItem curItem = player.getCurrentMediaItem();
                if (curItem != null && curItem.localConfiguration != null) {
                    String currentUri = curItem.localConfiguration.uri.toString();
                    if (currentUri.contains("_320.mp4") && !currentUri.equals(lastDowngradedUri) && isNetworkAvailable()) {
                        lastDowngradedUri = currentUri;
                        String fallbackUri = currentUri.replace("_320.mp4", "_160.mp4");
                        MediaItem downgraded = curItem.buildUpon()
                                .setUri(Uri.parse(fallbackUri))
                                .build();
                        int curIdx = player.getCurrentMediaItemIndex();
                        if (curIdx != C.INDEX_UNSET && curIdx >= 0 && curIdx < player.getMediaItemCount()) {
                            long resumePos = Math.max(0L, player.getCurrentPosition());
                            Log.w(TAG, "320kbps stream unavailable, falling back to 160kbps for track");
                            player.replaceMediaItem(curIdx, downgraded);
                            player.seekTo(curIdx, resumePos);
                            player.prepare();
                            player.play();
                            return;
                        }
                    }
                }

                consecutiveErrorCount++;
                Log.w(TAG, "ExoPlayer error (#" + consecutiveErrorCount + "): " + error.getErrorCodeName());
                if (!isNetworkAvailable() && consecutiveErrorCount >= 3) {
                    player.pause();
                    return;
                }
                if (consecutiveErrorCount < 3 && player.hasNextMediaItem()) {
                    player.seekToNextMediaItem();
                    player.prepare();
                    player.play();
                } else {
                    player.pause();
                }
            }
        });

        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent sessionActivityPendingIntent = PendingIntent.getActivity(
                this,
                1001,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        MediaSession.Callback sessionCallback = new MediaSession.Callback() {
            @NonNull
            @Override
            public MediaSession.ConnectionResult onConnect(
                    @NonNull MediaSession session,
                    @NonNull MediaSession.ControllerInfo controller
            ) {
                SessionCommands commands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
                        .buildUpon()
                        .add(new SessionCommand(CMD_SET_AUDIO_FX, Bundle.EMPTY))
                        .build();
                return new MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                        .setAvailableSessionCommands(commands)
                        .build();
            }

            @NonNull
            @Override
            public ListenableFuture<SessionResult> onCustomCommand(
                    @NonNull MediaSession session,
                    @NonNull MediaSession.ControllerInfo controller,
                    @NonNull SessionCommand customCommand,
                    @NonNull Bundle args
            ) {
                if (CMD_SET_AUDIO_FX.equals(customCommand.customAction)) {
                    eqEnabled = args.getBoolean("eqEnabled", false);
                    bassBoostPct = Math.max(0, Math.min(100, args.getInt("bassBoost", 0)));
                    loudnessNorm = args.getBoolean("loudnessNorm", false);
                    float[] incomingBands = args.getFloatArray("bands");
                    if (incomingBands != null && incomingBands.length == 5) {
                        for (int i = 0; i < 5; i++) {
                            eqBandGainsDb[i] = Math.max(-12f, Math.min(12f, incomingBands[i]));
                        }
                    }
                    saveAudioFxPrefs();
                    if (player != null) {
                        int sid = player.getAudioSessionId();
                        if (sid != C.AUDIO_SESSION_ID_UNSET && sid > 0 && attachedAudioSessionId != sid) {
                            attachAudioEffects(sid);
                        } else {
                            applyAudioEffectsState();
                        }
                    }
                    return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
                }
                return MediaSession.Callback.super.onCustomCommand(session, controller, customCommand, args);
            }
        };

        mediaSession = new MediaSession.Builder(this, player)
                .setId("aurex_media_session")
                .setSessionActivity(sessionActivityPendingIntent)
                .setCallback(sessionCallback)
                .build();
    }

    @Nullable
    @Override
    public MediaSession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) {
        return mediaSession;
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (isTaskRemoved || intent == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        super.onStartCommand(intent, flags, startId);
        // Never sticky-restart playback service in the background after app removal or process kill
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        if (isTaskRemoved) {
            return;
        }
        isTaskRemoved = true;
        Log.i(TAG, "Task removed from Recent Apps — stopping playback, notification, and process");

        try {
            pauseAllPlayersAndStopSelf();
        } catch (Exception e) {
            Log.w(TAG, "pauseAllPlayersAndStopSelf warning on task removal", e);
        }

        if (player != null) {
            try {
                player.setPlayWhenReady(false);
                player.pause();
                player.stop();
                player.clearMediaItems();
            } catch (Exception e) {
                Log.w(TAG, "Error stopping ExoPlayer on task removal", e);
            }
        }

        releaseAudioEffects();

        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
        }

        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancelAll();
            }
        } catch (Exception ignored) {
        }

        if (mediaSession != null) {
            try {
                removeSession(mediaSession);
            } catch (Exception ignored) {
            }
            try {
                Player sessionPlayer = mediaSession.getPlayer();
                sessionPlayer.release();
                mediaSession.release();
            } catch (Exception e) {
                Log.w(TAG, "Error releasing MediaSession on task removal", e);
            }
            mediaSession = null;
        }
        player = null;

        releaseCache();
        stopSelf();

        // Ensure associated OS process & WebView background threads terminate immediately
        android.os.Process.killProcess(android.os.Process.myPid());
    }

    @Override
    public void onDestroy() {
        Log.i(TAG, "Releasing AurexPlaybackService MediaSession, AudioFx, and ExoPlayer");
        releaseAudioEffects();
        if (mediaSession != null) {
            Player sessionPlayer = mediaSession.getPlayer();
            sessionPlayer.release();
            mediaSession.release();
            mediaSession = null;
        }
        player = null;
        super.onDestroy();
    }
}
