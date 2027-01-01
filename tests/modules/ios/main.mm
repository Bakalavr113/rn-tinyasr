// The same cases as in tests/modules/java/dev/tinyasr/ModuleTest.java: both platforms must answer alike.
#import "RNTinyASR.h"
#import "Microphone.h"
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>

// In fake.cpp. hold() stops the next engine call of that kind, held() waits for it, go() ends it.
extern "C" {
void fake_hold(int point);
bool fake_held();
void fake_go();
int fake_models();
int fake_loads();
int fake_pushes();
int fake_objects();  // models, files, sessions and detectors that are not freed
}
enum { LOAD = 1, PUSH, NEXT, FINISH, FREE, HEAR, DETECT };
static const char *kNoLanguage = "E_ASR | E_SESSION no such language, only: uk, no-Bokmål 🙂";
static const char *kWords =
  "[[{\"type\":\"commit\",\"words\":[{\"text\":\"Привіт 🙂\",\"start\":0,\"end\":1}]}]]";

struct Result {
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  std::string value;
  std::atomic_int settled{0};
  void settle(NSString *s) {
    if (settled++ == 0) { value = s.UTF8String; dispatch_semaphore_signal(done); }
  }
  std::string get() {
    return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC)) ? "TIMEOUT" : value;
  }
};
using Pending = std::shared_ptr<Result>;
static std::vector<Pending> results;
static Pending pending() { return results.emplace_back(std::make_shared<Result>()); }
static void expectNoModel() {
  for (int i = 0; i < 200 && fake_models(); ++i) usleep(10000);
  if (fake_models()) { std::fputs("a model was left in memory\n", stderr); std::exit(1); }
}
static int lastId = 0;
// By value: a block keeps a reference as it is, to a caller that may be gone.
static RCTPromiseResolveBlock ok(Pending r) {
  return ^(id v) { r->settle([v isKindOfClass:NSNumber.class] ? [v boolValue] ? @"true" : @"false" : v); };
}
static RCTPromiseRejectBlock no(Pending r) {
  return ^(NSString *c, NSString *text, NSError *) { r->settle([NSString stringWithFormat:@"%@ | %@", c, text]); };
}
static NSString *terms = @"", *paragraphs = @"", *detector = @"";  // of the next calls
static BOOL lowPower = NO, autoStop = NO, stream = NO;
static NSString *vad() { return detector.length ? @"voice" : @"vad"; }
static Pending run(RNTinyASR *m, NSString *path, NSString *model = @"model", NSString *language = @"uk",
                   BOOL decode = NO) {
  auto r = pending();
  [m transcribe:model vad:vad() language:language terms:terms paragraphs:paragraphs detector:detector path:path
             id:++lastId decode:decode stream:stream resolve:ok(r) reject:no(r)];
  return r;
}
static Pending load(RNTinyASR *m, NSString *model) {
  auto r = pending();
  [m load:++lastId model:model vad:@"vad" resolve:ok(r) reject:no(r)];
  return r;
}
static Pending begin(RNTinyASR *m, int job, NSString *language = @"uk") {
  auto r = pending();
  [m begin:job model:@"model" vad:vad() language:language terms:terms paragraphs:paragraphs detector:detector
  lowPower:lowPower resolve:ok(r) reject:no(r)];
  return r;
}
static Pending push(RNTinyASR *m, int job, NSString *pcm = @"AAA=") {
  auto r = pending();
  [m push:job pcm:pcm resolve:ok(r) reject:no(r)];
  return r;
}
static Pending finish(RNTinyASR *m, int job) {
  auto r = pending();
  [m finish:job resolve:ok(r) reject:no(r)];
  return r;
}
static Pending listen(RNTinyASR *m, int job) {
  auto r = pending();
  [m listen:job model:@"model" vad:vad() language:detector.length ? @"" : @"uk" terms:terms paragraphs:paragraphs
   detector:detector lowPower:lowPower autoStop:autoStop resolve:ok(r) reject:no(r)];
  return r;
}
static Pending stopListening(RNTinyASR *m, int job) {
  auto r = pending();
  [m stopListening:job resolve:ok(r) reject:no(r)];
  return r;
}
static Pending cancel(RNTinyASR *m, int job) {
  auto r = pending();
  [m cancel:job resolve:ok(r) reject:no(r)];
  return r;
}
static Pending unload(RNTinyASR *m) {
  auto r = pending();
  [m unload:^(id v) { r->settle([v boolValue] ? @"true" : @"false"); }
     reject:^(NSString *c, NSString *text, NSError *) { r->settle([NSString stringWithFormat:@"%@ | %@", c, text]); }];
  return r;
}
static void expect(const std::string &expected, const Pending &r) {
  const auto got = r->get();
  if (got == expected && r->settled == 1) return;
  std::fprintf(stderr, "expected %s, got %s, settled %d times\n", expected.c_str(), got.c_str(), r->settled.load());
  std::exit(1);
}
static void check(bool ok, const char *why) {
  if (!ok) { std::fprintf(stderr, "%s\n", why); std::exit(1); }
}
static void waitUntilHeld() { check(fake_held(), "the engine was not called"); }

