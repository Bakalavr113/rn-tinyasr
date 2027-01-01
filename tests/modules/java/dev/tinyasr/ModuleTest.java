package dev.tinyasr;

import com.facebook.react.bridge.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

// The same cases as in tests/modules/ios/main.mm: both platforms must answer alike.
public class ModuleTest {
  static final String WORDS =
    "[[{\"type\":\"commit\",\"words\":[{\"text\":\"Привіт 🙂\",\"start\":0,\"end\":1}]}]]";

  static final String NO_LANGUAGE = "E_ASR | E_SESSION no such language, only: uk, no-Bokmål 🙂";
  static final int LOAD = 1, PUSH = 2, NEXT = 3, FINISH = 4, FREE = 5, HEAR = 6, DETECT = 7;

  // In fake.cpp. hold() stops the next engine call of that kind, held() waits for it, go() ends it.
  static native void hold(int point);
  static native boolean held();
  static native void go();
  static native int models();
  static native int loads();
  static native int pushes();
  static native int objects(); // models, files, sessions and detectors that are not freed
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
  static int lastId = 0;
  static String terms = "", paragraphs = "", detector = ""; // of the next calls
  static boolean lowPower = false, autoStop = false, stream = false;
  static Result run(TinyASRModule m, String model, String language, String path, boolean decode) {
    Result r = new Result(); m.transcribe(model, detector.isEmpty() ? "vad" : "voice", language, terms, paragraphs, detector, path, ++lastId, decode, stream, r); return r;
  }
  static Result run(TinyASRModule m, String model, String language, String pcm) {
    return run(m, model, language, pcm, false);
  }
  static Result load(TinyASRModule m, String model) {
    Result r = new Result(); m.load(++lastId, model, "vad", r); return r;
  }
  static Result begin(TinyASRModule m, int job, String language) {
    Result r = new Result(); m.begin(job, "model", detector.isEmpty() ? "vad" : "voice", language, terms, paragraphs, detector, lowPower, r); return r;
  }
  static Result begin(TinyASRModule m, int job) { return begin(m, job, "uk"); }
  static Result push(TinyASRModule m, int job, String pcm) { Result r = new Result(); m.push(job, pcm, r); return r; }
  static Result push(TinyASRModule m, int job) { return push(m, job, "AAA="); }
  static Result finish(TinyASRModule m, int job) { Result r = new Result(); m.finish(job, r); return r; }
  static Result listen(TinyASRModule m, int job) {
    Result r = new Result(); m.listen(job, "model", detector.isEmpty() ? "vad" : "voice", detector.isEmpty() ? "uk" : "", terms, paragraphs, detector, lowPower, autoStop, r); return r;
  }
  static Result stopListening(TinyASRModule m, int job) {
    Result r = new Result(); m.stopListening(job, r); return r;
  }
  static Result cancel(TinyASRModule m, int job) { Result r = new Result(); m.cancel(job, r); return r; }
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
  static void check(boolean ok, String why) { if (!ok) throw new AssertionError(why); }
  static void state(TinyASRModule m, String expected) { check(expected.equals(m.modelState()), expected); }
  static String event() throws Exception {
    String e = NativeTinyASRSpec.events.poll(8, TimeUnit.SECONDS);
    check(e != null, "an event is missing");
    return e;
  }
  static java.util.List<String> takeEvents() {
    var all = new java.util.ArrayList<String>();
    NativeTinyASRSpec.events.drainTo(all);
    return all;
  }
  static final String PARTIAL = "[{\"offset\":0.0000,\"events\":[{\"type\":\"partial\",\"open\":" +
    "[{\"text\":\"При\",\"start\":0,\"end\":1}],\"tail\":[]}]}]";
  static String last(int tenths) {
    return "[{\"offset\":0.0000,\"events\":[{\"type\":\"commit\",\"words\":[{\"text\":\"Привіт 🙂\",\"start\":0,\"end\":" +
      tenths + "}]}]}]";
  }
  static String ended(String reason, int tenths) {
    return "{\"reason\":\"" + reason + "\",\"batches\":" + last(tenths) + "}";
  }

