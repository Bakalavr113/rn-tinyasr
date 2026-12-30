// The same cases as in tests/modules/java/dev/tinyasr/ModuleTest.java: both platforms must answer alike.
#import "RNTinyASR.h"
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

extern "C" int fake_models();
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

int main() {
  @autoreleasepool {
    RNTinyASR *m = [RNTinyASR new];
    expect(kWords, run(m, @"short.pcm"));
    expect("E_ASR | E_SESSION no such language", run(m, @"short.pcm", @"model", @"de"));
    expect("E_ASR | E_PCM", run(m, @"missing.pcm"));
    expect("E_ASR | E_MODEL bad model", run(m, @"short.pcm", @"bad"));
    expect("true", unload(m));
    expectNoModel();

    // Calls made while a model is being freed answer at once.
    expect(kWords, run(m, @"short.pcm", @"slow"));
    auto freeing = unload(m);
    usleep(200000);
    const auto start = dispatch_time(DISPATCH_TIME_NOW, 0);
    expect("E_BUSY | Busy", run(m, @"short.pcm"));
    if (dispatch_time(DISPATCH_TIME_NOW, 0) - start > 500 * NSEC_PER_MSEC) {
      std::fputs("the caller waited for the worker\n", stderr);
      return 1;
    }
    expect("true", freeing);
    expect(kWords, run(m, @"short.pcm"));

    auto work = run(m, @"long.pcm");
    expect("E_BUSY | Busy", run(m, @"short.pcm"));
    expect("E_BUSY | Busy", unload(m));
    usleep(100000);
    [m invalidate];
    expect("E_ASR | E_CANCELLED", run(m, @"short.pcm"));
    expect("E_ASR | E_CANCELLED", unload(m));
    expect("E_ASR | E_CANCELLED", work);
    [m invalidate];
    expectNoModel();

    for (int i = 0; i < 100; ++i) @autoreleasepool {
      RNTinyASR *quick = [RNTinyASR new];
      auto a = run(quick, @"short.pcm", @"bad"), b = unload(quick);
      if (i % 3 == 0) usleep(1000);
      [quick invalidate];
      quick = nil;
      a->get(); b->get();
      if (a->settled != 1 || b->settled != 1) { std::fprintf(stderr, "reload %d\n", i); return 1; }
    }
    usleep(50000);
    for (const auto &r : results) if (r->settled != 1) { std::fputs("a promise settled twice\n", stderr); return 1; }
    std::puts("ios module: all cases ran");
  }
}
