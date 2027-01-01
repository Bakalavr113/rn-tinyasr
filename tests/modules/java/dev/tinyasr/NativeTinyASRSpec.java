package dev.tinyasr;

import com.facebook.react.bridge.*;
import java.util.concurrent.LinkedBlockingQueue;

// Stands in for the class Codegen makes from src/NativeTinyASR.ts.
abstract class NativeTinyASRSpec {
  // The events of every module, as "id type progress batches".
  static final LinkedBlockingQueue<String> events = new LinkedBlockingQueue<>();
  static volatile double lastDuration;
  int invalidated;
  NativeTinyASRSpec(ReactApplicationContext context) {}
  protected final void emitOnEvent(ReadableMap e) {
    lastDuration = (Double) e.get("duration");
    events.add(e.get("id") + " " + e.get("type") + " " + e.get("progress") + " " + e.get("batches"));
  }
  public abstract String modelState();
  public abstract void load(double id, String model, String vad, Promise promise);
  public abstract void unload(Promise promise);
  public abstract void transcribe(String model, String vad, String language, String terms, String paragraphs, String detector, String path, double id,
    boolean decode, boolean stream, Promise promise);
  public abstract void detect(double id, String detector, String vad, String languages, String path, boolean decode, Promise promise);
  public abstract void begin(double id, String model, String vad, String language, String terms, String paragraphs,
    String detector, boolean lowPower, Promise promise);
  public abstract void push(double id, String pcm, Promise promise);
  public abstract void finish(double id, Promise promise);
  public abstract void listen(double id, String model, String vad, String language, String terms, String paragraphs,
    String detector, boolean lowPower, boolean autoStop, Promise promise);
  public abstract void stopListening(double id, Promise promise);
  public abstract void cancel(double id, Promise promise);
  public abstract void download(double id, String url, String file, String sha256, double size, Promise promise);
  public abstract void downloaded(String file, Promise promise);
  public abstract void deleteDownloaded(String file, Promise promise);
  public void invalidate() { invalidated++; }
}
