package dev.tinyasr;

import com.facebook.react.bridge.*;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

final class TinyASRModule extends NativeTinyASRSpec {
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final AtomicBoolean busy = new AtomicBoolean();
  private final ReactApplicationContext context;
  // Written on the worker under the lock, so that other threads never use a freed engine.
  private long handle;
  // Under the lock: the last ones, for a cancel that comes before the engine exists. See CancelledIds in Engine.hpp.
  private final ArrayDeque<Integer> cancelled = new ArrayDeque<>();
  private Microphone microphone; // of the running listen(); worker only
  private boolean loaded;        // the library; worker only
  private volatile int session;  // the live session that occupies the engine between calls; 0: none
  TinyASRModule(ReactApplicationContext context) { super(context); this.context = context; }

  // See android/bridge.cpp for the thread of each.
  private static native long createEngine();
  private static native void destroyEngine(long handle);
  private static native void stopEngine(long handle);
  private static native void cancelJob(long handle, int job);
  private static native String state(long handle);
  private static native void endCapture(long handle, int job, boolean stopped, boolean background);
  private static native void capture(long handle, short[] pcm, int count);
  private static native int live(long handle);
  private static native void discard(long handle);
  private static native void forget(long handle, byte[] model);
  private static native void load(long handle, int job, byte[] model, byte[] vad);
  private native byte[] decode(long handle, int job, byte[] model, byte[] vad, byte[] lang, byte[] terms,
                               byte[] paragraphs, byte[] detector, byte[] pcm, boolean stream);
  private static native void openFile(long handle, int job, byte[] model, byte[] vad, byte[] lang, byte[] terms,
                                      byte[] paragraphs, byte[] detector, double seconds);
  private static native double feed(long handle, ByteBuffer pcm, int offset, int size, int rate, int channels);
  private static native byte[] news(long handle);
  private static native byte[] closeFile(long handle);
  private static native void begin(long handle, int job, byte[] model, byte[] vad, byte[] lang, byte[] terms,
                                   byte[] paragraphs, byte[] detector, boolean lowPower, boolean microphone);
  private static native byte[] detect(long handle, int job, byte[] detector, byte[] vad, byte[] languages, byte[] pcm);
  private static native void openDetection(long handle, int job, byte[] detector, byte[] vad, byte[] languages);
  private static native boolean wants(long handle);
  private static native byte[] closeDetection(long handle);
  private static native byte[] push(long handle, int job, byte[] base64);
  private static native byte[] finish(long handle, int job);
  private native byte[] listen(long handle, int job, boolean autoStop);

  // Called by the native decode() and listen(), on the worker.
  private void onProgress(int job, double progress, double duration) {
    tell(job, "progress", progress, duration, "[]");
  }
  private void onBatches(int job, byte[] batches) { tell(job, "words", 0, 0, text(batches)); }
  private void onCaptureClosed() { microphone.close(); }
  private void tell(int job, String type, double progress, double duration, String batches) {
    if (worker.isShutdown()) return;
    WritableMap event = Arguments.createMap();
    event.putInt("id", job);
    event.putString("type", type);
    event.putDouble("progress", progress);
    event.putDouble("duration", duration);
    event.putString("batches", batches);
    emitOnEvent(event);
  }

