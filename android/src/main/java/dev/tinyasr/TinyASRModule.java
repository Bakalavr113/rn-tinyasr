package dev.tinyasr;

import com.facebook.react.bridge.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

final class TinyASRModule extends NativeTinyASRSpec {
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final AtomicBoolean busy = new AtomicBoolean();
  // Written on the worker under the lock, so that invalidate() never stops a freed engine.
  private long handle;
  TinyASRModule(ReactApplicationContext context) { super(context); }

  private static native long createEngine();
  private static native byte[] decode(long handle, byte[] model, byte[] vad, byte[] lang, byte[] pcm);
  private static native void stopEngine(long handle);
  private static native void destroyEngine(long handle);

  private synchronized long engine() {
    if (worker.isShutdown()) throw new IllegalStateException("E_CANCELLED");
    if (handle == 0) {
      System.loadLibrary("rntinyasr");
      handle = createEngine();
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
  private void submit(Promise promise, Callable<Object> task) {
    // Answered without the lock: the worker holds it while it loads the library.
    if (busy.get() && !worker.isShutdown()) { promise.reject("E_BUSY", "Busy"); return; }
    enqueue(promise, task);
  }
  private synchronized void enqueue(Promise promise, Callable<Object> task) {
    if (worker.isShutdown()) { promise.reject("E_ASR", "E_CANCELLED"); return; }
    if (!busy.compareAndSet(false, true)) { promise.reject("E_BUSY", "Busy"); return; }
    try {
      worker.execute(() -> {
        Object result;
        try { result = task.call(); }
        catch (Throwable e) { fail(promise, e); return; }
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
  @Override public void transcribe(String model, String vad, String language, String pcm, Promise promise) {
    submit(promise, () ->
      new String(decode(engine(), utf(model), utf(vad), utf(language), utf(pcm)), StandardCharsets.UTF_8));
  }
  @Override public void unload(Promise promise) {
    submit(promise, () -> { clear(); return true; });
  }
  @Override public synchronized void invalidate() {
    try {
      if (handle != 0 && !worker.isShutdown()) {
        stopEngine(handle);
        worker.execute(this::clear);
      }
    } finally {
      worker.shutdown();
      super.invalidate();
    }
  }
}
