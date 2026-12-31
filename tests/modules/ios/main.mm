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
}
enum { LOAD = 1, PUSH, NEXT, FINISH, FREE, HEAR };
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
static NSString *terms = @"";  // of the next calls
static Pending run(RNTinyASR *m, NSString *path, NSString *model = @"model", NSString *language = @"uk",
                   BOOL decode = NO) {
  auto r = pending();
  [m transcribe:model vad:@"vad" language:language terms:terms path:path id:++lastId decode:decode resolve:ok(r) reject:no(r)];
  return r;
}
static Pending load(RNTinyASR *m, NSString *model) {
  auto r = pending();
  [m load:++lastId model:model vad:@"vad" resolve:ok(r) reject:no(r)];
  return r;
}
static Pending begin(RNTinyASR *m, int job, NSString *language = @"uk") {
  auto r = pending();
  [m begin:job model:@"model" vad:@"vad" language:language terms:terms resolve:ok(r) reject:no(r)];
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
  [m listen:job model:@"model" vad:@"vad" language:@"uk" terms:terms resolve:ok(r) reject:no(r)];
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

int main() {
  @autoreleasepool {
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

    for (int i = 0; i < 100; ++i) @autoreleasepool {
      RNTinyASR *quick = [RNTinyASR new];
      auto a = run(quick, @"short.pcm", @"bad"), b = i % 2 ? unload(quick) : begin(quick, 9000 + i);
      if (i % 3 == 0) usleep(1000);
      if (i % 5 == 0) cancel(quick, 9000 + i);
      [quick invalidate];
      quick = nil;
      a->get(); b->get();
      if (a->settled != 1 || b->settled != 1) { std::fprintf(stderr, "reload %d\n", i); return 1; }
    }
    expectNoModel();
    for (const auto &r : results) if (r->settled != 1) { std::fputs("a promise settled twice\n", stderr); return 1; }
    std::puts("ios module: all cases ran");
  }
}
