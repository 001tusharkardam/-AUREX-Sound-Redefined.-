package com.aurex.music;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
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

import java.io.File;

@OptIn(markerClass = UnstableApi.class)
public class AurexPlaybackService extends MediaSessionService {

    private static final String TAG = "AurexPlaybackService";
    private static final long MAX_MEDIA_CACHE_BYTES = 120L * 1024L * 1024L; // 120 MB LRU stream/offline cache
    private static SimpleCache sharedCache;

    private ExoPlayer player;
    private MediaSession mediaSession;
    private int consecutiveErrorCount = 0;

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

    @Override
    public void onCreate() {
        super.onCreate();
        Log.i(TAG, "Creating AurexPlaybackService with single shared ExoPlayer + MediaSession");

        // Branded Android Media3 notification with AUREX monochrome status-bar icon
        DefaultMediaNotificationProvider notificationProvider =
                new DefaultMediaNotificationProvider.Builder(this)
                        .setChannelId("aurex_playback_channel")
                        .setChannelName(R.string.notification_channel_name)
                        .build();
        notificationProvider.setSmallIcon(R.drawable.ic_stat_aurex);
        setMediaNotificationProvider(notificationProvider);

        // Configure HTTP + Disk Cache DataSource for fast replay, seeking & offline support
        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                .setUserAgent("AUREX-Music/1.0 (Android)")
                .setConnectTimeoutMs(10000)
                .setReadTimeoutMs(15000)
                .setAllowCrossProtocolRedirects(true);

        DefaultDataSource.Factory upstreamFactory = new DefaultDataSource.Factory(this, httpFactory);
        CacheDataSource.Factory cacheFactory = new CacheDataSource.Factory()
                .setCache(getOrCreateCache(this))
                .setUpstreamDataSourceFactory(upstreamFactory)
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);

        // Fast-start buffer tuning for rapid Next/Previous notification switches
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(15000, 50000, 800, 1500)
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

        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_READY) {
                    consecutiveErrorCount = 0;
                }
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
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

        mediaSession = new MediaSession.Builder(this, player)
                .setId("aurex_media_session")
                .setSessionActivity(sessionActivityPendingIntent)
                .build();
    }

    @Nullable
    @Override
    public MediaSession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) {
        return mediaSession;
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        Player activePlayer = mediaSession != null ? mediaSession.getPlayer() : null;
        if (activePlayer == null
                || !activePlayer.getPlayWhenReady()
                || player == null
                || activePlayer.getMediaItemCount() == 0
                || activePlayer.getPlaybackState() == Player.STATE_ENDED) {
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        Log.i(TAG, "Releasing AurexPlaybackService MediaSession and ExoPlayer");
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