  static void loadsAndTellsTheState() throws Exception {
    TinyASRModule m = module();
    state(m, "unloaded");
    hold(LOAD);
    Result loading = load(m, "model");
    waitUntilHeld();
    state(m, "loading");
    go();
    expect("true", loading);
    state(m, "ready");
    expect("E_ASR | E_MODEL bad model", load(m, "bad"));
    state(m, "unloaded");
    expect("true", load(m, "model"));
    expect("true", unload(m));
    state(m, "unloaded");
    m.invalidate();
    expectNoModel();
  }
  static void decodesFilesAndTellsTheProgress() throws Exception {
    TinyASRModule m = module();
    for (String path : new String[] {"long.wav", "long.pcm"}) {
      takeEvents();
      expect(WORDS, run(m, "model", "uk", path, path.endsWith("wav")));
      var seen = takeEvents();
      check(seen.size() > 50 && seen.size() <= 102, "not about a hundred steps");
      check(seen.get(0).equals(lastId + " progress 0.0 []"), "no start");
      check(NativeTinyASRSpec.lastDuration == 500, "another duration");
      check(seen.get(seen.size() - 1).equals(lastId + " progress 1.0 []"), "no end");
    }
    expect("E_ASR | E_PCM", run(m, "model", "uk", "missing.wav", true));
    expect("E_ASR | E_PCM", run(m, "model", "uk", "pipe", true));
    expect(NO_LANGUAGE, run(m, "model", "de", "long.wav", true));
    hold(PUSH);
    Result cut = run(m, "model", "uk", "long.wav", true);
    waitUntilHeld();
    Result gone = cancel(m, lastId);
    go();
    expect("E_ASR | E_CANCELLED", cut);
    expect("true", gone);
    expect(WORDS, run(m, "model", "uk", "long.wav", true));
    m.invalidate();
    expectNoModel();
  }
  static void cancelsOnlyTheNamedWork() throws Exception {
    TinyASRModule m = module();
    expect("true", cancel(m, 1000000)); // before there is an engine
    Result early = new Result();
    m.load(1000000, "model", "vad", early);
    expect("E_ASR | E_CANCELLED", early);
    for (int point : new int[] {LOAD, PUSH, NEXT, FINISH}) {
      hold(point);
      Result work = run(m, "long.pcm");
      waitUntilHeld();
      cancel(m, lastId - 1);
      check(work.settled.get() == 0, "settled during an engine call");
      Result gone = cancel(m, lastId);
      go();
      expect("E_ASR | E_CANCELLED", work);
      expect("true", gone);
      state(m, "ready"); // the model stays
    }
    int before = loads();
    Result work = run(m, "short.pcm");
    Result other = cancel(m, lastId - 1);
    expect(WORDS, work);
    expect("true", other);
    check(loads() == before, "the model was loaded again");
    m.invalidate();
    expect("true", cancel(m, 1));
    expectNoModel();
  }
  static void keepsASessionToItself() throws Exception {
    TinyASRModule m = module();
    expect(NO_LANGUAGE, begin(m, 500, "de"));
    expect("true", begin(m, 501));
    expect(PARTIAL, push(m, 501));
    expect("[]", push(m, 501));
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    expect("E_BUSY | Busy", unload(m));
    expect("E_BUSY | Busy", load(m, "model"));
    expect("E_BUSY | Busy", begin(m, 502));
    expect("E_BUSY | Busy", push(m, 502));
    expect("true", cancel(m, 502));
    expect("true", stopListening(m, 502));
    expect(last(0), finish(m, 501));
    expect("E_ASR | E_SESSION", push(m, 501));
    expect(WORDS, run(m, "short.pcm"));
    expect("true", begin(m, 503));
    expect("true", cancel(m, 503)); // between two calls
    expect(WORDS, run(m, "short.pcm"));
    expect("true", begin(m, 504));
    expect("E_ASR | E_PCM", push(m, 504, "?")); // a failure ends the session
    expect(WORDS, run(m, "short.pcm"));
    expect("true", begin(m, 505));
    hold(HEAR);
    Result cut = push(m, 505);
    waitUntilHeld();
    Result gone = cancel(m, 505);
    go();
    cut.get();
    expect("true", gone);
    expect("E_ASR | E_CANCELLED", push(m, 505));
    expect("true", begin(m, 506));
    m.invalidate();
    expect("E_ASR | E_CANCELLED", finish(m, 506));
    expectNoModel();
  }
  static int job = 600;
  static Result start(TinyASRModule m) throws Exception {
    takeEvents();
    Result r = listen(m, ++job);
    check(event().equals(job + " started 0.0 []"), "not started");
    check(Microphone.open == 1, "no microphone");
    return r;
  }
  static void listens() throws Exception {
    TinyASRModule m = module();
    short[] tenth = new short[1600];
    // It must see the app leave the screen while the model loads, but record only afterwards.
    takeEvents();
    hold(LOAD);
    Result r = listen(m, ++job);
    waitUntilHeld();
    check(Microphone.prepared == 1 && Microphone.open == 0, "not prepared, or already recording");
    go();
    check(event().equals(job + " started 0.0 []"), "not started");
    expect("true", cancel(m, job));
    expect("E_ASR | E_CANCELLED", r);
    r = start(m);
    Microphone.speaker.samples(tenth, 1600);
    check(event().equals(job + " words 0.0 " + PARTIAL), "no words");
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    expect("true", stopListening(m, job - 1));
    Microphone.speaker.samples(tenth, 1600);
    Microphone.speaker.samples(tenth, 800); // the rest is recognized too
    expect("true", stopListening(m, job));
    Microphone.speaker.samples(tenth, 1600);
    expect(ended("stopped", 2), r);
    check(Microphone.open == 0, "the microphone stayed on");
    expect(WORDS, run(m, "short.pcm"));
    for (boolean background : new boolean[] {false, true}) {
      r = start(m);
      Microphone.speaker.samples(tenth, 1600);
      Microphone.speaker.ended(background);
      expect(ended(background ? "background" : "interrupted", 1), r);
    }
    r = start(m);
    hold(HEAR);
    Microphone.speaker.samples(tenth, 1600);
    waitUntilHeld();
    for (int i = 0; i < 100; ++i) Microphone.speaker.samples(tenth, 1600);
    go();
    expect(ended("overrun", 81), r); // what was held and the 8 s behind it
    // The microphone is off before the rest is recognized.
    r = start(m);
    hold(HEAR);
    Microphone.speaker.samples(tenth, 1600);
    waitUntilHeld();
    for (int i = 0; i < 10; ++i) Microphone.speaker.samples(tenth, 1600);
    expect("true", stopListening(m, job));
    go();
    expect(ended("stopped", 11), r);
    check(Microphone.pushesAtClose < pushes(), "the microphone was on while the rest was recognized");
    r = start(m);
    expect("true", cancel(m, job));
    expect("E_ASR | E_CANCELLED", r);
    check(Microphone.open == 0, "the microphone stayed on");
    Microphone.refuse = "E_PERMISSION";
    expect("E_ASR | E_PERMISSION", listen(m, ++job));
    Microphone.refuse = null;
    Microphone.broken = true;
    expect("E_ASR | E_MICROPHONE", listen(m, ++job));
    Microphone.broken = false;
    check(Microphone.prepared == 0, "a microphone was not closed");
    expect(WORDS, run(m, "short.pcm"));
    // More updates than the table of local references holds: -Xcheck:jni would complain.
    r = start(m);
    for (int i = 0; i < 2000; ++i) { Microphone.speaker.samples(tenth, 1600); if (i % 50 == 0) Thread.sleep(1); }
    expect("true", stopListening(m, job));
    r.get();
    r = start(m);
    m.invalidate();
    expect("E_ASR | E_CANCELLED", r);
    check(Microphone.open == 0, "the microphone stayed on");
    check(takeEvents().isEmpty(), "an event after invalidate()");
    expectNoModel();
  }
  static void passesTermsOn() throws Exception {
    TinyASRModule m = module();
    terms = "Ґонта 🙂";
    for (String path : new String[] {"short.pcm", "long.wav"})
      expect(WORDS.replace("Привіт 🙂", terms), run(m, "model", "uk", path, path.endsWith("wav")));
    expect("true", begin(m, 550));
    expect(last(0).replace("Привіт 🙂", terms), finish(m, 550));
    Result r = start(m);
    expect("true", stopListening(m, job));
    expect(ended("stopped", 0).replace("Привіт 🙂", terms), r);
    terms = "";
    expect(WORDS, run(m, "short.pcm"));
    m.invalidate();
    expectNoModel();
  }