// The old module is stopped inside an engine call while a new one already recognizes.
static void reloadsWhileTheEngineRuns() {
  for (int point : {LOAD, PUSH, NEXT, FINISH}) @autoreleasepool {
    RNTinyASR *old = [RNTinyASR new], *next = [RNTinyASR new];
    fake_hold(point);
    auto cut = run(old, point == FINISH ? @"short.pcm" : @"long.pcm", @"old");
    waitUntilHeld();
    const int before = fake_pushes();
    [old invalidate];
    old = nil;  // React Native drops the module too
    expect(kWords, run(next, @"short.pcm", @"new"));
    check(cut->settled == 0, "settled during an engine call");
    fake_go();
    expect("E_ASR | E_CANCELLED", cut);
    // One push belongs to the new module; the old one may complete the push it was held in.
    check(fake_pushes() <= before + 2, "the work went on after invalidate");
    expect(kWords, run(next, @"short.pcm", @"new"));
    [next invalidate];
    expectNoModel();
  }
}
static void reloadsWhileAModelIsFreed() {
  RNTinyASR *old = [RNTinyASR new], *next = [RNTinyASR new];
  expect(kWords, run(old, @"short.pcm", @"old"));
  fake_hold(FREE);
  auto freeing = unload(old);
  waitUntilHeld();
  [old invalidate];  // must not wait for the worker
  old = nil;
  expect(kWords, run(next, @"short.pcm", @"new"));
  check(freeing->settled == 0, "settled before the model was freed");
  fake_go();
  expect("true", freeing);
  [next invalidate];
  expectNoModel();
}
static void reloadsBeforeTheWorkStarts() {
  for (bool transcribe : {true, false}) {
    RNTinyASR *m = [RNTinyASR new];
    dispatch_queue_t worker = [m valueForKey:@"worker"];
    dispatch_suspend(worker);
    const int before = fake_loads();
    auto r = transcribe ? run(m, @"short.pcm") : unload(m);
    [m invalidate];
    dispatch_resume(worker);
    expect(transcribe ? "E_ASR | E_CANCELLED" : "true", r);
    check(fake_loads() == before, "a model was loaded for nobody");
  }
}

// The events of every module, as "id type progress batches".
static std::mutex eventsLock;
static std::vector<std::string> events;
static double lastDuration = 0;
@implementation NativeTinyASRSpecBase
- (void)emitOnEvent:(NSDictionary *)e {
  std::lock_guard<std::mutex> l(eventsLock);
  lastDuration = [e[@"duration"] doubleValue];
  events.push_back([NSString stringWithFormat:@"%@ %@ %@ %@", e[@"id"], e[@"type"], e[@"progress"], e[@"batches"]].UTF8String);
}
@end
static std::vector<std::string> takeEvents(size_t least = 0) {
  for (int i = 0; i < 800; ++i, usleep(10000)) {
    std::lock_guard<std::mutex> l(eventsLock);
    if (events.size() >= least) return std::exchange(events, {});
  }
  check(false, "an event is missing");
  return {};
}

// Stands in for ios/Microphone.mm: the test speaks.
static std::function<void(const int16_t *, size_t)> speak;
static std::function<void(const char *)> hangUp;
static std::atomic_int microphones{0}, prepared{0}, pushesAtStop{0};
static const char *refuse = nullptr;
static bool broken = false;
@implementation TinyASRMicrophone {
  std::function<void(const int16_t *, size_t)> _samples;
  std::function<void(const char *)> _ended;
  BOOL _open, _on;
}
+ (void)authorize { if (refuse) throw std::runtime_error(refuse); }
- (instancetype)initWithSamples:(std::function<void(const int16_t *, size_t)>)samples
                          ended:(std::function<void(const char *)>)ended {
  if ((self = [super init])) { _samples = samples; _ended = ended; _open = YES; ++prepared; }
  return self;
}
- (void)start {
  if (broken) throw std::runtime_error("E_MICROPHONE");
  _on = YES;
  ++microphones;
  speak = _samples;
  hangUp = _ended;
}
- (void)stop {
  if (_open) --prepared;
  if (_on) { --microphones; pushesAtStop = fake_pushes(); }
  _open = _on = NO;
}
@end

static const char *kPartial = "[{\"offset\":0.0000,\"events\":[{\"type\":\"partial\",\"open\":"
  "[{\"text\":\"При\",\"start\":0,\"end\":1}],\"tail\":[]}]}]";
static std::string final(int tenths) {
  return "[{\"offset\":0.0000,\"events\":[{\"type\":\"commit\",\"words\":[{\"text\":\"Привіт 🙂\",\"start\":0,\"end\":" +
         std::to_string(tenths) + "}]}]}]";
}
static std::string ended(const char *reason, int tenths) {
  return std::string("{\"reason\":\"") + reason + "\",\"batches\":" + final(tenths) + "}";
}
static void state(RNTinyASR *m, const char *expected) {
  check([[m modelState] isEqualToString:@(expected)], expected);
}

