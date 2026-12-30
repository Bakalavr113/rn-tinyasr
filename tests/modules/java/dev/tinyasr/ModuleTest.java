package dev.tinyasr;

import com.facebook.react.bridge.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

// The same cases as in tests/modules/ios/main.mm: both platforms must answer alike.
public class ModuleTest {
  static final String WORDS =
    "[[{\"type\":\"commit\",\"words\":[{\"text\":\"Привіт 🙂\",\"start\":0,\"end\":1}]}]]";

  static final String NO_LANGUAGE = "E_ASR | E_SESSION no such language, only: uk, no-Bokmål 🙂";
  static final int LOAD = 1, PUSH = 2, NEXT = 3, FINISH = 4, FREE = 5;

  // In fake.cpp. hold() stops the next engine call of that kind, held() waits for it, go() ends it.
  static native void hold(int point);
  static native boolean held();
  static native void go();
  static native int models();
  static native int loads();
  static native int pushes();
  static final java.util.List<Result> results = new java.util.ArrayList<>();

  static class Result implements Promise {
    final CompletableFuture<String> value = new CompletableFuture<>();
    final AtomicInteger settled = new AtomicInteger();
    Result() { results.add(this); }
    private void settle(String s) { settled.incrementAndGet(); value.complete(s); }
    public void resolve(Object v) { settle(String.valueOf(v)); }
    public void reject(String code, String message) { settle(code + " | " + message); }
    public void reject(String code, String message, Throwable error) { reject(code, message); }
    String get() throws Exception { return value.get(8, TimeUnit.SECONDS); }
  }
  static TinyASRModule module() { return new TinyASRModule(new ReactApplicationContext()); }
  static Result run(TinyASRModule m, String model, String language, String pcm) {
    Result r = new Result(); m.transcribe(model, "vad", language, pcm, r); return r;
  }
  static void waitUntilHeld() { if (!held()) throw new AssertionError("the engine was not called"); }
  static Result run(TinyASRModule m, String pcm) { return run(m, "model", "uk", pcm); }
  static Result unload(TinyASRModule m) { Result r = new Result(); m.unload(r); return r; }
  static void expect(String expected, Result r) throws Exception {
    String got = r.get();
    if (!expected.equals(got)) throw new AssertionError("expected " + expected + ", got " + got);
    if (r.settled.get() != 1) throw new AssertionError("settled " + r.settled + " times");
  }
  static void expectNoModel() throws Exception {
    for (int i = 0; i < 200 && models() != 0; i++) Thread.sleep(10);
    if (models() != 0) throw new AssertionError("a model was left in memory");
  }
  static void useWorker(TinyASRModule m, ThreadFactory threads) throws Exception {
    var field = TinyASRModule.class.getDeclaredField("worker");
    field.setAccessible(true);
    ((ExecutorService) field.get(m)).shutdown();
    field.set(m, Executors.newSingleThreadExecutor(threads));
  }