  static final String LINE = ",{\"text\":\"\\n\\n\",\"start\":1,\"end\":1,\"join\":true}";
  static String withLine(String json) { return json.replace("}]}]", "}" + LINE + "]}]"); }
  static void passesParagraphsOn() throws Exception {
    TinyASRModule m = module();
    paragraphs = "p 🙂.tpar";
    for (String path : new String[] {"short.pcm", "long.wav"})
      expect(withLine(WORDS), run(m, "model", "uk", path, path.endsWith("wav")));
    expect("true", begin(m, 560));
    expect(withLine(last(0)), finish(m, 560));
    Result r = start(m);
    expect("true", stopListening(m, job));
    expect(withLine(ended("stopped", 0)), r);
    for (String bad : new String[] {"bad.tpar", "pipe"}) {
      String why = "E_ASR | E_MODEL paragraphs file: " + (bad.equals("pipe") ? "not a regular file" : "bad paragraphs");
      paragraphs = bad;
      expect(why, run(m, "short.pcm"));
      expect(why, begin(m, 561));
      expect(why, listen(m, ++job));
    }
    paragraphs = "";
    expect(WORDS, run(m, "short.pcm"));
    m.invalidate();
    expectNoModel();
  }
  static String heard(String probability) {
    return "[{\"type\":\"language\",\"language\":\"uk\",\"probability\":" + probability + "}]";
  }
  static void findsTheLanguageAndThenTheWords() throws Exception {
    TinyASRModule m = module();
    detector = "detector";
    for (String path : new String[] {"long.pcm", "long.wav"})
      expect("[" + heard("0.6000") + "," + WORDS.substring(1), run(m, "model", "", path, path.endsWith("wav")));
    expect("[" + heard("0.0100") + "," + WORDS.substring(1), run(m, "model", "uk,no-Bokmål", "short.pcm"));
    // Ten seconds are enough in any case; the audio before is not lost.
    expect("true", begin(m, 580, ""));
    String second = java.util.Base64.getEncoder().encodeToString(new byte[32000]);
    for (int i = 1; i < 10; i++) expect("[]", push(m, 580, second));
    expect("[{\"offset\":0.0000,\"events\":" + heard("0.1000") + "}," + PARTIAL.substring(1), push(m, 580, second));
    expect(last(100), finish(m, 580));
    Result r = start(m);
    Microphone.speaker.samples(new short[1600], 1600);
    expect("true", stopListening(m, job));
    expect("{\"reason\":\"stopped\",\"batches\":[{\"offset\":0.0000,\"events\":" + heard("0.0010") + "}," + PARTIAL.substring(1, PARTIAL.length() - 1) + "," +
      last(1).substring(1) + "}", r);
    detector = "missing";
    String why = "E_ASR | E_MODEL detector file: cannot read";
    expect(why, run(m, "model", "", "long.wav", true));
    expect(why, run(m, "model", "", "short.pcm"));
    expect(why, begin(m, 581, ""));
    expect(why, listen(m, ++job));
    detector = "detector";
    expect("true", begin(m, 582, ""));
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    expect("true", cancel(m, 582));
    detector = "";
    expect(WORDS, run(m, "short.pcm"));
    m.invalidate();
    expectNoModel();
    check(objects() == 0, "a detector stayed in memory");
  }
  static void tellsTheWordsOfAFileOnTheWay() throws Exception {
    TinyASRModule m = module();
    for (String path : new String[] {"long.pcm", "long.wav"}) for (boolean told : new boolean[] {false, true}) {
      takeEvents();
      stream = told;
      detector = "detector";
      expect("[" + heard("0.6000") + "," + WORDS.substring(1), run(m, "model", "", path, path.endsWith("wav")));
      StringBuilder words = new StringBuilder();
      for (String e : takeEvents()) if (e.startsWith(lastId + " words 0.0 ")) words.append(e.substring(e.indexOf('[')));
      // The fake has one piece of words, at the end: Android may leave that to the result.
      check(words.toString().startsWith("[" + heard("0.6000") + "]") == told, "told: " + words);
    }
    stream = false;
    detector = "";
    m.invalidate();
    expectNoModel();
  }
  static void stopsByItself() throws Exception {
    TinyASRModule m = module();
    for (boolean wanted : new boolean[] {true, false}) {
      autoStop = wanted;
      Result r = start(m);
      Microphone.speaker.samples(new short[1600], 1600);
      check(event().contains("partial"), "no words");
      Microphone.speaker.samples(new short[160], 160); // with the next push: not the one that ends the sentence
      for (int i = 0; i < 45; i++) Microphone.speaker.samples(new short[1600], 1600);
      if (wanted) check(r.get().startsWith("{\"reason\":\"silence\""), r.get());
      else { Thread.sleep(50); check(r.settled.get() == 0, "stopped unasked"); expect("true", stopListening(m, job)); r.get(); }
      check(Microphone.open == 0, "the microphone stayed on");
    }
    autoStop = false;
    lowPower = true;
    expect("true", begin(m, 590));
    expect(last(0).replace("Привіт 🙂", "low power"), finish(m, 590));
    Result r = start(m);
    expect("true", stopListening(m, job));
    expect(ended("stopped", 0).replace("Привіт 🙂", "low power"), r);
    lowPower = false;
    m.invalidate();
    expectNoModel();
  }
  static Result detect(TinyASRModule m, String detector, String vad, String languages, String path) {
    Result r = new Result(); m.detect(++lastId, detector, vad, languages, path, path.endsWith("wav"), r); return r;
  }
  static Result detect(TinyASRModule m, String path) { return detect(m, "detector", "voice", "no-Bokmål,uk", path); }
  static void detectsTheLanguage() throws Exception {
    TinyASRModule m = module();
    // A minute is enough of 500 seconds. No model is loaded.
    int loaded = loads();
    takeEvents();
    for (String path : new String[] {"long.pcm", "long.wav"})
      expect("{\"language\":\"no-Bokmål\",\"probability\":0.6000}", detect(m, path));
    expect("{\"language\":\"no-Bokmål\",\"probability\":0.0100}", detect(m, "запис 🙂.pcm"));
    expect("null", detect(m, "detector", "voice", "xx", "short.pcm"));
    check(takeEvents().isEmpty(), "a progress of the detection");
    state(m, "unloaded");
    check(loads() == loaded && objects() == 0, "something stayed in memory");
    for (String path : new String[] {"missing.pcm", "missing.wav", "pipe"}) expect("E_ASR | E_PCM", detect(m, path));
    expect("E_ASR | E_MODEL detector file: cannot read", detect(m, "missing", "voice", "uk", "short.pcm"));
    expect("E_ASR | E_MODEL detector file: cannot read", detect(m, "pipe", "voice", "uk", "long.wav"));
    expect("E_ASR | E_MODEL detector file: not a language detector", detect(m, "bad", "voice", "uk", "long.wav"));
    expect("E_ASR | E_MODEL vad file: not a Silero VAD", detect(m, "detector", "bad", "uk", "short.pcm"));
    // One thing at a time, and the model of a language stays.
    expect("true", load(m, "model"));
    expect("true", begin(m, 570));
    expect("E_BUSY | Busy", detect(m, "short.pcm"));
    expect("true", cancel(m, 570));
    hold(DETECT);
    Result cut = detect(m, "long.wav");
    waitUntilHeld();
    expect("E_BUSY | Busy", run(m, "short.pcm"));
    Result gone = cancel(m, lastId - 1);
    go();
    expect("E_ASR | E_CANCELLED", cut);
    expect("true", gone);
    state(m, "ready");
    expect(WORDS, run(m, "short.pcm"));
    hold(DETECT);
    cut = detect(m, "short.pcm");
    waitUntilHeld();
    m.invalidate();
    go();
    expect("E_ASR | E_CANCELLED", cut);
    expectNoModel();
    for (int i = 0; i < 200 && objects() != 0; i++) Thread.sleep(10);
    check(objects() == 0, "a detector stayed in memory");
  }

