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
  private synchronized void clear() {
    if (handle != 0) destroyEngine(handle);
    handle = 0;
  }
  private synchronized void submit(Promise promise, Callable<Object> task) {
    if (worker.isShutdown()) { promise.reject("E_ASR", "E_CANCELLED"); return; }
    if (!busy.compareAndSet(false, true)) { promise.reject("E_BUSY", "Busy"); return; }
    worker.execute(() -> {
      Object result;
      try { result = task.call(); }
      catch (Throwable e) {
        busy.set(false); promise.reject("E_ASR", e.getMessage(), e); return;
      }
      busy.set(false);
      promise.resolve(result);
    });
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
    if (!worker.isShutdown()) {
      if (handle != 0) stopEngine(handle);
      worker.execute(this::clear);
      worker.shutdown();
    }
    super.invalidate();
  }
}