  public static void main(String[] args) {
    // A failed case leaves worker threads behind, which would keep Java running.
    try { cases(); } catch (Throwable e) { e.printStackTrace(); System.exit(1); }
  }
  // The old module is stopped inside an engine call while a new one already recognizes.
  static void reloadsWhileTheEngineRuns() throws Exception {
    for (int point : new int[] {LOAD, PUSH, NEXT, FINISH}) {
      TinyASRModule old = module(), next = module();
      hold(point);
      Result cut = run(old, "old", "uk", point == FINISH ? "short.pcm" : "long.pcm");
      waitUntilHeld();
      int before = pushes();
      old.invalidate();
      expect(WORDS, run(next, "new", "uk", "short.pcm"));
      if (cut.settled.get() != 0) throw new AssertionError("settled during an engine call");
      go();
      expect("E_ASR | E_CANCELLED", cut);
      // One push belongs to the new module; the old one may complete the push it was held in.
      if (pushes() > before + 2) throw new AssertionError("the work went on after invalidate()");
      expect(WORDS, run(next, "new", "uk", "short.pcm"));
      next.invalidate();
      expectNoModel();
    }
  }
  static void reloadsWhileAModelIsFreed() throws Exception {
    TinyASRModule old = module(), next = module();
    expect(WORDS, run(old, "old", "uk", "short.pcm"));
    hold(FREE);
    Result freeing = unload(old);
    waitUntilHeld();
    old.invalidate(); // must not wait for the worker
    expect(WORDS, run(next, "new", "uk", "short.pcm"));
    if (freeing.settled.get() != 0) throw new AssertionError("settled before the model was freed");
    go();
    expect("true", freeing);
    next.invalidate();
    expectNoModel();
  }
  static void reloadsBeforeTheWorkStarts() throws Exception {
    for (boolean transcribe : new boolean[] {true, false}) {
      TinyASRModule m = module();
      CountDownLatch start = new CountDownLatch(1);
      useWorker(m, r -> new Thread(() -> {
        try { start.await(); } catch (InterruptedException e) { return; }
        r.run();
      }));
      int before = loads();
      Result r = transcribe ? run(m, "short.pcm") : unload(m);
      m.invalidate();
      start.countDown();
      expect(transcribe ? "E_ASR | E_CANCELLED" : "true", r);
      if (loads() != before) throw new AssertionError("a model was loaded for nobody");
    }
  }
  static void cases() throws Exception {
    TinyASRModule m = module();
    expect(WORDS, run(m, "short.pcm"));
    expect(NO_LANGUAGE, run(m, "model", "de", "short.pcm"));
    expect(WORDS, run(m, "model", "no-Bokmål", "short.pcm"));
    expect("E_ASR | E_PCM", run(m, "missing.pcm"));
    for (String pipe : new String[] {"pipe", "pipe link"}) {
      expect("E_ASR | E_PCM", run(m, pipe));
      expect(WORDS, run(m, "short.pcm"));
      expect("E_ASR | E_MODEL model file: not a regular file", run(m, pipe, "uk", "short.pcm"));
      expect(WORDS, run(m, "short.pcm"));
    }
    expect(WORDS, run(m, "запис 🙂.pcm"));
    expect("E_ASR | E_MODEL bad model", run(m, "bad", "uk", "short.pcm"));
    expect("true", unload(m));
    expectNoModel();

    // Calls made while a model is being freed answer at once.
    expect(WORDS, run(m, "short.pcm"));
    hold(FREE);
    Result freeing = unload(m);
    waitUntilHeld();
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    expect("E_BUSY | Busy", unload(m));
    go();
    expect("true", freeing);
    expect(WORDS, run(m, "short.pcm"));

    int before = pushes();
    hold(PUSH);
    Result work = run(m, "long.pcm");
    waitUntilHeld();
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    expect("E_BUSY | Busy", unload(m));
    m.invalidate();
    expect("E_ASR | E_CANCELLED", run(m, "short.pcm"));
    expect("E_ASR | E_CANCELLED", unload(m));
    go();
    expect("E_ASR | E_CANCELLED", work);
    if (pushes() != before + 1) throw new AssertionError("the work went on after invalidate()");
    m.invalidate();
    expectNoModel();

    reloadsWhileTheEngineRuns();
    reloadsWhileAModelIsFreed();
    reloadsBeforeTheWorkStarts();

    // The worker thread cannot start: the promise settles and the next call works.
    TinyASRModule starved = module();
    AtomicInteger made = new AtomicInteger();
    useWorker(starved, r -> {
      if (made.getAndIncrement() == 0) throw new OutOfMemoryError("no thread");
      return new Thread(r);
    });
    expect("E_ASR | no thread", run(starved, "short.pcm"));
    expect(WORDS, run(starved, "short.pcm"));
    starved.invalidate();
    if (starved.invalidated != 1) throw new AssertionError("super.invalidate() was skipped");
    expectNoModel();

    for (int i = 0; i < 100; i++) {
      TinyASRModule quick = module();
      Result a = run(quick, "bad", "uk", "short.pcm"), b = unload(quick);
      if (i % 3 == 0) Thread.sleep(1);
      quick.invalidate();
      a.get(); b.get();
      if (a.settled.get() != 1 || b.settled.get() != 1) throw new AssertionError("reload " + i);
    }
    expectNoModel();
    for (Result r : results) if (r.settled.get() != 1) throw new AssertionError("settled " + r.settled + " times");
    System.out.println("android module: all cases ran");
  }
}