  private long engine() {
    // Outside the lock: modelState() is called by JavaScript, which must not wait for the library.
    if (!loaded) System.loadLibrary("rntinyasr");
    loaded = true;
    return createdEngine();
  }
  private synchronized long createdEngine() {
    if (worker.isShutdown()) throw new IllegalStateException("E_CANCELLED");
    if (handle == 0) {
      handle = createEngine();
      for (int job : cancelled) cancelJob(handle, job);
    }
    return handle;
  }
  // Freed outside the lock: invalidate() must not wait for a model to be freed.
  private void clear() {
    long old;
    synchronized (this) {
      old = handle;
      handle = 0;
    }
    if (old != 0) destroyEngine(old);
  }
  // One piece of work at a time; a live session keeps others out between its calls too.
  private void submit(int job, Promise promise, Callable<Object> task) {
    // Answered without the lock, which the worker takes to create or drop the engine.
    if (busy.get() && !worker.isShutdown()) { promise.reject("E_BUSY", "Busy"); return; }
    enqueue(job, promise, task);
  }
  private synchronized void enqueue(int job, Promise promise, Callable<Object> task) {
    if (worker.isShutdown()) { promise.reject("E_ASR", "E_CANCELLED"); return; }
    if (!busy.compareAndSet(false, true)) { promise.reject("E_BUSY", "Busy"); return; }
    int live = session;
    if (live != 0 && live != job) {
      busy.set(false);
      promise.reject("E_BUSY", "Busy");
      return;
    }
    try {
      worker.execute(() -> {
        Object result;
        try { result = task.call(); }
        catch (Throwable e) {
          // Also what Java failed between two native calls: a decoder, a microphone.
          if (handle != 0) discard(handle);
          session = 0;
          fail(promise, e);
          return;
        }
        session = handle != 0 ? live(handle) : 0;
        busy.set(false);
        promise.resolve(result);
      });
    } catch (Throwable e) { fail(promise, e); } // the worker thread could not start
  }
  private void fail(Promise promise, Throwable e) {
    busy.set(false);
    promise.reject("E_ASR", e.getMessage(), e);
  }
  private static byte[] utf(String s) { return s.getBytes(StandardCharsets.UTF_8); }
  private static String text(byte[] s) { return new String(s, StandardCharsets.UTF_8); }

