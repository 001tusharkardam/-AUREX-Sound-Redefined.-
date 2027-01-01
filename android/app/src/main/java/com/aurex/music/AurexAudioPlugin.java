package com.aurex.music;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognizerIntent;
import android.util.Log;

import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutionException;

@CapacitorPlugin(name = "AurexAudio")
public class AurexAudioPlugin extends Plugin {

    private static final String TAG = "AurexAudioPlugin";
    private static final int REQ_POST_NOTIFICATIONS = 4101;
    private static final long PROGRESS_TICK_MS = 500L;

    private ListenableFuture<MediaController> controllerFuture;
    private MediaController mediaController;
    private final List<Runnable> pendingActions = new ArrayList<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean tickerRunning = false;
    private boolean isUiVisible = true;
    private boolean askedNotificationPermission = false;

    private final Runnable progressTickRunnable = new Runnable() {
        @Override
        public void run() {
            if (!tickerRunning || mediaController == null || !isUiVisible) {
                tickerRunning = false;
                return;
            }
            if (mediaController.isPlaying()) {
                emitSnapshot(false);
                mainHandler.postDelayed(this, PROGRESS_TICK_MS);
            } else {
                tickerRunning = false;
            }
        }
    };

    private final Player.Listener playerListener = new Player.Listener() {
        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            emitSnapshot(true);
            syncTickerState();
        }

        @Override
        public void onPlaybackStateChanged(int playbackState) {
            emitSnapshot(true);
            syncTickerState();
        }

        @Override
        public void onMediaItemTransition(MediaItem mediaItem, int reason) {
            emitSnapshot(true);
            syncTickerState();
        }

