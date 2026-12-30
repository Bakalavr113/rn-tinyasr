package dev.tinyasr;

import com.facebook.react.bridge.*;

// Stands in for the class Codegen makes from src/NativeTinyASR.ts.
abstract class NativeTinyASRSpec {
  int invalidated;
  NativeTinyASRSpec(ReactApplicationContext context) {}
  public abstract void transcribe(String model, String vad, String language, String pcm, Promise promise);
  public abstract void unload(Promise promise);
  public void invalidate() { invalidated++; }
}