  @Override public String modelState() {
    synchronized (this) { return handle != 0 ? state(handle) : "unloaded"; }
  }
  @Override public void load(double id, String model, String vad, Promise promise) {
    int job = (int) id;
    submit(job, promise, () -> { load(engine(), job, utf(model), utf(vad)); return true; });
  }
  @Override public void unload(Promise promise) {
    submit(0, promise, () -> { clear(); return true; });
  }
  @Override public void transcribe(String model, String vad, String language, String terms, String paragraphs,
                                   String detector, String path, double id, boolean decode, boolean stream,
                                   Promise promise) {
    int job = (int) id;
    submit(job, promise, () -> {
      long engine = engine();
      if (!decode) return text(decode(engine, job, utf(model), utf(vad), utf(language), utf(terms), utf(paragraphs),
          utf(detector), utf(path), stream));
      double[] duration = {0};
      AudioDecoder.decode(context, path, new AudioDecoder.Sink() {
        double told = -1;
        void tell(double share) {
          if (share - told >= 0.01) onProgress(job, told = share, duration[0]);
        }
        @Override public void open(double seconds) {
          duration[0] = seconds;
          openFile(engine, job, utf(model), utf(vad), utf(language), utf(terms), utf(paragraphs),
              utf(detector), seconds);
          tell(0);
        }
        @Override public boolean accept(ByteBuffer pcm, int offset, int size, int rate, int channels) {
          double share = feed(engine, pcm, offset, size, rate, channels);
          byte[] words = stream ? news(engine) : null;
          if (words != null) onBatches(job, words);
          tell(share);
          return true;
        }
      });
      String words = text(closeFile(engine));
      onProgress(job, 1, duration[0]);
      return words;
    });
  }
  @Override public void detect(double id, String detector, String vad, String languages, String path, boolean decode,
                               Promise promise) {
    int job = (int) id;
    submit(job, promise, () -> {
      long engine = engine();
      if (!decode) return text(detect(engine, job, utf(detector), utf(vad), utf(languages), utf(path)));
      AudioDecoder.decode(context, path, new AudioDecoder.Sink() {
        @Override public void open(double seconds) {
          openDetection(engine, job, utf(detector), utf(vad), utf(languages));
        }
        @Override public boolean accept(ByteBuffer pcm, int offset, int size, int rate, int channels) {
          feed(engine, pcm, offset, size, rate, channels);
          return wants(engine);
        }
      });
      return text(closeDetection(engine));
    });
  }
  @Override public void begin(double id, String model, String vad, String language, String terms, String paragraphs,
                              String detector, boolean lowPower, Promise promise) {
    int job = (int) id;
    submit(job, promise, () -> {
      begin(engine(), job, utf(model), utf(vad), utf(language), utf(terms), utf(paragraphs), utf(detector),
          lowPower, false);
      return true;
    });
  }
  @Override public void push(double id, String pcm, Promise promise) {
    int job = (int) id;
    submit(job, promise, () -> text(push(engine(), job, utf(pcm))));
  }
  @Override public void finish(double id, Promise promise) {
    int job = (int) id;
    submit(job, promise, () -> text(finish(engine(), job)));
  }
  @Override public void listen(double id, String model, String vad, String language, String terms, String paragraphs,
                               String detector, boolean lowPower, boolean autoStop, Promise promise) {
    int job = (int) id;
    submit(job, promise, () -> {
      Microphone.authorize(context);
      long engine = engine();
      // Before the model loads, so that it sees the app leave the screen meanwhile.
      try (Microphone mic = new Microphone(context, new Microphone.Listener() {
        @Override public void samples(short[] pcm, int count) { capture(engine, pcm, count); }
        @Override public void ended(boolean background) { endCapture(job, false, background); }
      })) {
        microphone = mic;
        begin(engine, job, utf(model), utf(vad), utf(language), utf(terms), utf(paragraphs), utf(detector),
            lowPower, true);
        mic.start();
        tell(job, "started", 0, 0, "[]");
        return text(listen(engine, job, autoStop));
      } finally {
        microphone = null;
      }
    });
  }
  private synchronized void endCapture(int job, boolean stopped, boolean background) {
    if (handle != 0) endCapture(handle, job, stopped, background);
  }
  @Override public void stopListening(double id, Promise promise) {
    endCapture((int) id, true, false);
    promise.resolve(true);
  }
  private File models() { return new File(context.getNoBackupFilesDir(), "tinyasr"); }
  // Beside the worker. Under the lock, so that invalidate() sees every download that has begun.
  @Override public synchronized void download(double id, String url, String file, String sha256, double size,
                                              Promise promise) {
    if (worker.isShutdown()) { promise.reject("E_ASR", "E_CANCELLED"); return; }
    int job = (int) id;
    ModelStore.download(models(), this, job, url, file, sha256, size, new ModelStore.Listener() {
      @Override public void progress(double share) { tell(job, "progress", share, 0, "[]"); }
      @Override public void done(String path, String error) {
        if (error == null) promise.resolve(path); else promise.reject("E_ASR", error);
      }
    });
  }
  @Override public void downloaded(String file, Promise promise) {
    try { promise.resolve(ModelStore.path(models(), file)); }
    catch (Exception e) { promise.reject("E_ASR", e.getMessage(), e); }
  }
  @Override public void deleteDownloaded(String file, Promise promise) {
    submit(0, promise, () -> {
      String path = ModelStore.delete(models(), file);
      if (handle != 0) forget(handle, utf(path));
      return true;
    });
  }
  // Never busy. Settles when nothing of the work is left.
  @Override public void cancel(double id, Promise promise) {
    int job = (int) id;
    if (ModelStore.cancel(this, job)) { promise.resolve(true); return; }
    synchronized (this) {
      if (cancelled.size() == 64) cancelled.remove();
      cancelled.add(job);
      if (handle != 0) cancelJob(handle, job);
      if (!worker.isShutdown()) {
        try {
          worker.execute(() -> {
            if (session == job) {
              discard(handle);
              session = 0;
            }
            promise.resolve(true);
          });
          return;
        } catch (Throwable e) { /* the worker thread could not start: there is no work */ }
      }
    }
    promise.resolve(true);
  }
  @Override public synchronized void invalidate() {
    try {
      if (handle != 0 && !worker.isShutdown()) {
        stopEngine(handle);
        worker.execute(this::clear);
      }
    } finally {
      worker.shutdown();
      ModelStore.cancelAll(this);
      super.invalidate();
    }
  }
}