        @Override
        public void onPositionDiscontinuity(
                @NonNull Player.PositionInfo oldPosition,
                @NonNull Player.PositionInfo newPosition,
                int reason
        ) {
            if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
                emitSnapshot(false);
            }
        }

        @Override
        public void onShuffleModeEnabledChanged(boolean shuffleModeEnabled) {
            emitSnapshot(true);
        }

        @Override
        public void onRepeatModeChanged(int repeatMode) {
            emitSnapshot(true);
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException error) {
            JSObject payload = new JSObject();
            payload.put("code", error.getErrorCodeName());
            payload.put("message", error.getMessage() != null ? error.getMessage() : "Playback error");
            notifyListeners("playbackError", payload);
        }
    };

    @Override
    public void load() {
        super.load();
        ensureControllerConnected();
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        isUiVisible = true;
        ensureControllerConnected();
        syncTickerState();
        if (mediaController != null) {
            emitSnapshot(true);
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        isUiVisible = true;
        syncTickerState();
        if (mediaController != null) {
            emitSnapshot(true);
        }
    }

    @Override
    protected void handleOnPause() {
        isUiVisible = false;
        stopTicker();
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        stopTicker();
        if (mediaController != null) {
            mediaController.removeListener(playerListener);
            try {
                mediaController.release();
            } catch (Exception ignored) {
            }
            mediaController = null;
        }
        if (controllerFuture != null) {
            MediaController.releaseFuture(controllerFuture);
            controllerFuture = null;
        }
        pendingActions.clear();
        super.handleOnDestroy();
    }

    private void ensureControllerConnected() {
        if (mediaController != null && mediaController.isConnected()) return;
        if (controllerFuture != null) return;

        SessionToken token = new SessionToken(
                getContext().getApplicationContext(),
                new ComponentName(getContext().getApplicationContext(), AurexPlaybackService.class)
        );
        controllerFuture = new MediaController.Builder(getContext().getApplicationContext(), token).buildAsync();
        controllerFuture.addListener(() -> {
            try {
                MediaController controller = controllerFuture.get();
                mediaController = controller;
                controller.addListener(playerListener);
                Log.i(TAG, "MediaController connected to AurexPlaybackService");

                List<Runnable> queued = new ArrayList<>(pendingActions);
                pendingActions.clear();
                for (Runnable action : queued) {
                    action.run();
                }
                emitSnapshot(true);
                syncTickerState();
            } catch (ExecutionException | InterruptedException e) {
                Log.e(TAG, "Failed connecting MediaController", e);
                controllerFuture = null;
                pendingActions.clear();
            }
        }, ContextCompat.getMainExecutor(getContext()));
    }

    private void withController(RunnableWhenReady fn) {
        mainHandler.post(() -> {
            if (mediaController != null && mediaController.isConnected()) {
                fn.run(mediaController);
                return;
            }
            pendingActions.add(() -> {
                if (mediaController != null) {
                    fn.run(mediaController);
                }
            });
            if (controllerFuture == null || controllerFuture.isDone()) {
                controllerFuture = null;
                ensureControllerConnected();
            }
        });
    }

    private interface RunnableWhenReady {
        void run(MediaController controller);
    }

    private void maybeRequestNotificationPermission() {
        if (askedNotificationPermission || Build.VERSION.SDK_INT < 33 || getActivity() == null) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            askedNotificationPermission = true;
            ActivityCompat.requestPermissions(
                    getActivity(),
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    REQ_POST_NOTIFICATIONS
            );
        }
    }

    private void syncTickerState() {
        if (isUiVisible && mediaController != null && mediaController.isPlaying()) {
            if (!tickerRunning) {
                tickerRunning = true;
                mainHandler.postDelayed(progressTickRunnable, PROGRESS_TICK_MS);
            }
        } else {
            stopTicker();
        }
    }

    private void stopTicker() {
        tickerRunning = false;
        mainHandler.removeCallbacks(progressTickRunnable);
    }

    private int parseRepeatMode(String mode) {
        if ("one".equalsIgnoreCase(mode)) return Player.REPEAT_MODE_ONE;
        if ("all".equalsIgnoreCase(mode)) return Player.REPEAT_MODE_ALL;
        return Player.REPEAT_MODE_OFF;
    }

    private String formatRepeatMode(int mode) {
        if (mode == Player.REPEAT_MODE_ONE) return "one";
        if (mode == Player.REPEAT_MODE_ALL) return "all";
        return "off";
    }

    private MediaItem jsonToMediaItem(JSONObject obj) {
        String id = obj.optString("id", "");
        String title = obj.optString("title", "Unknown Track");
        String artist = obj.optString("artist", "AUREX");
        String album = obj.optString("album", "AUREX");
        String artwork = obj.optString("artwork", "");
        String audioUrl = obj.optString("audioUrl", "");

        Bundle extras = new Bundle();
        extras.putString("trackId", id);

        MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder()
                .setTitle(title)
                .setArtist(artist)
                .setAlbumTitle(album)
                .setExtras(extras);

        if (!artwork.isEmpty()) {
            metaBuilder.setArtworkUri(Uri.parse(artwork));
        }

        return new MediaItem.Builder()
                .setMediaId(!id.isEmpty() ? id : audioUrl)
                .setUri(audioUrl)
                .setMediaMetadata(metaBuilder.build())
                .build();
    }

    private List<MediaItem> parseTrackList(JSArray array) {
        List<MediaItem> items = new ArrayList<>();
        if (array == null) return items;
        for (int i = 0; i < array.length(); i++) {
            try {
                JSONObject obj = array.getJSONObject(i);
                String audioUrl = obj.optString("audioUrl", "");
                if (!audioUrl.isEmpty()) {
                    items.add(jsonToMediaItem(obj));
                }
            } catch (JSONException e) {
                Log.w(TAG, "Skipping malformed track at index " + i);
            }
        }
        return items;
    }

    private JSObject buildSnapshot(MediaController controller) {
        JSObject snap = new JSObject();
        if (controller == null) {
            snap.put("hasMedia", false);
            snap.put("isPlaying", false);
            snap.put("isBuffering", false);
            snap.put("currentIndex", 0);
            snap.put("currentTimeSec", 0);
            snap.put("durationSec", 0);
            snap.put("shuffle", false);
            snap.put("repeatMode", "off");
            return snap;
        }

        int count = controller.getMediaItemCount();
        int idx = controller.getCurrentMediaItemIndex();
        MediaItem currentItem = controller.getCurrentMediaItem();
        long durMs = controller.getDuration();
        long posMs = Math.max(0L, controller.getCurrentPosition());

        snap.put("hasMedia", count > 0 && currentItem != null);
        snap.put("queueCount", count);
        snap.put("currentIndex", idx != C.INDEX_UNSET ? idx : 0);
        snap.put("mediaId", currentItem != null ? currentItem.mediaId : "");
        if (currentItem != null && currentItem.mediaMetadata != null) {
            snap.put("title", currentItem.mediaMetadata.title != null ? currentItem.mediaMetadata.title.toString() : "");
            snap.put("artist", currentItem.mediaMetadata.artist != null ? currentItem.mediaMetadata.artist.toString() : "");
            snap.put("album", currentItem.mediaMetadata.albumTitle != null ? currentItem.mediaMetadata.albumTitle.toString() : "");
            if (currentItem.mediaMetadata.artworkUri != null) {
                snap.put("artwork", currentItem.mediaMetadata.artworkUri.toString());
            }
        }
        int pbState = controller.getPlaybackState();
        boolean isIntentPlaying = controller.isPlaying()
                || (controller.getPlayWhenReady() && pbState != Player.STATE_ENDED && pbState != Player.STATE_IDLE);
        snap.put("isPlaying", isIntentPlaying);
        snap.put("actuallyPlaying", controller.isPlaying());
        snap.put("playWhenReady", controller.getPlayWhenReady());
        snap.put("playbackState", pbState);
        snap.put("isBuffering", pbState == Player.STATE_BUFFERING);
        snap.put("hasNextMediaItem", controller.hasNextMediaItem());
        snap.put("currentTimeSec", posMs / 1000.0);
        snap.put("durationSec", (durMs != C.TIME_UNSET && durMs > 0) ? (durMs / 1000.0) : 0);
        snap.put("shuffle", controller.getShuffleModeEnabled());
        snap.put("repeatMode", formatRepeatMode(controller.getRepeatMode()));
        return snap;
    }

    private void emitSnapshot(boolean full) {
        if (mediaController == null) return;
        JSObject snap = buildSnapshot(mediaController);
        snap.put("isFullSync", full);
        notifyListeners("playbackState", snap);
    }

    @PluginMethod
    public void setQueueAndPlay(PluginCall call) {
        JSArray tracksArray = call.getArray("tracks");
        List<MediaItem> items = parseTrackList(tracksArray);
        if (items.isEmpty()) {
            call.reject("No valid audio tracks provided");
            return;
        }

        int requestedIdx = call.getInt("startIndex", 0);
        int safeIdx = Math.max(0, Math.min(requestedIdx, items.size() - 1));
        long startPosMs = Math.max(0L, Math.round(call.getDouble("startPositionSec", 0.0) * 1000.0));
        boolean autoPlay = Boolean.TRUE.equals(call.getBoolean("autoPlay", true));
        boolean shuffle = Boolean.TRUE.equals(call.getBoolean("shuffle", false));
        String repeatStr = call.getString("repeatMode", "off");
        float rate = call.getDouble("playbackRate", 1.0).floatValue();
        float volume = call.getDouble("volume", 1.0).floatValue();

        if (autoPlay) {
            mainHandler.post(this::maybeRequestNotificationPermission);
        }

        withController(controller -> {
            controller.setMediaItems(items, safeIdx, startPosMs);
            controller.setShuffleModeEnabled(shuffle);
            controller.setRepeatMode(parseRepeatMode(repeatStr));
            controller.setPlaybackSpeed(rate > 0 ? rate : 1.0f);
            controller.setVolume(Math.max(0.0f, Math.min(1.0f, volume)));
            controller.prepare();
            if (autoPlay) {
                controller.play();
            } else {
                controller.pause();
            }
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void replaceUpcoming(PluginCall call) {
        JSArray tracksArray = call.getArray("tracks");
        String expectedId = call.getString("expectedCurrentMediaId", "");
        List<MediaItem> items = parseTrackList(tracksArray);
        withController(controller -> {
            MediaItem currentItem = controller.getCurrentMediaItem();
            if (expectedId != null && !expectedId.isEmpty() && currentItem != null && !expectedId.equals(currentItem.mediaId)) {
                call.resolve(buildSnapshot(controller));
                return;
            }
            int curIdx = controller.getCurrentMediaItemIndex();
            int count = controller.getMediaItemCount();
            java.util.HashSet<String> pastAndCurrentIds = new java.util.HashSet<>();
            int maxKeep = (curIdx != C.INDEX_UNSET) ? Math.min(curIdx, count - 1) : -1;
            for (int i = 0; i <= maxKeep; i++) {
                String mid = controller.getMediaItemAt(i).mediaId;
                if (mid != null && !mid.isEmpty()) pastAndCurrentIds.add(mid);
            }
            List<MediaItem> filteredUpcoming = new ArrayList<>();
            java.util.HashSet<String> addedIds = new java.util.HashSet<>(pastAndCurrentIds);
            for (MediaItem mi : items) {
                if (mi.mediaId != null && !addedIds.contains(mi.mediaId)) {
                    addedIds.add(mi.mediaId);
                    filteredUpcoming.add(mi);
                }
            }
            int removeFrom = (curIdx != C.INDEX_UNSET) ? (curIdx + 1) : count;
            // Preserve leading already-buffered upcoming items that match identically to avoid interrupting pre-buffering
            int matchLen = 0;
            while (removeFrom + matchLen < count && matchLen < filteredUpcoming.size()) {
                MediaItem existing = controller.getMediaItemAt(removeFrom + matchLen);
                MediaItem incoming = filteredUpcoming.get(matchLen);
                String eId = existing.mediaId;
                String iId = incoming.mediaId;
                String eUri = existing.localConfiguration != null ? existing.localConfiguration.uri.toString() : "";
                String iUri = incoming.localConfiguration != null ? incoming.localConfiguration.uri.toString() : "";
                if (eId != null && eId.equals(iId) && eUri.equals(iUri)) {
                    matchLen++;
                } else {
                    break;
                }
            }
            int divergeStart = removeFrom + matchLen;
            if (divergeStart < count) {
                controller.removeMediaItems(divergeStart, count);
            }
            if (matchLen < filteredUpcoming.size()) {
                controller.addMediaItems(filteredUpcoming.subList(matchLen, filteredUpcoming.size()));
            }
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void appendQueue(PluginCall call) {
        JSArray tracksArray = call.getArray("tracks");
        List<MediaItem> items = parseTrackList(tracksArray);
        if (items.isEmpty()) {
            call.resolve();
            return;
        }
        withController(controller -> {
            controller.addMediaItems(items);
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void playNext(PluginCall call) {
        JSObject trackObj = call.getObject("track");
        if (trackObj == null) {
            call.reject("track required");
            return;
        }
        MediaItem newItem = jsonToMediaItem(trackObj);
        withController(controller -> {
            int curIdx = controller.getCurrentMediaItemIndex();
            int insertPos = curIdx != C.INDEX_UNSET ? Math.min(controller.getMediaItemCount(), curIdx + 1) : 0;

            for (int i = controller.getMediaItemCount() - 1; i >= insertPos; i--) {
                if (controller.getMediaItemAt(i).mediaId.equals(newItem.mediaId)) {
                    controller.removeMediaItem(i);
                }
            }
            controller.addMediaItem(Math.min(insertPos, controller.getMediaItemCount()), newItem);
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void removeQueueItem(PluginCall call) {
        Integer idx = call.getInt("index");
        if (idx == null) {
            call.reject("index required");
            return;
        }
        withController(controller -> {
            int curIdx = controller.getCurrentMediaItemIndex();
            if (idx >= 0 && idx < controller.getMediaItemCount() && idx != curIdx) {
                controller.removeMediaItem(idx);
            }
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void jumpToIndex(PluginCall call) {
        Integer idx = call.getInt("index");
        if (idx == null) {
            call.reject("index required");
            return;
        }
        mainHandler.post(this::maybeRequestNotificationPermission);
        withController(controller -> {
            if (idx >= 0 && idx < controller.getMediaItemCount()) {
                controller.seekToDefaultPosition(idx);
                controller.prepare();
                controller.play();
            }
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        mainHandler.post(this::maybeRequestNotificationPermission);
        withController(controller -> {
            if (controller.getPlaybackState() == Player.STATE_IDLE) {
                controller.prepare();
            }
            controller.play();
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        withController(controller -> {
            controller.pause();
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void seekTo(PluginCall call) {
        double sec = call.getDouble("seconds", 0.0);
        withController(controller -> {
            controller.seekTo(Math.max(0L, Math.round(sec * 1000.0)));
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void next(PluginCall call) {
        withController(controller -> {
            boolean moved = false;
            if (controller.hasNextMediaItem()) {
                controller.seekToNextMediaItem();
                if (controller.getPlaybackState() == Player.STATE_IDLE) {
                    controller.prepare();
                }
                controller.play();
                moved = true;
            } else if (controller.getRepeatMode() == Player.REPEAT_MODE_ALL && controller.getMediaItemCount() > 0) {
                controller.seekToDefaultPosition(0);
                if (controller.getPlaybackState() == Player.STATE_IDLE) {
                    controller.prepare();
                }
                controller.play();
                moved = true;
            }
            JSObject snap = buildSnapshot(controller);
            snap.put("advanced", moved);
            call.resolve(snap);
        });
    }

    @PluginMethod
    public void previous(PluginCall call) {
        withController(controller -> {
            boolean canHandleNatively = controller.getMediaItemCount() > 0 &&
                    (controller.getCurrentPosition() > controller.getMaxSeekToPreviousPosition()
                            || controller.hasPreviousMediaItem());
            if (canHandleNatively) {
                controller.seekToPrevious();
                if (controller.getPlaybackState() == Player.STATE_IDLE) {
                    controller.prepare();
                }
                controller.play();
            }
            JSObject snap = buildSnapshot(controller);
            snap.put("advanced", canHandleNatively);
            call.resolve(snap);
        });
    }

    @PluginMethod
    public void setShuffle(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        withController(controller -> {
            controller.setShuffleModeEnabled(enabled);
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void setRepeatMode(PluginCall call) {
        String mode = call.getString("mode", "off");
        withController(controller -> {
            controller.setRepeatMode(parseRepeatMode(mode));
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void setPlaybackRate(PluginCall call) {
        float rate = call.getDouble("rate", 1.0).floatValue();
        withController(controller -> {
            controller.setPlaybackSpeed(rate > 0 ? rate : 1.0f);
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        float volume = call.getDouble("volume", 1.0).floatValue();
        withController(controller -> {
            controller.setVolume(Math.max(0.0f, Math.min(1.0f, volume)));
            call.resolve(buildSnapshot(controller));
        });
    }

    @PluginMethod
    public void setAudioEffects(PluginCall call) {
        boolean eqEnabled = Boolean.TRUE.equals(call.getBoolean("eqEnabled", false));
        int bassBoost = Math.max(0, Math.min(100, call.getInt("bassBoost", 0)));
        boolean loudnessNorm = Boolean.TRUE.equals(call.getBoolean("loudnessNorm", false));

        float[] bands = new float[]{0f, 0f, 0f, 0f, 0f};
        JSArray bandsArray = call.getArray("bands");
        if (bandsArray != null) {
            for (int i = 0; i < Math.min(5, bandsArray.length()); i++) {
                try {
                    double v = bandsArray.getDouble(i);
                    bands[i] = (float) Math.max(-12.0, Math.min(12.0, v));
                } catch (JSONException e) {
                    bands[i] = 0f;
                }
            }
        }

        Bundle fxArgs = new Bundle();
        fxArgs.putBoolean("eqEnabled", eqEnabled);
        fxArgs.putInt("bassBoost", bassBoost);
        fxArgs.putBoolean("loudnessNorm", loudnessNorm);
        fxArgs.putFloatArray("bands", bands);

        withController(controller -> {
            controller.sendCustomCommand(
                    new SessionCommand(AurexPlaybackService.CMD_SET_AUDIO_FX, Bundle.EMPTY),
                    fxArgs
            );
            call.resolve();
        });
    }

    @PluginMethod
    public void getState(PluginCall call) {
        withController(controller -> call.resolve(buildSnapshot(controller)));
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        mainHandler.post(this::maybeRequestNotificationPermission);
        call.resolve();
    }

    @PluginMethod
    public void startVoiceInput(PluginCall call) {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "hi-IN");
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak a song name on AUREX...");
        try {
            startActivityForResult(call, intent, "handleVoiceResult");
        } catch (ActivityNotFoundException e) {
            call.reject("Voice input service not available on this device");
        }
    }

    @ActivityCallback
    private void handleVoiceResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            JSObject ret = new JSObject();
            ret.put("text", (matches != null && !matches.isEmpty()) ? matches.get(0) : "");
            call.resolve(ret);
        } else {
            JSObject ret = new JSObject();
            ret.put("text", "");
            call.resolve(ret);
        }
    }
}
