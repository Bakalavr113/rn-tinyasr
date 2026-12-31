package dev.tinyasr;

import com.facebook.react.bridge.ReactApplicationContext;

// Stands in for the microphone of Android: the test speaks.
final class Microphone implements AutoCloseable {
  interface Listener {
    void samples(short[] pcm, int count);
    void ended(boolean background);
  }
  static volatile Listener speaker;
  static volatile int prepared, open, pushesAtClose;
  static volatile String refuse;
  static volatile boolean broken;
  static void authorize(ReactApplicationContext context) { if (refuse != null) throw new IllegalStateException(refuse); }
  private final Listener listener;
  private boolean closed, on;
  Microphone(ReactApplicationContext context, Listener listener) {
    this.listener = listener;
    prepared++;
  }
  void start() {
    if (broken) throw new IllegalStateException("E_MICROPHONE");
    on = true;
    open++;
    speaker = listener;
  }
  @Override public void close() {
    if (!closed) prepared--;
    if (on) { open--; pushesAtClose = ModuleTest.pushes(); }
    closed = true;
    on = false;
  }
}