static void loadsAndTellsTheState() {
  RNTinyASR *m = [RNTinyASR new];
  state(m, "unloaded");
  fake_hold(LOAD);
  auto loading = load(m, @"model");
  waitUntilHeld();
  state(m, "loading");
  fake_go();
  expect("true", loading);
  state(m, "ready");
  expect("E_ASR | E_MODEL bad model", load(m, @"bad"));
  state(m, "unloaded");
  expect("true", load(m, @"model"));
  expect("true", unload(m));
  state(m, "unloaded");
  [m invalidate];
  expectNoModel();
}
static void decodesFilesAndTellsTheProgress() {
  RNTinyASR *m = [RNTinyASR new];
  for (NSString *path in @[@"long.wav", @"long.pcm"]) {
    takeEvents();
    expect(kWords, run(m, path, @"model", @"uk", [path hasSuffix:@"wav"]));
    const auto seen = takeEvents();
    const auto id = std::to_string(lastId);
    check(seen.size() > 50 && seen.size() <= 102, "not about a hundred steps");
    check(seen.front() == id + " progress 0 []", "no start");
    check(lastDuration == 500, "another duration");
    check(seen.back() == id + " progress 1 []", "no end");
  }
  expect("E_ASR | E_PCM", run(m, @"missing.wav", @"model", @"uk", YES));
  expect("E_ASR | E_PCM", run(m, @"pipe", @"model", @"uk", YES));
  expect(kNoLanguage, run(m, @"long.wav", @"model", @"de", YES));
  fake_hold(PUSH);
  auto cut = run(m, @"long.wav", @"model", @"uk", YES);
  waitUntilHeld();
  auto gone = cancel(m, lastId);
  fake_go();
  expect("E_ASR | E_CANCELLED", cut);
  expect("true", gone);
  expect(kWords, run(m, @"long.wav", @"model", @"uk", YES));
  [m invalidate];
  expectNoModel();
}
static void cancelsOnlyTheNamedWork() {
  RNTinyASR *m = [RNTinyASR new];
  expect("true", cancel(m, 1000000));  // before there is an engine
  auto early = pending();
  [m load:1000000 model:@"model" vad:@"vad" resolve:ok(early) reject:no(early)];
  expect("E_ASR | E_CANCELLED", early);
  for (int point : {LOAD, PUSH, NEXT, FINISH}) {
    fake_hold(point);
    auto work = run(m, @"long.pcm");
    waitUntilHeld();
    cancel(m, lastId - 1);
    check(work->settled == 0, "settled during an engine call");
    auto gone = cancel(m, lastId);
    fake_go();
    expect("E_ASR | E_CANCELLED", work);
    expect("true", gone);
    state(m, "ready");  // the model stays
  }
  const int before = fake_loads();
  auto work = run(m, @"short.pcm");
  auto other = cancel(m, lastId - 1);
  expect(kWords, work);
  expect("true", other);
  check(fake_loads() == before, "the model was loaded again");
  [m invalidate];
  expect("true", cancel(m, 1));
  expectNoModel();
}
static void keepsASessionToItself() {
  RNTinyASR *m = [RNTinyASR new];
  expect(kNoLanguage, begin(m, 500, @"de"));
  expect("true", begin(m, 501));
  expect(kPartial, push(m, 501));
  expect("[]", push(m, 501));
  expect("E_BUSY | Busy", run(m, @"short.pcm"));
  expect("E_BUSY | Busy", unload(m));
  expect("E_BUSY | Busy", load(m, @"model"));
  expect("E_BUSY | Busy", begin(m, 502));
  expect("E_BUSY | Busy", push(m, 502));
  expect("true", cancel(m, 502));
  expect("true", stopListening(m, 502));
  expect(final(0), finish(m, 501));
  expect("E_ASR | E_SESSION", push(m, 501));
  expect(kWords, run(m, @"short.pcm"));
  expect("true", begin(m, 503));
  expect("true", cancel(m, 503));  // between two calls
  expect(kWords, run(m, @"short.pcm"));
  expect("true", begin(m, 504));
  expect("E_ASR | E_PCM", push(m, 504, @"?"));  // a failure ends the session
  expect(kWords, run(m, @"short.pcm"));
  expect("true", begin(m, 505));
  fake_hold(HEAR);
  auto cut = push(m, 505);
  waitUntilHeld();
  auto gone = cancel(m, 505);
  fake_go();
  cut->get();
  expect("true", gone);
  expect("E_ASR | E_CANCELLED", push(m, 505));
  expect("true", begin(m, 506));
  [m invalidate];
  expect("E_ASR | E_CANCELLED", finish(m, 506));
  expectNoModel();
}
static std::string withLine(std::string json) {
  return json.replace(json.find("}]}]"), 2, "},{\"text\":\"\\n\\n\",\"start\":1,\"end\":1,\"join\":true}]");
}
static void passesParagraphsOn() {
  RNTinyASR *m = [RNTinyASR new];
  paragraphs = @"p 🙂.tpar";
  for (NSString *path in @[@"short.pcm", @"long.wav"])
    expect(withLine(kWords), run(m, path, @"model", @"uk", [path hasSuffix:@"wav"]));
  expect("true", begin(m, 560));
  expect(withLine(final(0)), finish(m, 560));
  takeEvents();
  auto r = listen(m, 562);
  takeEvents(1);
  expect("true", stopListening(m, 562));
  expect(withLine(ended("stopped", 0)), r);
  for (NSString *bad in @[@"bad.tpar", @"pipe"]) {
    const std::string why = std::string("E_ASR | E_MODEL paragraphs file: ") +
      ([bad isEqual:@"pipe"] ? "not a regular file" : "bad paragraphs");
    paragraphs = bad;
    expect(why, run(m, @"short.pcm"));
    expect(why, begin(m, 561));
    expect(why, listen(m, 563));
  }
  paragraphs = @"";
  expect(kWords, run(m, @"short.pcm"));
  [m invalidate];
  expectNoModel();
}
static std::string heard(const char *probability) {
  return std::string("[{\"type\":\"language\",\"language\":\"uk\",\"probability\":") + probability + "}]";
}
static void speakZeros(size_t n) { const std::vector<int16_t> zeros(n); speak(zeros.data(), n); }
static void findsTheLanguageAndThenTheWords() {
  RNTinyASR *m = [RNTinyASR new];
  detector = @"detector";
  const std::string words = "," + std::string(kWords).substr(1), partial = std::string(kPartial).substr(1);
  for (NSString *path in @[@"long.pcm", @"long.wav"])
    expect("[" + heard("0.6000") + words, run(m, path, @"model", @"", [path hasSuffix:@"wav"]));
  expect("[" + heard("0.0100") + words, run(m, @"short.pcm", @"model", @"uk,no-Bokmål"));
  // Ten seconds are enough in any case; the audio before is not lost.
  expect("true", begin(m, 580, @""));
  NSString *second = [[NSMutableData dataWithLength:32000] base64EncodedStringWithOptions:0];
  for (int i = 1; i < 10; ++i) expect("[]", push(m, 580, second));
  expect("[{\"offset\":0.0000,\"events\":" + heard("0.1000") + "}," + partial, push(m, 580, second));
  expect(final(100), finish(m, 580));
  takeEvents();
  auto r = listen(m, 583);
  takeEvents(1);
  speakZeros(1600);
  expect("true", stopListening(m, 583));
  expect("{\"reason\":\"stopped\",\"batches\":[{\"offset\":0.0000,\"events\":" + heard("0.0010") + "}," +
         partial.substr(0, partial.size() - 1) + "," + final(1).substr(1) + "}", r);
  detector = @"missing";
  const std::string why = "E_ASR | E_MODEL detector file: cannot read";
  expect(why, run(m, @"long.wav", @"model", @"", YES));
  expect(why, run(m, @"short.pcm", @"model", @""));
  expect(why, begin(m, 581, @""));
  expect(why, listen(m, 584));
  detector = @"detector";
  expect("true", begin(m, 582, @""));
  expect("E_BUSY | Busy", run(m, @"short.pcm"));
  expect("true", cancel(m, 582));
  detector = @"";
  expect(kWords, run(m, @"short.pcm"));
  [m invalidate];
  expectNoModel();
  check(fake_objects() == 0, "a detector stayed in memory");
}
static void tellsTheWordsOfAFileOnTheWay() {
  RNTinyASR *m = [RNTinyASR new];
  for (NSString *path in @[@"long.pcm", @"long.wav"]) for (BOOL told : {NO, YES}) {
    takeEvents();
    stream = told;
    detector = @"detector";
    expect("[" + heard("0.6000") + "," + std::string(kWords).substr(1), run(m, path, @"model", @"", [path hasSuffix:@"wav"]));
    std::string words;
    for (const auto &e : takeEvents())
      if (!e.find(std::to_string(lastId) + " words ")) words += e.substr(e.find('['));
    check((words.find("[" + heard("0.6000") + "]") == 0) == told, "told otherwise");
  }
  stream = NO;
  detector = @"";
  [m invalidate];
  expectNoModel();
}
static void stopsByItself() {
  RNTinyASR *m = [RNTinyASR new];
  int job = 590;
  for (BOOL wanted : {YES, NO}) {
    autoStop = wanted;
    takeEvents();
    auto r = listen(m, ++job);
    takeEvents(1);
    speakZeros(1600);
    takeEvents(1);
    speakZeros(160);  // with the next push: not the one that ends the sentence
    for (int i = 0; i < 45; ++i) speakZeros(1600);
    if (wanted) {
      check(!r->get().find("{\"reason\":\"silence\""), "another reason");
    } else {
      usleep(50000);
      check(r->settled == 0, "stopped unasked");
      expect("true", stopListening(m, job));
      r->get();
    }
    check(microphones == 0, "the microphone stayed on");
  }
  autoStop = NO;
  lowPower = YES;
  const auto low = [](std::string s) {
    const std::string word = "Привіт 🙂";
    return s.replace(s.find(word), word.size(), "low power");
  };
  expect("true", begin(m, 595));
  expect(low(final(0)), finish(m, 595));
  takeEvents();
  auto r = listen(m, 596);
  takeEvents(1);
  expect("true", stopListening(m, 596));
  expect(low(ended("stopped", 0)), r);
  lowPower = NO;
  [m invalidate];
  expectNoModel();
}
static Pending detect(RNTinyASR *m, NSString *path, NSString *detector = @"detector", NSString *vad = @"voice",
                      NSString *languages = @"no-Bokmål,uk") {
  auto r = pending();
  [m detect:++lastId detector:detector vad:vad languages:languages path:path decode:[path hasSuffix:@"wav"]
    resolve:ok(r) reject:no(r)];
  return r;
}
static void detectsTheLanguage() {
  RNTinyASR *m = [RNTinyASR new];
  // A minute is enough of 500 seconds. No model is loaded.
  const int loaded = fake_loads();
  takeEvents();
  for (NSString *path in @[@"long.pcm", @"long.wav"])
    expect("{\"language\":\"no-Bokmål\",\"probability\":0.6000}", detect(m, path));
  expect("{\"language\":\"no-Bokmål\",\"probability\":0.0100}", detect(m, @"запис 🙂.pcm"));
  expect("null", detect(m, @"short.pcm", @"detector", @"voice", @"xx"));
  check(takeEvents().empty(), "a progress of the detection");
  state(m, "unloaded");
  check(fake_loads() == loaded && fake_objects() == 0, "something stayed in memory");
  for (NSString *path in @[@"missing.pcm", @"missing.wav", @"pipe"]) expect("E_ASR | E_PCM", detect(m, path));
  expect("E_ASR | E_MODEL detector file: cannot read", detect(m, @"short.pcm", @"missing"));
  expect("E_ASR | E_MODEL detector file: cannot read", detect(m, @"long.wav", @"pipe"));
  expect("E_ASR | E_MODEL detector file: not a language detector", detect(m, @"long.wav", @"bad"));
  expect("E_ASR | E_MODEL vad file: not a Silero VAD", detect(m, @"short.pcm", @"detector", @"bad"));
  // One thing at a time, and the model of a language stays.
  expect("true", load(m, @"model"));
  expect("true", begin(m, 570));
  expect("E_BUSY | Busy", detect(m, @"short.pcm"));
  expect("true", cancel(m, 570));
  fake_hold(DETECT);
  auto cut = detect(m, @"long.wav");
  waitUntilHeld();
  expect("E_BUSY | Busy", run(m, @"short.pcm"));
  auto gone = cancel(m, lastId - 1);
  fake_go();
  expect("E_ASR | E_CANCELLED", cut);
  expect("true", gone);
  state(m, "ready");
  expect(kWords, run(m, @"short.pcm"));
  fake_hold(DETECT);
  cut = detect(m, @"short.pcm");
  waitUntilHeld();
  [m invalidate];
  fake_go();
  expect("E_ASR | E_CANCELLED", cut);
  expectNoModel();
  for (int i = 0; i < 200 && fake_objects(); ++i) usleep(10000);
  check(fake_objects() == 0, "a detector stayed in memory");
}
static void passesTermsOn() {
  RNTinyASR *m = [RNTinyASR new];
  terms = @"Ґонта 🙂";
  const auto with = [](std::string s) {
    const std::string word = "Привіт 🙂";
    return s.replace(s.find(word), word.size(), terms.UTF8String);
  };
  expect(with(kWords), run(m, @"short.pcm"));
  expect(with(kWords), run(m, @"long.wav", @"model", @"uk", YES));
  expect("true", begin(m, 550));
  expect(with(final(0)), finish(m, 550));
  takeEvents();
  auto r = listen(m, 551);
  takeEvents(1);
  expect("true", stopListening(m, 551));
  expect(with(ended("stopped", 0)), r);
  terms = @"";
  expect(kWords, run(m, @"short.pcm"));
  [m invalidate];
  m = nil;
  expectNoModel();
}
static void listens() {
  RNTinyASR *m = [RNTinyASR new];
  static const int16_t tenth[1600] = {};
  takeEvents();
  int job = 600;
  const auto start = [&] {
    auto r = listen(m, ++job);
    check(takeEvents(1).front() == std::to_string(job) + " started 0 []", "not started");
    check(microphones == 1, "no microphone");
    return r;
  };
  // It must see the app leave the screen while the model loads, but record only afterwards.
  fake_hold(LOAD);
  auto r = listen(m, ++job);
  waitUntilHeld();
  check(prepared == 1 && microphones == 0, "not prepared, or already recording");
  fake_go();
  check(takeEvents(1).front() == std::to_string(job) + " started 0 []", "not started");
  expect("true", cancel(m, job));
  expect("E_ASR | E_CANCELLED", r);
  takeEvents();
  r = start();
  speak(tenth, 1600);
  check(takeEvents(1).front() == std::to_string(job) + " words 0 " + kPartial, "no words");
  expect("E_BUSY | Busy", run(m, @"short.pcm"));
  expect("true", stopListening(m, job - 1));
  speak(tenth, 1600);
  speak(tenth, 800);  // the rest is recognized too
  expect("true", stopListening(m, job));
  speak(tenth, 1600);
  expect(ended("stopped", 2), r);
  check(microphones == 0, "the microphone stayed on");
  expect(kWords, run(m, @"short.pcm"));
  takeEvents();
  for (const char *reason : {"interrupted", "background"}) {
    r = start();
    speak(tenth, 1600);
    hangUp(reason);
    expect(ended(reason, 1), r);
    takeEvents();
  }
  r = start();
  fake_hold(HEAR);
  speak(tenth, 1600);
  waitUntilHeld();
  for (int i = 0; i < 100; ++i) speak(tenth, 1600);
  fake_go();
  expect(ended("overrun", 81), r);  // what was held and the 8 s behind it
  takeEvents();
  // The microphone is off before the rest is recognized.
  r = start();
  fake_hold(HEAR);
  speak(tenth, 1600);
  waitUntilHeld();
  for (int i = 0; i < 10; ++i) speak(tenth, 1600);
  expect("true", stopListening(m, job));
  fake_go();
  expect(ended("stopped", 11), r);
  check(pushesAtStop < fake_pushes(), "the microphone was on while the rest was recognized");
  takeEvents();
  r = start();
  expect("true", cancel(m, job));
  expect("E_ASR | E_CANCELLED", r);
  check(microphones == 0, "the microphone stayed on");
  refuse = "E_PERMISSION";
  expect("E_ASR | E_PERMISSION", listen(m, ++job));
  refuse = nullptr;
  broken = true;
  expect("E_ASR | E_MICROPHONE", listen(m, ++job));
  broken = false;
  check(prepared == 0, "a microphone was not closed");
  expect(kWords, run(m, @"short.pcm"));
  takeEvents();
  r = start();
  [m invalidate];
  expect("E_ASR | E_CANCELLED", r);
  check(microphones == 0, "the microphone stayed on");
  check(takeEvents().empty(), "an event after invalidate");
  expectNoModel();
}

