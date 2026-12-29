package dev.tinyasr;

import com.facebook.react.bridge.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

final class TinyASRModule extends NativeTinyASRSpec {
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final AtomicBoolean busy = new AtomicBoolean();
  private long handle;
  TinyASRModule(ReactApplicationContext context) { super(context); }

  private static native long createEngine();
  private static native byte[] decode(long handle, byte[] model, byte[] vad, byte[] lang, byte[] pcm);
  private static native void destroyEngine(long handle);

  private void clear() {
    if (handle != 0) destroyEngine(handle);
    handle = 0;
  }
  private synchronized void submit(Promise promise, Callable<Object> task) {
    if (worker.isShutdown() || !busy.compareAndSet(false, true)) {
      promise.reject("E_BUSY", "Unavailable"); return;
    }
    worker.execute(() -> {
      Object result;
      try { result = task.call(); }
      catch (Exception | LinkageError e) {
        busy.set(false); promise.reject("E_ASR", e); return;
      }
      busy.set(false);
      promise.resolve(result);
    });
  }
  private static byte[] utf(String s) { return s.getBytes(StandardCharsets.UTF_8); }
  @Override public void transcribe(String model, String vad, String language, String pcm, Promise promise) {
    submit(promise, () -> {
      if (handle == 0) {
        System.loadLibrary("rntinyasr");
        handle = createEngine();
      }
      return new String(decode(handle, utf(model), utf(vad), utf(language), utf(pcm)), StandardCharsets.UTF_8);
    });
  }
  @Override public void unload(Promise promise) {
    submit(promise, () -> { clear(); return true; });
  }
  @Override public synchronized void invalidate() {
    if (!worker.isShutdown()) { worker.execute(this::clear); worker.shutdown(); }
    super.invalidate();
  }
}
