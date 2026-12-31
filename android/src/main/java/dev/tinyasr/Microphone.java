package dev.tinyasr;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.Application;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Bundle;

// The microphone as mono 16 kHz PCM16, from start() to close(). Android converts the hardware format and follows
// changes of the route. From the constructor on it notices when the app leaves the screen.
final class Microphone implements AutoCloseable {
  interface Listener {
    void samples(short[] pcm, int count); // on the thread of the microphone
    void ended(boolean background);       // on any thread: a call or another app, or the app left the screen
  }
  private static final int RATE = 16000;
  private final Listener listener;
  private final AudioManager audio;
  private final Application app;
  private AudioRecord record;
  private Thread thread;
  private volatile boolean running, background;
  private int visible = 1; // activities; main thread only
  private final AudioManager.OnAudioFocusChangeListener focus =
      change -> { if (change < 0) end(false); };
  private final Application.ActivityLifecycleCallbacks activities = new Application.ActivityLifecycleCallbacks() {
    @Override public void onActivityStopped(Activity a) {
      if (--visible > 0 || a.isChangingConfigurations()) return;
      background = true;
      end(true);
    }
    @Override public void onActivityCreated(Activity a, Bundle b) {}
    @Override public void onActivityStarted(Activity a) { visible++; }
    @Override public void onActivityResumed(Activity a) {}
    @Override public void onActivityPaused(Activity a) {}
    @Override public void onActivitySaveInstanceState(Activity a, Bundle b) {}
    @Override public void onActivityDestroyed(Activity a) {}
  };

  static void authorize(Context context) {
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
      throw new IllegalStateException("E_PERMISSION");
  }

  Microphone(Context context, Listener listener) {
    this.listener = listener;
    app = (Application) context.getApplicationContext();
    audio = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
    app.registerActivityLifecycleCallbacks(activities);
    // It may have left the screen before.
    ActivityManager.RunningAppProcessInfo now = new ActivityManager.RunningAppProcessInfo();
    ActivityManager.getMyMemoryState(now);
    if (now.importance != ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND &&
        now.importance != ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE) background = true;
  }
  @SuppressLint("MissingPermission") // see authorize()
  void start() {
    running = true;
    if (background) { listener.ended(true); return; }
    int least = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
    if (least <= 0) throw new IllegalStateException("E_MICROPHONE");
    record = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT, Math.max(least * 2, RATE)); // at least half a second
    try {
      if (record.getState() != AudioRecord.STATE_INITIALIZED ||
          audio.requestAudioFocus(focus, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
              != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw new IllegalStateException();
      record.startRecording();
      if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IllegalStateException();
      thread = new Thread(this::read, "tinyasr-microphone");
      thread.start();
    } catch (RuntimeException | OutOfMemoryError e) {
      close();
      throw new IllegalStateException("E_MICROPHONE");
    }
  }
  private void end(boolean background) { if (running) listener.ended(background); }
  private void read() {
    android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO);
    short[] block = new short[RATE / 10];
    while (running) {
      int n = record.read(block, 0, block.length);
      if (n > 0 && running) listener.samples(block, n);
      if (n < 0) { end(false); return; }
    }
  }
  // The listener gets no samples after this. May be called again.
  @Override public void close() {
    running = false;
    app.unregisterActivityLifecycleCallbacks(activities);
    if (record == null) return;
    audio.abandonAudioFocus(focus);
    try { record.stop(); } catch (IllegalStateException ignored) {} // ends a read that waits
    boolean interrupted = false;
    while (thread != null && thread.isAlive()) {
      try { thread.join(); } catch (InterruptedException e) { interrupted = true; }
    }
    if (interrupted) Thread.currentThread().interrupt();
    record.release();
    record = null;
  }
}