// server.py answers these.
static NSString *root;
static NSString *read(NSString *file) {
  return [[NSString stringWithContentsOfFile:file encoding:NSUTF8StringEncoding error:nil]
    stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet];
}
static NSString *url(NSString *path) { return [NSString stringWithFormat:@"http://127.0.0.1:%@/%@", read(@"port"), path]; }
static int ask(NSString *path) {
  return [NSString stringWithContentsOfURL:[NSURL URLWithString:url(path)] encoding:NSUTF8StringEncoding error:nil].intValue;
}
struct Archive { NSString *sha, *file, *path; double size; };
static Archive archive(NSString *name) {
  for (NSString *line in [read(@"archives") componentsSeparatedByString:@"\n"]) {
    NSArray<NSString *> *of = [line componentsSeparatedByString:@" "];
    if (![of[0] isEqual:name]) continue;
    NSString *file = [NSString stringWithFormat:@"%@-%@.tzf", name, [of[1] substringToIndex:12]];
    return {of[1], file, [root stringByAppendingPathComponent:file], of[2].doubleValue};
  }
  check(false, "no such archive");
  return {};
}
static Pending download(RNTinyASR *m, int job, NSString *from, NSString *file, NSString *sha, double size) {
  auto r = pending();
  [m download:job url:from file:file sha256:sha size:size resolve:ok(r) reject:no(r)];
  return r;
}
static Pending download(RNTinyASR *m, int job, NSString *kind, NSString *name) {
  const auto a = archive(name);
  return download(m, job, url([NSString stringWithFormat:@"%@/%@", kind, name]), a.file, a.sha, a.size);
}
static Pending downloaded(RNTinyASR *m, NSString *file) {
  auto r = pending();
  [m downloaded:file resolve:ok(r) reject:no(r)];
  return r;
}
static Pending remove(RNTinyASR *m, NSString *file) {
  auto r = pending();
  [m deleteDownloaded:file resolve:ok(r) reject:no(r)];
  return r;
}
static void expectFiles(NSArray<NSString *> *names) {
  NSArray *found = [[NSFileManager.defaultManager contentsOfDirectoryAtPath:root error:nil]
    sortedArrayUsingSelector:@selector(compare:)];
  check([found isEqual:names], [NSString stringWithFormat:@"files: %@", found].UTF8String);
}
static void expectStart(const Pending &r, const char *starting) {
  const auto got = r->get(), expected = std::string("E_ASR | ") + starting;
  check(got.rfind(expected, 0) == 0, ("expected " + expected + ", got " + got).c_str());
  check(r->settled == 1, "settled twice");
}
static void waitForProgress(int job) {
  for (;;) for (const auto &e : takeEvents(1)) if (e.rfind(std::to_string(job) + " progress 0.", 0) == 0) return;
}
static void downloadsModels() {
  RNTinyASR *m = [RNTinyASR new];
  const auto a = archive(@"model");
  const char *path = a.path.UTF8String;
  // What another version and a killed app left.
  [NSFileManager.defaultManager createDirectoryAtPath:root withIntermediateDirectories:YES attributes:nil error:nil];
  for (NSString *old in @[@"model-0123456789ab.tzf", @"other-0123456789ab.tzf", @"x.part"])
    [NSData.data writeToFile:[root stringByAppendingPathComponent:old] atomically:NO];
  expect("", downloaded(m, a.file));
  takeEvents();
  expect(path, download(m, 1, @"ok", @"model"));
  check([[NSData dataWithContentsOfFile:a.path] isEqual:[NSData dataWithContentsOfFile:@"plain"]], "another file");
  expectFiles(@[a.file, @"other-0123456789ab.tzf"]);
  NSNumber *excluded;
  [[NSURL fileURLWithPath:root] getResourceValue:&excluded forKey:NSURLIsExcludedFromBackupKey error:nil];
  check(excluded.boolValue, "the folder is in the backup");
  double last = 0;
  for (const auto &e : takeEvents()) {
    double share = 0;
    check(std::sscanf(e.c_str(), "1 progress %lf []", &share) == 1, e.c_str());
    check(share > last && share <= 1, "the progress went back");
    last = share;
  }
  check(last == 1, "the progress did not end at 1");
  expect(path, downloaded(m, a.file));
  const int before = ask(@"count");
  expect(path, download(m, 2, @"ok", @"model"));
  check(ask(@"count") == before, "a complete file was downloaded again");
  expect("true", remove(m, a.file));
  expect("", downloaded(m, a.file));
  expect("true", remove(m, a.file));  // nothing to delete
  expect(path, download(m, 3, @"moved", @"model"));
  expect("true", remove(m, a.file));

  // Nothing is left of a failure, and the next call works.
  NSString *good = url(@"ok/model");
  NSString *wrong = [@"0" stringByAppendingString:
    [[a.sha substringFromIndex:1] stringByReplacingOccurrencesOfString:@"0" withString:@"1"]];
  expectStart(download(m, 4, good, a.file, wrong, a.size), "E_CHECKSUM");
  expectStart(download(m, 4, good, a.file, a.sha, a.size - 1), "E_CHECKSUM");
  expectStart(download(m, 4, good, a.file, a.sha, a.size + 1), "E_CHECKSUM");
  for (NSString *name in @[@"text", @"cut", @"big"]) expectStart(download(m, 4, @"ok", name), "E_CHECKSUM");
  expect("E_ASR | E_NETWORK the server sent Content-Encoding", download(m, 4, @"encoded", @"model"));
  expectStart(download(m, 4, @"half", @"model"), "E_NETWORK");
  expect("E_ASR | E_NETWORK HTTP 404", download(m, 4, @"missing", @"model"));
  expectStart(download(m, 4, @"http://127.0.0.1:1/x", a.file, a.sha, a.size), "E_NETWORK");
  expectStart(download(m, 4, good, a.file, a.sha, 1e15), "E_STORAGE");
  for (NSString *bad in @[@"", @"../x", @".x", @"a/b", @"a\0b"]) {
    expect("E_ASR | E_ARGUMENT", download(m, 4, good, bad, a.sha, a.size));
    expect("E_ASR | E_ARGUMENT", downloaded(m, bad));
    expect("E_ASR | E_ARGUMENT", remove(m, bad));
  }
  expect("E_ASR | E_ARGUMENT", download(m, 4, @"file:///etc/hosts", a.file, a.sha, a.size));
  expect("E_ASR | E_ARGUMENT", download(m, 4, good, a.file, @"00", a.size));
  expect("E_ASR | E_ARGUMENT", download(m, 4, good, a.file, a.sha, 0));
  expectFiles(@[@"other-0123456789ab.tzf"]);
  expect(path, download(m, 5, @"ok", @"model"));
  expect("true", remove(m, a.file));
  [m invalidate];
}
static void sharesAndCancelsDownloads() {
  RNTinyASR *m = [RNTinyASR new];
  const auto a = archive(@"model");
  const char *path = a.path.UTF8String;
  // Two calls, one download. Cancelling one leaves the other.
  ask(@"hold");
  takeEvents();
  const int before = ask(@"count");
  auto first = download(m, 11, @"held", @"model"), second = download(m, 12, @"held", @"model"),
    third = download(m, 13, @"held", @"model");
  waitForProgress(11);
  expect("true", cancel(m, 12));
  expect("E_ASR | E_CANCELLED", second);
  expect("E_ASR | E_BUSY The model is being downloaded", remove(m, a.file));
  check(!first->settled, "settled early");
  check(!third->settled, "settled early");
  ask(@"go");
  expect(path, first);
  expect(path, third);
  check(ask(@"count") == before + 1, "downloaded twice");
  expect("true", remove(m, a.file));

  for (bool reload : {false, true}) {
    ask(@"hold");
    takeEvents();
    auto cut = download(m, 14, @"held", @"model");
    waitForProgress(14);
    if (reload) [m invalidate]; else expect("true", cancel(m, 14));
    // A new call does not join the one that is ending.
    RNTinyASR *next = reload ? [RNTinyASR new] : m;
    auto again = download(next, 15, @"ok", @"model");
    expect("E_ASR | E_CANCELLED", cut);
    expect(path, again);
    expectFiles(@[a.file, @"other-0123456789ab.tzf"]);
    expect("true", remove(next, a.file));
    m = next;
    ask(@"go");
  }
  [m invalidate];
  expect("E_ASR | E_CANCELLED", download(m, 16, @"ok", @"model"));
  expect("E_ASR | E_CANCELLED", remove(m, a.file));
  expectFiles(@[@"other-0123456789ab.tzf"]);
}
static void downloadsBesideTheRecognition() {
  RNTinyASR *m = [RNTinyASR new];
  const auto a = archive(@"model");
  const char *path = a.path.UTF8String;
  fake_hold(PUSH);
  auto work = run(m, @"long.pcm");
  waitUntilHeld();
  expect(path, download(m, 21, @"ok", @"model"));
  expect(path, downloaded(m, a.file));
  expect("E_BUSY | Busy", remove(m, a.file));
  fake_go();
  expect(kWords, work);
  expect("true", begin(m, 22));
  expect("E_BUSY | Busy", remove(m, a.file));
  expect(final(0), finish(m, 22));
  state(m, "ready");  // another model: it stays
  expect("true", remove(m, a.file));
  state(m, "ready");
  ask(@"hold");
  takeEvents();
  auto coming = download(m, 23, @"held", @"model");
  waitForProgress(23);
  expect(kWords, run(m, @"short.pcm"));
  check(coming->settled == 0, "settled early");
  ask(@"go");
  expect(path, coming);
  expect("true", load(m, a.path));  // deleting the loaded model frees it
  state(m, "ready");
  expect("true", remove(m, a.file));
  state(m, "unloaded");
  [m invalidate];
  expectNoModel();
}