  // server.py answers these.
  static final java.io.File STORE = new java.io.File("no-backup/tinyasr");
  static String read(String file) throws Exception { return java.nio.file.Files.readString(java.nio.file.Path.of(file)).trim(); }
  static String ask(String path) throws Exception {
    try (var in = new java.net.URL("http://127.0.0.1:" + read("port") + "/" + path).openStream()) {
      return new String(in.readAllBytes());
    }
  }
  static String[] archive(String name) throws Exception { // name, SHA-256, size
    for (String line : read("archives").split("\n")) if (line.startsWith(name + " ")) return line.split(" ");
    throw new AssertionError("no archive " + name);
  }
  static String kept(String name) throws Exception { return name + "-" + archive(name)[1].substring(0, 12) + ".tzf"; }
  static Result download(TinyASRModule m, int job, String url, String file, String sha, double size) {
    Result r = new Result(); m.download(job, url, file, sha, size, r); return r;
  }
  static Result download(TinyASRModule m, int job, String kind, String name) throws Exception {
    String[] a = archive(name);
    return download(m, job, "http://127.0.0.1:" + read("port") + "/" + kind + "/" + name, kept(name), a[1],
      Double.parseDouble(a[2]));
  }
  static Result downloaded(TinyASRModule m, String file) { Result r = new Result(); m.downloaded(file, r); return r; }
  static Result delete(TinyASRModule m, String file) { Result r = new Result(); m.deleteDownloaded(file, r); return r; }
  static void expectFiles(String... names) {
    String[] found = STORE.list();
    java.util.Arrays.sort(found);
    check(java.util.Arrays.equals(found, names), "files: " + String.join(" ", found));
  }
  static void expectStart(Result r, String starting) throws Exception {
    check(r.get().startsWith("E_ASR | " + starting), "expected " + starting + ", got " + r.get());
  }
  static void waitForProgress(int job) throws Exception {
    while (!event().startsWith(job + " progress 0.")) { }
  }
  static void downloadsModels() throws Exception {
    TinyASRModule m = module();
    String file = kept("model"), path = new java.io.File(STORE, file).getPath();
    String[] a = archive("model");
    // What another version and a killed app left.
    STORE.mkdirs();
    for (String old : new String[] {"model-0123456789ab.tzf", "other-0123456789ab.tzf", "x.part"})
      new java.io.File(STORE, old).createNewFile();
    expect("", downloaded(m, file));
    takeEvents();
    expect(path, download(m, 1, "ok", "model"));
    check(java.util.Arrays.equals(java.nio.file.Files.readAllBytes(java.nio.file.Path.of(path)),
      java.nio.file.Files.readAllBytes(java.nio.file.Path.of("plain"))), "another file");
    expectFiles(file, "other-0123456789ab.tzf");
    double last = 0;
    for (String e : takeEvents()) {
      check(e.startsWith("1 progress ") && e.endsWith(" []"), e);
      double share = Double.parseDouble(e.split(" ")[2]);
      check(share > last && share <= 1, "the progress went back");
      last = share;
    }
    check(last == 1, "the progress ended at " + last);
    expect(path, downloaded(m, file));
    String before = ask("count");
    expect(path, download(m, 2, "ok", "model"));
    check(ask("count").equals(before), "a complete file was downloaded again");
    expect("true", delete(m, file));
    expect("", downloaded(m, file));
    expect("true", delete(m, file)); // nothing to delete
    expect(path, download(m, 3, "moved", "model"));
    expect("true", delete(m, file));

    // Nothing is left of a failure, and the next call works.
    String url = "http://127.0.0.1:" + read("port");
    double size = Double.parseDouble(a[2]);
    String wrong = "0" + a[1].substring(1).replace('0', '1');
    expectStart(download(m, 4, url + "/ok/model", file, wrong, size), "E_CHECKSUM");
    expectStart(download(m, 4, url + "/ok/model", file, a[1], size - 1), "E_CHECKSUM");
    expectStart(download(m, 4, url + "/ok/model", file, a[1], size + 1), "E_CHECKSUM");
    for (String name : new String[] {"text", "cut", "big"}) expectStart(download(m, 4, "ok", name), "E_CHECKSUM");
    expect("E_ASR | E_NETWORK the server sent Content-Encoding", download(m, 4, "encoded", "model"));
    expectStart(download(m, 4, "half", "model"), "E_NETWORK");
    expect("E_ASR | E_NETWORK HTTP 404", download(m, 4, "missing", "model"));
    expectStart(download(m, 4, "http://127.0.0.1:1/x", file, a[1], size), "E_NETWORK");
    expectStart(download(m, 4, url + "/ok/model", file, a[1], 1e15), "E_STORAGE");
    for (String bad : new String[] {"", "../x", ".x", "a/b", "a\0b"}) {
      expect("E_ASR | E_ARGUMENT", download(m, 4, url + "/ok/model", bad, a[1], size));
      expect("E_ASR | E_ARGUMENT", downloaded(m, bad));
      expect("E_ASR | E_ARGUMENT", delete(m, bad));
    }
    expect("E_ASR | E_ARGUMENT", download(m, 4, "file:///etc/hosts", file, a[1], size));
    expect("E_ASR | E_ARGUMENT", download(m, 4, url + "/ok/model", file, "00", size));
    expect("E_ASR | E_ARGUMENT", download(m, 4, url + "/ok/model", file, a[1], 0));
    expectFiles("other-0123456789ab.tzf");
    expect(path, download(m, 5, "ok", "model"));
    expect("true", delete(m, file));
    m.invalidate();
  }
  static void sharesAndCancelsDownloads() throws Exception {
    TinyASRModule m = module();
    String file = kept("model"), path = new java.io.File(STORE, file).getPath();
    // Two calls, one download. Cancelling one leaves the other.
    ask("hold");
    takeEvents();
    int before = Integer.parseInt(ask("count"));
    Result first = download(m, 11, "held", "model"), second = download(m, 12, "held", "model"),
      third = download(m, 13, "held", "model");
    waitForProgress(11);
    expect("true", cancel(m, 12));
    expect("E_ASR | E_CANCELLED", second);
    expect("E_ASR | E_BUSY The model is being downloaded", delete(m, file));
    for (Result early : new Result[] {first, third}) check(early.settled.get() == 0, "settled early");
    ask("go");
    expect(path, first);
    expect(path, third);
    check(Integer.parseInt(ask("count")) == before + 1, "downloaded twice");
    expect("true", delete(m, file));

    for (boolean reload : new boolean[] {false, true}) {
      ask("hold");
      takeEvents();
      Result cut = download(m, 14, "held", "model");
      waitForProgress(14);
      if (reload) m.invalidate(); else expect("true", cancel(m, 14));
      // A new call does not join the one that is ending.
      TinyASRModule next = reload ? module() : m;
      Result again = download(next, 15, "ok", "model");
      expect("E_ASR | E_CANCELLED", cut);
      expect(path, again);
      expectFiles(file, "other-0123456789ab.tzf");
      expect("true", delete(next, file));
      m = next;
      ask("go");
    }
    m.invalidate();
    expect("E_ASR | E_CANCELLED", download(m, 16, "ok", "model"));
    expect("E_ASR | E_CANCELLED", delete(m, file));
    expectFiles("other-0123456789ab.tzf");
  }
  static void downloadsBesideTheRecognition() throws Exception {
    TinyASRModule m = module();
    String file = kept("model"), path = new java.io.File(STORE, file).getPath();
    hold(PUSH);
    Result work = run(m, "long.pcm");
    waitUntilHeld();
    expect(path, download(m, 21, "ok", "model"));
    expect(path, downloaded(m, file));
    expect("E_BUSY | Busy", delete(m, file));
    go();
    expect(WORDS, work);
    expect("true", begin(m, 22));
    expect("E_BUSY | Busy", delete(m, file));
    expect(last(0), finish(m, 22));
    state(m, "ready"); // another model: it stays
    expect("true", delete(m, file));
    state(m, "ready");
    ask("hold");
    takeEvents();
    Result coming = download(m, 23, "held", "model");
    waitForProgress(23);
    expect(WORDS, run(m, "short.pcm"));
    check(coming.settled.get() == 0, "settled early");
    ask("go");
    expect(path, coming);
    expect("true", load(m, path)); // deleting the loaded model frees it
    state(m, "ready");
    expect("true", delete(m, file));
    state(m, "unloaded");
    m.invalidate();
    expectNoModel();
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
    loadsAndTellsTheState();
    decodesFilesAndTellsTheProgress();
    cancelsOnlyTheNamedWork();
    keepsASessionToItself();
    listens();
    passesTermsOn();
    passesParagraphsOn();
    detectsTheLanguage();
    findsTheLanguageAndThenTheWords();
    tellsTheWordsOfAFileOnTheWay();
    stopsByItself();
    downloadsModels();
    sharesAndCancelsDownloads();
    downloadsBesideTheRecognition();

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
      Result a = run(quick, "bad", "uk", "short.pcm"), b = i % 2 == 1 ? unload(quick) : begin(quick, 9000 + i);
      if (i % 3 == 0) Thread.sleep(1);
      if (i % 5 == 0) cancel(quick, 9000 + i);
      quick.invalidate();
      a.get(); b.get();
      if (a.settled.get() != 1 || b.settled.get() != 1) throw new AssertionError("reload " + i);
    }
    expectNoModel();
    for (Result r : results) if (r.settled.get() != 1) throw new AssertionError("settled " + r.settled + " times");
    System.out.println("android module: all cases ran");
  }
}
