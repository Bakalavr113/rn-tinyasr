package dev.tinyasr;

import com.facebook.react.bridge.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

// The same cases as in tests/modules/ios/main.mm: both platforms must answer alike.
public class ModuleTest {
  static final String WORDS =
    "[[{\"type\":\"commit\",\"words\":[{\"text\":\"Привіт 🙂\",\"start\":0,\"end\":1}]}]]";

  static native int models(); // in fake.cpp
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
  static void cases() throws Exception {
    TinyASRModule m = module();
    expect(WORDS, run(m, "short.pcm"));
    expect("E_ASR | E_SESSION no such language", run(m, "model", "de", "short.pcm"));
    expect("E_ASR | E_PCM", run(m, "missing.pcm"));
    expect("E_ASR | E_MODEL bad model", run(m, "bad", "uk", "short.pcm"));
    expect("true", unload(m));
    expectNoModel();

    // Calls made while a model is being freed answer at once.
    expect(WORDS, run(m, "slow", "uk", "short.pcm"));
    Result freeing = unload(m);
    Thread.sleep(200);
    long start = System.nanoTime();
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    if (System.nanoTime() - start > 500_000_000L) throw new AssertionError("the caller waited for the worker");
    expect("true", freeing);
    expect(WORDS, run(m, "short.pcm"));

    Result work = run(m, "long.pcm");
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    expect("E_BUSY | Busy", unload(m));
    Thread.sleep(100);
    m.invalidate();
    expect("E_ASR | E_CANCELLED", run(m, "short.pcm"));
    expect("E_ASR | E_CANCELLED", unload(m));
    expect("E_ASR | E_CANCELLED", work);
    m.invalidate();
    expectNoModel();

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
    Thread.sleep(50);
    for (Result r : results) if (r.settled.get() != 1) throw new AssertionError("settled " + r.settled + " times");
    System.out.println("android module: all cases ran");
  }
}