int main() {
  @autoreleasepool {
    root = [NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject
      stringByAppendingPathComponent:@"tinyasr"];
    // modules.sh gives this program a home folder of its own: the tests delete files.
    check([root hasPrefix:@(std::getenv("CFFIXED_USER_HOME") ?: "?")], "not the home folder of the test");
    RNTinyASR *m = [RNTinyASR new];
    expect(kWords, run(m, @"short.pcm"));
    expect(kNoLanguage, run(m, @"short.pcm", @"model", @"de"));
    expect(kWords, run(m, @"short.pcm", @"model", @"no-Bokmål"));
    expect("E_ASR | E_PCM", run(m, @"missing.pcm"));
    for (NSString *pipe in @[@"pipe", @"pipe link"]) {
      expect("E_ASR | E_PCM", run(m, pipe));
      expect(kWords, run(m, @"short.pcm"));
      expect("E_ASR | E_MODEL model file: not a regular file", run(m, @"short.pcm", pipe));
      expect(kWords, run(m, @"short.pcm"));
    }
    expect(kWords, run(m, @"запис 🙂.pcm"));
    expect("E_ASR | E_MODEL bad model", run(m, @"short.pcm", @"bad"));
    expect("true", unload(m));
    expectNoModel();

    // Calls made while a model is being freed answer at once.
    expect(kWords, run(m, @"short.pcm"));
    fake_hold(FREE);
    auto freeing = unload(m);
    waitUntilHeld();
    expect("E_BUSY | Busy", run(m, @"short.pcm"));
    expect("E_BUSY | Busy", unload(m));
    fake_go();
    expect("true", freeing);
    expect(kWords, run(m, @"short.pcm"));

    const int before = fake_pushes();
    fake_hold(PUSH);
    auto work = run(m, @"long.pcm");
    waitUntilHeld();
    expect("E_BUSY | Busy", run(m, @"short.pcm"));
    expect("E_BUSY | Busy", unload(m));
    [m invalidate];
    expect("E_ASR | E_CANCELLED", run(m, @"short.pcm"));
    expect("E_ASR | E_CANCELLED", unload(m));
    fake_go();
    expect("E_ASR | E_CANCELLED", work);
    check(fake_pushes() == before + 1, "the work went on after invalidate");
    [m invalidate];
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

    for (int i = 0; i < 100; ++i) @autoreleasepool {
      RNTinyASR *quick = [RNTinyASR new];
      auto a = run(quick, @"short.pcm", @"bad"), b = i % 2 ? unload(quick) : begin(quick, 9000 + i);
      if (i % 3 == 0) usleep(1000);
      const auto c = i % 5 ? nullptr : cancel(quick, 9000 + i);
      [quick invalidate];
      quick = nil;
      a->get(); b->get();
      if (c) c->get();  // else its answer may come while the process ends
      if (a->settled != 1 || b->settled != 1) { std::fprintf(stderr, "reload %d\n", i); return 1; }
    }
    expectNoModel();
    for (const auto &r : results) if (r->settled != 1) { std::fputs("a promise settled twice\n", stderr); return 1; }
    std::puts("ios module: all cases ran");
  }
}
