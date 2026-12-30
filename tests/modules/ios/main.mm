// The same cases as in tests/modules/java/dev/tinyasr/ModuleTest.java: both platforms must answer alike.
#import "RNTinyASR.h"
#include <atomic>
#include <cstdio>
#include <cstdlib>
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
enum { LOAD = 1, PUSH, NEXT, FINISH, FREE };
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
static Pending run(RNTinyASR *m, NSString *pcm, NSString *model = @"model", NSString *language = @"uk") {
  auto r = pending();
  [m transcribe:model vad:@"vad" language:language pcm:pcm resolve:^(id v) { r->settle([v description]); }
         reject:^(NSString *c, NSString *text, NSError *) { r->settle([NSString stringWithFormat:@"%@ | %@", c, text]); }];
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

    for (int i = 0; i < 100; ++i) @autoreleasepool {
      RNTinyASR *quick = [RNTinyASR new];
      auto a = run(quick, @"short.pcm", @"bad"), b = unload(quick);
      if (i % 3 == 0) usleep(1000);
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
