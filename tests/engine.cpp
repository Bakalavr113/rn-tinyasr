// Deterministic tests of cpp/Engine.hpp against a fake TinyASR C API.
#include "Engine.hpp"
#include "session-fake.hpp"
#include "detector-fake.hpp"
#include <atomic>
#include <cassert>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <new>
#include <thread>
#include <vector>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static std::atomic<size_t> largest{0};  // the largest allocation since it was set to 0
void* operator new(size_t n) {
  if (n > largest) largest = n;
  if (void* p = std::malloc(n)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, size_t) noexcept { std::free(p); }

struct tinyasr_models {};
struct tinyasr_file {};

struct Fake {
  uint32_t version = 10;
  bool failLoad = false, failFile = false;
  std::string reply = R"([{"text":"a"}])";
  int loads = 0, frees = 0, files = 0, pushes = 0, finishes = 0, ready = 0;
  int perPush = 1, perFinish = 1;  // pieces completed by a push and by the finish
  uint32_t threads = 0;
  std::string lang, borrowed, terms;
  uint32_t beam = 0;
  std::vector<float> heard;
  std::vector<std::string> paragraphs;  // every call, "" for none
} fake;

uint32_t tinyasr_version() { return fake.version; }
tinyasr_models* tinyasr_load_file(const char* asr, const char* vad, char* err, size_t n) {
  for (const char* path : {vad, asr}) std::ifstream(path).peek();  // as upstream: opened by path, may block
  assert(fake.loads == fake.frees);  // never two models in memory
  if (fake.failLoad) { std::snprintf(err, n, "bad model"); return nullptr; }
  ++fake.loads;
  return new tinyasr_models;
}
void tinyasr_free(tinyasr_models* m) {
  assert(fake.files == 0);
  assert(fakeSession.active == 0);
  ++fake.frees;
  delete m;
}
void tinyasr_set_threads(tinyasr_models* m, uint32_t n) { assert(m && fake.files == 0); fake.threads = n; }
uint32_t tinyasr_lang_count(const tinyasr_models* m) { assert(m); return 3; }
const char* tinyasr_lang(const tinyasr_models*, uint32_t i) { const char* all[] = {"en", "ru", "uk"}; return all[i]; }
int tinyasr_set_para_file(tinyasr_models* m, const char* path, char* err, size_t n) {
  assert(m);
  assert(fake.files == 0);
  assert(fakeSession.active == 0);
  fake.paragraphs.push_back(path ? path : "");
  if (!path || std::string(path) != "bad.tpar") return 1;
  std::snprintf(err, n, "bad paragraphs");
  return 0;
}
tinyasr_file* tinyasr_file_new(const tinyasr_models* m, const char* lang, uint32_t beam, char* err, size_t n) {
  assert(m);
  fake.beam = beam;
  fake.terms.clear();
  if (fake.failFile) { std::snprintf(err, n, "bad language"); return nullptr; }
  fake.lang = lang;
  ++fake.files;
  return new tinyasr_file;
}
void tinyasr_file_set_context(tinyasr_file* f, const char* title, const char* about, const char* caption, float score) {
  assert(f && !about && !caption && score == 0);
  assert(fake.heard.empty());
  fake.terms = title;
}
void tinyasr_file_free(tinyasr_file* f) { --fake.files; delete f; }
void tinyasr_file_push(tinyasr_file* f, const float* p, size_t n) {
  assert(f);
  assert(n > 0);
  assert(n <= 16000);
  assert(fake.finishes == 0);
  assert(fake.ready == 0);
  ++fake.pushes;
  fake.ready += fake.perPush;
  fake.heard.insert(fake.heard.end(), p, p + n);
}
void tinyasr_file_finish(tinyasr_file* f) { assert(f && fake.ready == 0); ++fake.finishes; fake.ready += fake.perFinish; }
const char* tinyasr_file_next(tinyasr_file* f) {
  assert(f);
  fake.borrowed.assign(fake.borrowed.size(), '#');  // the previous string is no longer valid
  if (fake.ready == 0) return nullptr;
  --fake.ready;
  fake.borrowed = fake.reply;
  return fake.borrowed.c_str();
}
// as upstream: trailing silence is never reached
float tinyasr_file_position(const tinyasr_file* f) { assert(f); return 0.9f * fake.heard.size() / 16000.f; }

static const std::string kPiece = R"([{"type":"commit","words":[{"text":"a"}]}])";

static void write(const std::string& bytes) { std::ofstream("test.pcm", std::ios::binary) << bytes; }
static std::string run(tiny::Engine& e, size_t bytes = 2, const char* model = "a", const char* vad = "vad",
                       const tiny::Progress& progress = {}) {
  write(std::string(bytes, '\0'));
  fake.pushes = fake.finishes = fake.ready = 0;
  fake.heard.clear();
  return e.run(model, vad, "uk", "test.pcm", progress);
}
template <class F> static void fails(const std::string& expected, F&& f) {
  try { f(); } catch (const std::runtime_error& ex) {
    assert(ex.what() == expected);
    assert(fake.files == 0);
    return;
  }
  assert(false);
}

static void rejectsBadPcm() {
  fake = {};
  tiny::Engine e;
  for (size_t size : {0, 3}) fails("E_PCM", [&] { run(e, size); });
  assert(fake.loads == 0);
}
static void feedsScaledSamplesInChunks() {
  fake = {};
  tiny::Engine e;
  write(std::string("\x00\x40\x00\x80\x00\x00", 6));  // 16384, -32768, 0
  assert(e.run("a", "vad", "uk", "test.pcm") == "[" + kPiece + "," + kPiece + "]");
  assert((fake.heard == std::vector<float>{0.5f, -1.f, 0.f}));
  assert(fake.lang == "uk");
#ifdef __APPLE__
  assert(fake.threads >= 1);  // the fast cores of this computer
  assert(fake.threads <= 4);
#else
  assert(fake.threads == 1);
#endif
}
// The engine ignores terms with beam 1.
static void listensForTermsWithAWiderBeam() {
  fake = {};
  tiny::Engine e;
  run(e);
  assert(fake.beam == 1 && fake.terms.empty());
  fake.heard.clear();
  fake.finishes = 0;
  e.run("a", "vad", "uk", "test.pcm", {}, 0, "Ґонта . Durov");
  assert(fake.beam == 4 && fake.terms == "Ґонта . Durov");
  for (const auto& terms : {std::string("a\0b", 3), std::string(65537, 'a')}) {
    fails("E_SESSION bad terms", [&] { e.run("a", "vad", "uk", "test.pcm", {}, 0, terms); });
    fails("E_SESSION bad terms", [&] { e.begin(1, "a", "vad", "uk", terms); });
  }
  e.begin(2, "a", "vad", "uk");
  assert(fakeSession.beam == 1 && fakeSession.terms.empty());
  e.discard();
  e.begin(3, "a", "vad", "uk", "Durov");
  assert(fakeSession.beam == 4 && fakeSession.terms == "Durov");
  fakeSession.push = [](size_t) { return "[]"; };
  const std::vector<int16_t> second(16000);
  const int before = fakeSession.created;
  for (int i = 0; i < 31; ++i) e.push(3, second.data(), second.size());
  assert(fakeSession.created == before + 1);  // replaced after silence: the next one knows the terms too
  assert(fakeSession.beam == 4 && fakeSession.terms == "Durov");
  e.discard();
  fakeSession.push = nullptr;
}
static void readsRecordingsOfAnyLength() {
  fake = {};
  tiny::Engine e;
  run(e, 95 * 32000 + 2);  // 95 s and one sample
  assert(fake.pushes == 96 && fake.finishes == 1 && fake.files == 0);
  assert(fake.heard.size() == 95 * 16000 + 1);
}
static void reloadsOnlyWhenAPathChanges() {
  fake = {};
  {
    tiny::Engine e;
    run(e); run(e);
    assert(fake.loads == 1);
    run(e, 2, "b");
    assert(fake.loads == 2);
    run(e, 2, "b", "vad2");
    assert(fake.loads == 3);
    e.release(); e.release();
    assert(fake.frees == 3);
    run(e);
  }
  assert(fake.loads == 4 && fake.frees == 4);
}
static void forgetsOnlyTheNamedModel() {
  fake = {};
  tiny::Engine e;
  e.forget("");
  run(e);
  e.forget("b");
  assert(fake.frees == 0);
  e.forget("a");
  assert(fake.frees == 1 && std::string(e.state()) == "unloaded");
  run(e);
  assert(fake.loads == 2);
}
static void reportsProgress() {
  fake = {};
  tiny::Engine e;
  std::vector<double> seen;
  run(e, 4 * 32000, "a", "vad", [&](double p) { seen.push_back(p); return true; });
  assert(seen.size() >= 5);
  assert(seen.front() == 0);
  assert(seen.back() == 1);
  for (size_t i = 1; i < seen.size(); ++i) assert(seen[i] >= seen[i - 1] && seen[i] <= 1);
}
static void stopsWhenAskedAndKeepsTheModel() {
  fake = {};
  tiny::Engine e;
  fails("E_CANCELLED", [&] { run(e, 10 * 32000, "a", "vad", [](double) { return false; }); });
  assert(fake.pushes == 0);
  fails("E_CANCELLED", [&] { run(e, 10 * 32000, "a", "vad", [](double p) { return p < 0.3; }); });
  assert(fake.pushes == 4 && fake.finishes == 0);
  run(e);
  assert(fake.loads == 1);
}
static void refusesAllWorkOnceStopped() {
  fake = {};
  tiny::Engine e;
  fails("E_CANCELLED", [&] { run(e, 10 * 32000, "a", "vad", [&](double p) { if (p > 0) e.stop(); return true; }); });
  assert(fake.pushes == 1);
  e.release();
  fails("E_CANCELLED", [&] { run(e); });
  assert(fake.loads == 1);  // no model is loaded for work nobody waits for
}
static void rejectsARecordingThatShrinksWhileRead() {
  fake = {};
  tiny::Engine e;
  fails("E_READ", [&] {
    run(e, 10 * 32000, "a", "vad", [](double) { std::filesystem::resize_file("test.pcm", 32000); return true; });
  });
  assert(fake.finishes == 0);
  run(e);
  assert(fake.loads == 1);
}
static void reportsFailuresAndRecovers() {
  fake = {};
  tiny::Engine e;
  fake.version = 9;
  fails("E_ABI", [&] { run(e); });
  fake.version = 10;
  fake.failLoad = true;
  fails("E_MODEL bad model", [&] { run(e); });
  fake.failLoad = false;
  fake.failFile = true;
  fails("E_SESSION bad language", [&] { run(e); });
  fake.failFile = false;
  fake.reply = std::string(600 * 1024, ' ');
  fails("E_OUTPUT_LIMIT", [&] { run(e); });
  fake.reply = "[]";
  assert(run(e) == R"([[{"type":"commit","words":[]}],[{"type":"commit","words":[]}]])");
}

// Runs in a child process with a deadline: a blocked open() cannot be interrupted from inside.
template <class F> static void returnsInTime(F&& f) {
  std::fflush(nullptr);
  const pid_t child = fork();
  assert(child >= 0);
  if (!child) {
    alarm(5);
    f();
    _exit(0);
  }
  int status = 0;
  assert(waitpid(child, &status, 0) == child);
  assert(status == 0);
}
static int nextDescriptor() { const int fd = dup(0); close(fd); return fd; }
static void neverWaitsForAPipe() {
  std::filesystem::remove("pipe");
  std::filesystem::remove("link");
  assert(mkfifo("pipe", 0600) == 0);
  std::filesystem::create_symlink("pipe", "link");
  for (const char* pipe : {"pipe", "link"}) {
    returnsInTime([&] {
      fake = {};
      tiny::Engine e;
      const int fd = nextDescriptor();
      fails("E_PCM", [&] { e.run("a", "vad", "uk", pipe); });
      assert(fake.loads == 0);
      assert(nextDescriptor() == fd);
      run(e);
    });
    returnsInTime([&] {
      fake = {};
      tiny::Engine e;
      run(e);
      fails("E_MODEL model file: not a regular file", [&] { run(e, 2, pipe); });
      assert(fake.loads == fake.frees);
      run(e);
    });
    returnsInTime([&] {
      fake = {};
      tiny::Engine e;
      fails("E_MODEL vad file: not a regular file", [&] { run(e, 2, "a", pipe); });
      run(e);
      assert(fake.loads == 1);
    });
  }
  std::filesystem::remove("pipe");
  std::filesystem::remove("link");
}
static void acceptsRegularFilesOnly() {
  fake = {};
  tiny::Engine e;
  const int fd = nextDescriptor();
  std::filesystem::create_directory("folder");
  fails("E_PCM", [&] { e.run("a", "vad", "uk", "folder"); });
  fails("E_PCM", [&] { e.run("a", "vad", "uk", "missing"); });
  assert(fake.loads == 0);
  const std::string name = "folder/запис 🙂.pcm";
  std::ofstream(name, std::ios::binary) << std::string(4, '\0');
  std::filesystem::create_symlink("запис 🙂.pcm", "folder/link");
  for (const auto& path : {name, std::string("folder/link")}) {
    fake.finishes = 0;
    fake.heard.clear();
    e.run(name, name, "uk", path);  // models are regular files too
    assert(fake.heard.size() == 2);
  }
  assert(nextDescriptor() == fd);
  std::filesystem::remove_all("folder");
}
static void limitsTheVadFile() {
  fake = {};
  tiny::Engine e;
  std::ofstream("big").put('x');
  std::filesystem::resize_file("big", 16 * 1024 * 1024);
  run(e, 2, "a", "big");
  std::filesystem::resize_file("big", 16 * 1024 * 1024 + 1);
  run(e, 2, "big", "vad");  // only the VAD file is read into memory whole
  fails("E_MODEL vad file: larger than 16 MiB", [&] { run(e, 2, "a", "big"); });
  assert(fake.loads == 2);
  assert(fake.frees == 2);
  run(e);
  std::filesystem::remove("big");
}
static std::string pieces(int n) {
  std::string all = "[";
  for (int i = 0; i < n; ++i) all += (i ? "," : "") + kPiece;
  return all + "]";
}
static void joinsAnyNumberOfPieces() {
  for (int push : {0, 1, 3}) for (int finish : {0, 1, 3}) {
    fake = {};
    fake.perPush = push;
    fake.perFinish = finish;
    tiny::Engine e;
    double last = -1;
    assert(run(e, 2 * 32000, "a", "vad", [&](double p) { last = p; return true; }) == pieces(2 * push + finish));
    assert(last == 1);  // also when the recording ends in silence and nothing is recognized
  }
}
static void limitsTheOutput() {
  const size_t limit = 1024 * 1024;  // before the closing bracket
  fake = {};
  const size_t extra = pieces(1).size() - 1 - fake.reply.size();
  fake.perFinish = 0;
  tiny::Engine e;
  fake.reply = std::string(limit - extra, ' ');
  assert(run(e).size() == limit + 1);
  fake.reply += ' ';
  fails("E_OUTPUT_LIMIT", [&] { run(e); });
  fake.reply = "[]";
  run(e);
  assert(fake.loads == 1);
}
static void returnsTheOutputWithoutACopy() {
  fake = {};
  fake.perFinish = 0;
  fake.reply = std::string(900 * 1024, ' ');
  tiny::Engine e;
  const auto out = run(e, 2, "a", "vad", [](double p) { if (p == 1) largest = 0; return true; });
  assert(out.size() > 900 * 1024);
  assert(largest < 4096);
}

static const std::string kEmpty = R"([{"type":"partial","open":[],"tail":[]}])";
static const std::string kPartial = R"([{"type":"partial","open":[{"text":"a"}],"tail":[]}])";
static std::string batchAt(const char* offset, const std::string& events) {
  return std::string("{\"offset\":") + offset + ",\"events\":" + events + "}";
}
static void begin(tiny::Engine& e, int id) {
  fake = {};
  fakeSession = {};
  e.begin(id, "a", "vad", "uk");
}
static void feedsLiveAudioAndOwnsTheSession() {
  tiny::Engine e;
  begin(e, 7);
  assert(fakeSession.active == 1 && e.live() == 7);
  const int16_t pcm[] = {16384, -32768};
  e.push(7, pcm, 2);
  assert((fakeSession.heard == std::vector<float>{0.5f, -1.f}));
  fails("E_PCM", [&] { e.push(7, pcm, 0); });
  fails("E_SESSION", [&] { e.push(8, pcm, 2); });
  fails("E_SESSION", [&] { e.finish(8); });
  fails("E_BUSY", [&] { e.begin(8, "a", "vad", "uk"); });
  fails("E_BUSY", [&] { run(e); });
  assert(e.live() == 7);
  assert(e.finish(7) == "[" + batchAt("0.0000", kPiece) + "]");
  assert(fakeSession.active == 0);
  assert(e.live() == 0);
  fails("E_SESSION", [&] { e.push(7, pcm, 2); });
  e.begin(9, "a", "vad", "uk");
  e.discard();
  assert(fakeSession.active == 0);
  assert(e.live() == 0);
  assert(fake.loads == 1);
  for (const char* language : {"", "uk,en"})
    fails("E_SESSION expected one language", [&] { e.begin(10, "a", "vad", language); });
  e.release();
  { tiny::Engine dropped; dropped.begin(1, "a", "vad", "uk"); }  // frees the session before its model
  assert(fakeSession.active == 0);
}
static void reportsBatchesWithoutNoise() {
  tiny::Engine e;
  begin(e, 1);
  const std::vector<int16_t> pcm(40000);
  int call = 0;
  fakeSession.push = [&](size_t) { return ++call == 1 ? kEmpty : call == 2 ? kPartial : kEmpty; };
  // Three pushes of a second at most: the empty start is no news, the withdrawn words are.
  assert(e.push(1, pcm.data(), pcm.size()) ==
         "[" + batchAt("0.0000", kPartial) + "," + batchAt("0.0000", kEmpty) + "]");
  assert(call == 3);
  fakeSession.push = [](size_t) { return std::string("[]"); };
  assert(e.push(1, pcm.data(), 1) == "[]");
  fakeSession.push = [](size_t) { return std::string(1024 * 1024 + 1, ' '); };
  fails("E_OUTPUT_LIMIT", [&] { e.push(1, pcm.data(), 1); });
}
static void replacesAQuietSession() {
  tiny::Engine e;
  begin(e, 1);
  std::vector<int16_t> second(16000);
  fakeSession.push = [](size_t) { return std::string("[]"); };
  for (int i = 0; i < 29; ++i) e.push(1, second.data(), second.size());
  assert(fakeSession.created == 1);
  second.back() = 16384;
  e.push(1, second.data(), second.size());
  // The new session has heard the last two seconds, so a word that was just beginning is not lost.
  assert(fakeSession.created == 2 && fakeSession.active == 1 && fakeSession.finishes == 0);
  assert(fakeSession.heard.size() == 32000 && fakeSession.heard.back() == 0.5f);
  fakeSession.push = [](size_t) { return kPiece; };
  assert(e.push(1, second.data(), 100) == "[" + batchAt("28.0000", kPiece) + "]");
  // An hour of silence keeps two seconds.
  fakeSession.push = [](size_t) { return std::string("[]"); };
  size_t most = 0;
  for (int i = 0; i < 3600; ++i) { e.push(1, second.data(), 16000); most = std::max(most, fakeSession.heard.size()); }
  assert(most <= 32 * 16000);
  assert(fakeSession.active == 1);
}
static void finishesWordsThatStoppedChanging() {
  tiny::Engine e;
  begin(e, 1);
  const std::vector<int16_t> second(16000);
  fakeSession.push = [](size_t) { return kPartial; };
  e.push(1, second.data(), second.size());
  fakeSession.push = [](size_t) { return std::string("[]"); };
  std::string all;
  for (int i = 0; i < 30; ++i) all += e.push(1, second.data(), second.size());
  assert(all.find(batchAt("0.0000", kPiece)) != std::string::npos);
  assert(fakeSession.finishes == 1 && fakeSession.created == 2);
  assert(fakeSession.heard.empty());  // nothing is heard twice once it has become words
  fakeSession.push = [](size_t) { return kPiece; };
  assert(e.push(1, second.data(), 1) == "[" + batchAt("31.0000", kPiece) + "]");
  // Words that the finish withdraws are news too.
  e.discard();
  begin(e, 2);
  fakeSession.last = kEmpty;
  fakeSession.push = [](size_t) { return kPartial; };
  e.push(2, second.data(), second.size());
  fakeSession.push = [](size_t) { return std::string("[]"); };
  all.clear();
  for (int i = 0; i < 30; ++i) all += e.push(2, second.data(), second.size());
  assert(all.find(batchAt("0.0000", kEmpty)) != std::string::npos);
}
static void cancelsOnlyTheNamedWork() {
  tiny::Engine e;
  begin(e, 5);
  const int16_t pcm[] = {1};
  e.cancel(4);
  e.push(5, pcm, 1);
  e.cancel(5);
  fails("E_CANCELLED", [&] { e.push(5, pcm, 1); });
  fails("E_CANCELLED", [&] { e.finish(5); });
  e.discard();
  write(std::string(10 * 32000, '\0'));
  const int pushes = fake.pushes;
  fails("E_CANCELLED", [&] {
    e.run("a", "vad", "uk", "test.pcm", [&](double p) { if (p > 0) e.cancel(6); return true; }, 6);
  });
  assert(fake.pushes == pushes + 1);
  fake.ready = 0;
  e.cancel(7);  // before it starts: nothing is loaded
  const int loads = fake.loads;
  fails("E_CANCELLED", [&] { e.load(7, "b", "vad"); });
  assert(fake.loads == loads);
  e.load(8, "b", "vad");
  assert(fake.loads == loads + 1);
  // A late cancel of older work does not undo this one.
  e.release();
  begin(e, 9);
  e.cancel(9);
  for (int old = 1; old < 9; ++old) e.cancel(old);
  fails("E_CANCELLED", [&] { e.push(9, pcm, 1); });
}
static void tellsTheStateOfTheModel() {
  fake = {};
  tiny::Engine e;
  const auto is = [&](const char* s) { return std::string(e.state()) == s; };
  assert(is("unloaded"));
  e.load(1, "a", "vad");
  assert(is("ready"));
  fake.failLoad = true;
  fails("E_MODEL bad model", [&] { e.load(2, "b", "vad"); });
  assert(is("unloaded"));
  fake.failLoad = false;
  e.load(3, "a", "vad");
  e.release();
  assert(is("unloaded"));
}
static void listensUntilTheEnd() {
  tiny::Engine e;
  begin(e, 1);
  fakeSession.push = [](size_t) { return kPartial; };
  e.capture.begin();
  // Uneven blocks go around the ring several times; every sample arrives once and in order.
  constexpr int total = 400000;
  std::thread microphone([&] {
    std::vector<int16_t> block;
    for (int at = 0; at < total;) {
      block.clear();
      for (int n = 1 + at % 4801; n && at < total; --n) block.push_back(int16_t(at++ % 30000));
      while (fakeSession.count + 60000 < at) std::this_thread::yield();  // not faster than the ring allows
      e.capture.push(block.data(), block.size());
    }
    e.capture.close("stopped");
    e.capture.close("interrupted");  // the first reason counts
  });
  int news = 0;
  const auto end = e.listen(1, [&](const std::string& batches) {
    ++news;
    assert(batches == "[" + batchAt("0.0000", kPartial) + "]");
  });
  microphone.join();
  assert(end == R"({"reason":"stopped","batches":[)" + batchAt("0.0000", kPiece) + "]}");
  assert(news > 0);
  assert(fakeSession.heard.size() == total);
  for (int i = 0; i < total; ++i) assert(fakeSession.heard[i] == (i % 30000) / 32768.f);
  assert(e.live() == 0);

  // cancel() and stop() end the wait for audio.
  for (bool stop : {false, true}) {
    const int id = 2 + stop;
    e.begin(id, "a", "vad", "uk");
    e.capture.begin();
    std::thread other([&] { stop ? e.stop() : e.cancel(id); });
    fails("E_CANCELLED", [&] { e.listen(id, [](const std::string&) {}); });
    other.join();
    e.discard();
  }
}
static void endsARecordingThatOverflows() {
  tiny::Engine e;
  begin(e, 1);
  e.capture.begin();
  const std::vector<int16_t> second(16000, 1);
  for (int i = 0; i < 12; ++i) e.capture.push(second.data(), second.size());
  int heardAtTheEnd = -1;
  const auto end = e.listen(1, [](const std::string&) {}, [&] {
    assert(heardAtTheEnd == -1);  // once
    heardAtTheEnd = fakeSession.count;
  });
  assert(heardAtTheEnd == 0);  // the microphone is told before the rest is recognized
  assert(end.find(R"({"reason":"overrun")") == 0);
  assert(fakeSession.heard.size() == tiny::CaptureBuffer::capacity);  // what came before the gap is recognized
}
static void decodesBase64() {
  using V = std::vector<int16_t>;
  assert(tiny::fromBase64("AIA=") == V{-32768});
  assert((tiny::fromBase64("AQD//w==") == V{1, -1}));
  assert((tiny::fromBase64("AQD//wIA") == V{1, -1, 2}));
  for (const char* bad : {"", "AIA", "AA==", "A*A=", "====", "AI\xFF="}) fails("E_PCM", [&] { tiny::fromBase64(bad); });
}
static std::vector<int16_t> tone(double hz, int rate, int channels = 1) {
  std::vector<int16_t> out;
  for (int i = 0; i < rate; ++i)
    for (int c = 0; c < channels; ++c) out.push_back(int16_t(std::lrint(c ? 0 : 16000 * std::sin(2 * M_PI * hz * i / rate))));
  return out;
}
static void resamplesFilesInBlocksOfAnySize() {
  const auto pcm = tone(440, 44100, 2);
  std::vector<float> first;
  for (size_t block : {size_t(44100), size_t(1024), size_t(7)}) {
    fake = {};
    tiny::Engine e;
    double last = 0;
    e.openFile(1, "a", "vad", "uk", 1, [&](double p) { last = p; return true; });
    for (size_t at = 0; at < 44100; at += block)
      e.feed(pcm.data() + 2 * at, std::min(block, 44100 - at), 44100, 2);
    e.closeFile();
    assert(fake.heard.size() == 16000 && last == 1);
    if (first.empty()) first = fake.heard;
    assert(fake.heard == first);
  }
  // The format may change on the way, and the length may be unknown.
  fake = {};
  tiny::Engine e;
  double last = 0;
  e.openFile(2, "a", "vad", "uk", 0, [&](double p) { last = p; return true; });
  e.feed(pcm.data(), 22050, 44100, 2);
  e.feed(pcm.data(), 8000, 16000, 2);
  e.feed(pcm.data(), 8000);
  e.closeFile();
  assert(fake.heard.size() == 24000 && last == 1);
  fails("E_PCM", [&] { e.openFile(3, "a", "vad", "uk", 1); try { e.closeFile(); } catch (...) { e.discard(); throw; } });
  fails("E_PCM", [&] { e.openFile(3, "a", "vad", "uk", 1); try { e.feed(pcm.data(), 1, 4000, 1); } catch (...) { e.discard(); throw; } });
  run(e);
}
// The level of a tone after resampling, in dB of its own level, without the edges.
static double level(double hz, int rate) {
  const auto pcm = tone(hz, rate);
  tiny::Resampler r(rate, 1);
  std::vector<int16_t> out;
  r.add(pcm.data(), pcm.size(), out);
  r.finish(out);
  assert(out.size() == 16000);
  double sum = 0;
  for (int i = 1000; i < 15000; ++i) sum += double(out[i]) * out[i];
  return 20 * std::log10(std::sqrt(sum / 14000) / (16000 / std::sqrt(2)) + 1e-9);
}
static void resamplesWithoutAliasing() {
  for (int rate : {8000, 11025, 22050, 32000, 44100, 48000, 96000, 192000}) {
    for (double hz : {100., 1000., 3000.}) assert(std::abs(level(hz, rate)) < 0.1);
    for (double hz : {9000., 10000., 15000., 20000.}) if (hz < rate / 2) assert(level(hz, rate) < -60);
  }
  assert(std::abs(level(6500, 44100)) < 0.1);
}
static void reportsAboutAHundredSteps() {
  fake = {};
  tiny::Engine e;
  std::vector<double> seen;
  run(e, 1000 * 32000, "a", "vad", tiny::every1Percent([&](double p) { seen.push_back(p); }));
  assert(seen.size() > 50);
  assert(seen.size() <= 102);
  assert(seen.front() == 0);
  assert(seen.back() == 1);
}

static void setsParagraphsWithoutAnotherLoad() {
  fake = {};
  fakeSession = {};
  tiny::Engine e;
  const auto with = [&](const char* paragraphs, const char* model = "a") {
    write(std::string(2, '\0'));
    fake.finishes = fake.ready = 0;
    e.run(model, "vad", "uk", "test.pcm", {}, 0, {}, paragraphs);
  };
  run(e);
  assert(fake.paragraphs.empty());  // nothing to turn off
  with("p.tpar");
  with("p.tpar");
  e.begin(1, "a", "vad", "uk", {}, "p.tpar");
  e.discard();
  assert((fake.paragraphs == std::vector<std::string>{"p.tpar"}));
  e.load(2, "a", "vad");
  run(e);
  e.begin(3, "a", "vad", "uk");
  e.discard();
  assert((fake.paragraphs == std::vector<std::string>{"p.tpar", ""}));
  assert(fake.loads == 1);
  // A bad file ends the work and leaves the model as it was without one.
  fails("E_MODEL paragraphs file: bad paragraphs", [&] { with("bad.tpar"); });
  fails("E_MODEL paragraphs file: bad paragraphs", [&] { with("bad.tpar"); });
  fails("E_MODEL", [&] { e.run("a", "vad", "uk", "test.pcm", {}, 0, {}, std::string("p\0q", 3)); });
  run(e);
  assert(fake.paragraphs.back().empty());
  // Another model starts without.
  with("p.tpar");
  const auto calls = fake.paragraphs.size();
  with("p.tpar", "b");
  assert(fake.paragraphs.size() == calls + 1 && fake.paragraphs.back() == "p.tpar");
  ::mkfifo("pipe.tpar", 0600);
  fails("E_MODEL paragraphs file: not a regular file", [&] { with("pipe.tpar"); });
  std::remove("pipe.tpar");
  { std::ofstream big("big.tpar"); big.seekp(16 * 1024 * 1024); big << 'x'; }
  fails("E_MODEL paragraphs file: larger than 16 MiB", [&] { with("big.tpar"); });
  std::remove("big.tpar");
}
// The engine makes paragraphs when a session finishes, so one with words must not just be dropped.
static void givesParagraphsToAQuietSession() {
  const std::vector<int16_t> second(16000);
  for (bool paragraphs : {false, true}) for (bool spoken : {false, true}) {
    fake = {};
    fakeSession = {};
    tiny::Engine e;
    e.begin(1, "a", "vad", "uk", {}, paragraphs ? "p.tpar" : "");
    fakeSession.push = [&](size_t) { return spoken ? kPiece : std::string("[]"); };
    e.push(1, second.data(), second.size());
    fakeSession.push = [](size_t) { return std::string("[]"); };
    for (int i = 0; i < 30; ++i) e.push(1, second.data(), second.size());
    assert(fakeSession.created == 2);
    assert(fakeSession.finishes == (paragraphs && spoken ? 1 : 0));
    for (int i = 0; i < 60; ++i) e.push(1, second.data(), second.size());
    assert(fakeSession.finishes == (paragraphs && spoken ? 1 : 0));  // the next ones said nothing
  }
}
// A word that begins just before the restart is heard again, unless the finish has made it a word.
static void keepsTheStartOfAWordWithParagraphs() {
  const std::vector<int16_t> second(16000);
  const std::string replace = R"([{"type":"replace","words":[{"text":"a"}]}])";
  for (const auto& last : {std::string("[]"), replace, kPiece}) {
    fake = {};
    fakeSession = {};
    fakeSession.last = last;
    tiny::Engine e;
    e.begin(1, "a", "vad", "uk", {}, "p.tpar");
    fakeSession.push = [](size_t) { return kPiece; };
    e.push(1, second.data(), second.size());
    fakeSession.push = [](size_t) { return std::string("[]"); };
    for (int i = 0; i < 30; ++i) e.push(1, second.data(), second.size());
    assert(fakeSession.created == 2);
    assert(fakeSession.finishes == 1);
    assert(fakeSession.heard.size() == (last == kPiece ? 0 : 32000));
  }
}
// A replace repeats all words of the session. Hours of them must not cost the words themselves.
static void losesParagraphsBeforeWords() {
  tiny::Engine e;
  begin(e, 1);
  const int16_t pcm[] = {1};
  const std::string commit = R"({"type":"commit","words":[{"text":"a"}]})";
  const std::string huge = R"({"type":"replace","words":[)" + std::string(1024 * 1024, ' ') + "]}";
  fakeSession.push = [&](size_t) { return "[" + commit + "," + huge + "]"; };
  assert(e.push(1, pcm, 1) == "[" + batchAt("0.0000", "[" + commit + "]") + "]");
  fakeSession.push = [&](size_t) { return "[" + huge + "]"; };
  assert(e.push(1, pcm, 1) == "[]");
}
static void detectsTheLanguage() {
  fake = {};
  fakeDetector = {};
  std::ofstream("lid") << "detector";
  std::ofstream("lidvad") << "vad";
  std::ofstream("badfile") << "bad";
  std::ofstream("none").flush();
  write(std::string("\x00\x40\x00\x80", 4));
  tiny::Engine e;
  assert(e.detect(1, "lid", "lidvad", "uk,no-Bokmål", "test.pcm") == R"({"language":"uk","probability":0.8750})");
  assert(fakeDetector.candidates == "uk,no-Bokmål" && fakeDetector.heard == 2 && fakeDetector.last == -1.f);
  assert(fakeDetector.active == 0);
  assert(fake.loads == 0);  // nothing stays in memory, and no model is needed
  fakeDetector.result = 0;
  assert(e.detect(2, "lid", "lidvad", "uk", "test.pcm") == "null");
  fakeDetector.result = -1;
  fails("E_SESSION", [&] { e.detect(3, "lid", "lidvad", "uk", "test.pcm"); });
  fakeDetector.result = 1;
  fails("E_MODEL detector file: cannot read", [&] { e.detect(4, "gone", "lidvad", "uk", "test.pcm"); });
  fails("E_MODEL detector file: cannot read", [&] { e.detect(4, ".", "lidvad", "uk", "test.pcm"); });
  fails("E_MODEL detector file: cannot read", [&] { e.detect(4, "none", "lidvad", "uk", "test.pcm"); });
  fails("E_MODEL detector file: not a language detector", [&] { e.detect(4, "badfile", "lidvad", "uk", "test.pcm"); });
  fails("E_MODEL vad file: cannot read", [&] { e.detect(4, "lid", "gone", "uk", "test.pcm"); });
  fails("E_MODEL vad file: not a Silero VAD", [&] { e.detect(4, "lid", "badfile", "uk", "test.pcm"); });
  fails("E_PCM", [&] { e.detect(4, "lid", "lidvad", "uk", "gone.pcm"); });
  for (const std::string& languages : {std::string(), std::string("u\0k", 3), std::string(70000, 'a')})
    fails("E_SESSION bad languages", [&] { e.detect(5, "lid", "lidvad", languages, "test.pcm"); });
  e.cancel(6);
  fails("E_CANCELLED", [&] { e.detect(6, "lid", "lidvad", "uk", "test.pcm"); });
  e.begin(7, "a", "vad", "uk");
  fails("E_BUSY", [&] { e.detect(8, "lid", "lidvad", "uk", "test.pcm"); });
  e.discard();
  assert(fakeDetector.active == 0);
}
static void detectsFromTheFirstMinuteOnly() {
  fakeDetector = {};
  tiny::Engine e;
  // As the platforms do it: decode until nothing more is wanted.
  e.openDetection(1, "lid", "lidvad", "uk");
  const auto pcm = std::vector<int16_t>(2 * 44100, 16384);
  int blocks = 0;
  for (; e.wants() && blocks < 1000; ++blocks) e.feed(pcm.data(), 44100, 44100, 2);
  assert(blocks >= 60 && blocks <= 62);
  assert(e.closeDetection() == R"({"language":"uk","probability":0.8750})");
  assert(fakeDetector.heard == 60 * 16000);
  assert(std::abs(fakeDetector.last - 0.5f) < 0.01f);
  write(std::string(90 * 32000, '\1'));
  e.detect(2, "lid", "lidvad", "uk", "test.pcm");
  assert(fakeDetector.heard == 60 * 16000);
  // Nothing heard, a cancel on the way, and the wrong end.
  e.openDetection(3, "lid", "lidvad", "uk");
  fails("E_PCM", [&] { try { e.closeDetection(); } catch (...) { e.discard(); throw; } });
  e.openDetection(4, "lid", "lidvad", "uk");
  e.cancel(4);
  fails("E_CANCELLED", [&] { try { e.feed(pcm.data(), 100); } catch (...) { e.discard(); throw; } });
  e.openDetection(5, "lid", "lidvad", "uk");
  e.feed(pcm.data(), 100);
  fails("E_SESSION", [&] { e.closeFile(); });
  e.discard();
  fails("E_SESSION", [&] { e.closeDetection(); });
  e.openFile(6, "a", "vad", "uk", 1);
  assert(e.wants());
  try { e.closeDetection(); assert(false); } catch (const std::runtime_error& ex) { assert(!std::strcmp(ex.what(), "E_SESSION")); }
  e.discard();
  assert(fakeDetector.active == 0);
  for (const char* file : {"lid", "lidvad", "badfile", "none"}) std::remove(file);
}

static const std::string kLanguage = R"([{"type":"language","language":"uk","probability":0.8750}])";
struct DetectorFiles {
  DetectorFiles() { std::ofstream("lid") << "detector"; std::ofstream("vad") << "vad"; }
  ~DetectorFiles() { std::remove("lid"); std::remove("vad"); }
};
static void tellsTheWordsOfAFileOnTheWay() {
  fake = {};
  tiny::Engine e;
  const std::vector<int16_t> second(16000);
  assert(e.news().empty());
  e.openFile(1, "a", "vad", "uk", 3);
  assert(e.news().empty());
  e.feed(second.data(), second.size());
  assert(e.news() == "[" + kPiece + "]");
  assert(e.news().empty());
  fake.perPush = 2;
  e.feed(second.data(), second.size());
  assert(e.news() == "[" + kPiece + "," + kPiece + "]");
  e.feed(second.data(), second.size());
  assert(e.closeFile() == pieces(6));  // all of them, told or not
  // Every piece is there when the progress is told.
  fake = {};
  std::string all;
  run(e, 3 * 32000, "a", "vad", [&](double) { all += e.news(); return true; });
  assert(all == "[" + kPiece + "][" + kPiece + "][" + kPiece + "][" + kPiece + "]");
}
static void findsTheLanguageOfAFileBeforeItsWords() {
  DetectorFiles files;
  const std::vector<int16_t> second(16000, 16384);
  for (size_t seconds : {2, 90}) {
    fake = {};
    fakeDetector = {};
    tiny::Engine e;
    e.openFile(1, "a", "vad", "", double(seconds), {}, "Durov", "p.tpar", "lid");
    for (size_t i = 0; i < seconds; ++i) { assert(e.wants()); e.feed(second.data(), second.size()); }
    const auto out = e.closeFile();
    assert(out.find("[" + kLanguage + "," + kPiece) == 0);
    assert(fakeDetector.candidates == "en,ru,uk");  // those of the model
    assert(fakeDetector.heard == std::min<size_t>(seconds, 60) * 16000);
    assert(fakeDetector.asked == 1 && fakeDetector.active == 0);
    assert(fake.lang == "uk" && fake.terms == "Durov" && fake.beam == 4);
    assert(fake.heard.size() == seconds * 16000);  // nothing is lost, nothing is heard twice
  }
  // Nobody speaks: the first language, and no answer.
  fake = {};
  fakeDetector = {};
  fakeDetector.result = 0;
  tiny::Engine e;
  write(std::string(32000, '\0'));
  assert(e.run("a", "vad", "ru,uk", "test.pcm", {}, 1, {}, {}, "lid") == pieces(2));
  assert(fake.lang == "ru" && fakeDetector.candidates == "ru,uk");
  fails("E_MODEL detector file: cannot read", [&] { e.run("a", "vad", "", "test.pcm", {}, 2, {}, {}, "gone"); });
  fails("E_SESSION expected one language", [&] { e.run("a", "vad", "", "test.pcm", {}, 3); });
  e.cancel(4);
  fails("E_CANCELLED", [&] { e.run("a", "vad", "", "test.pcm", {}, 4, {}, {}, "lid"); });
}
static void choosesTheLanguageOnceItIsSure() {
  DetectorFiles files;
  const std::vector<int16_t> half(8000, 16384);
  struct Case { float probability; int halves; };  // the more speech, the less is asked for
  for (const auto& c : {Case{0.9f, 2}, Case{0.8f, 4}, Case{0.7f, 10}, Case{0.1f, 20}}) {
    fake = {};
    fakeSession = {};
    fakeDetector = {};
    fakeDetector.probability = c.probability;
    tiny::Engine e;
    e.begin(1, "a", "vad", "", "Durov", {}, "lid", true);
    assert(e.live() == 1 && fakeSession.created == 0);
    fakeSession.push = [](size_t) { return std::string("[]"); };
    for (int i = 1; i < c.halves; ++i) assert(e.push(1, half.data(), half.size()) == "[]");
    assert(fakeSession.created == 0);
    const auto out = e.push(1, half.data(), half.size());
    assert(out.find("\"language\":\"uk\"") != std::string::npos);
    assert(fakeSession.created == 1 && fakeSession.language == "uk" && fakeSession.terms == "Durov");
    assert(fakeSession.lowCpu == 1 && fakeDetector.active == 0);
    assert(fakeSession.heard.size() == c.halves * 8000u);  // from the first sample on
    e.push(1, half.data(), half.size());
    assert(fakeSession.heard.size() == (c.halves + 1) * 8000u);
    assert(e.finish(1) == "[" + batchAt("0.0000", kPiece) + "]");
  }
}
static void choosesTheLanguageAtThePauseOrTheEnd() {
  DetectorFiles files;
  const std::vector<int16_t> half(8000);
  for (bool pause : {true, false}) {
    fake = {};
    fakeSession = {};
    fakeDetector = {};
    fakeDetector.probability = 0.3f;
    fakeDetector.speech = [](size_t n) { return std::min<size_t>(n, 40000); };
    tiny::Engine e;
    e.begin(1, "a", "vad", "uk,en", {}, {}, "lid");
    std::string out;
    for (int i = 0; i < (pause ? 9 : 6); ++i) out += e.push(1, half.data(), half.size());
    assert((out.find("language") != std::string::npos) == pause);
    out += e.finish(1);
    assert(out.find("\"probability\":0.3000") != std::string::npos && out.find(kPiece) != std::string::npos);
    assert(fakeSession.heard.size() == (pause ? 9 : 6) * 8000u);
    assert(e.live() == 0);
  }
  // Silence before the first word is not kept, and the times stay right.
  fake = {};
  fakeSession = {};
  fakeDetector = {};
  fakeDetector.speech = [](size_t) { return size_t(0); };
  tiny::Engine e;
  e.begin(1, "a", "vad", "", {}, {}, "lid");
  for (int i = 0; i < 200; ++i) assert(e.push(1, half.data(), half.size()) == "[]");
  fakeDetector.speech = [](size_t n) { return n; };
  fakeSession.push = [](size_t) { return std::string("[]"); };
  const auto out = e.push(1, half.data(), half.size());
  assert(out.find(kLanguage) != std::string::npos);
  assert(fakeSession.heard.size() <= 31 * 16000);
  const double offset = std::stod(out.substr(out.find("offset\":") + 8));
  assert(offset == 100.5 - fakeSession.heard.size() / 16000.);
  e.discard();
  // Nobody speaks at all: no words in no language.
  fakeDetector.speech = [](size_t) { return size_t(0); };
  fakeDetector.result = 0;
  fakeSession.last = "[]";
  for (int halves : {0, 3}) {
    e.begin(2, "a", "vad", "", {}, {}, "lid");
    fails("E_BUSY", [&] { e.begin(3, "a", "vad", "uk"); });
    for (int i = 0; i < halves; ++i) e.push(2, half.data(), half.size());
    assert(e.finish(2) == "[]");
    assert(e.live() == 0);
    assert(fakeSession.active == 0);
    assert(fakeDetector.active == 0);
  }
  e.begin(4, "a", "vad", "", {}, {}, "lid");
  e.discard();
  assert(fakeDetector.active == 0);
  assert(e.live() == 0);
}
static void stopsByItselfAfterTheLastWord() {
  const std::string done = R"([{"type":"commit","words":[{"text":"a"}]},{"type":"eou","at":1.5,"p":0.93}])";
  const std::string open = R"([{"type":"partial","open":[{"text":"a"}],"tail":[]},{"type":"eou","at":1.5,"p":0.07}])";
  struct Case { std::string news; double quiet; };
  for (const auto& c : {Case{done, 1.5}, Case{open, 4}, Case{"[]", 10}}) for (bool autoStop : {true, false}) {
    tiny::Engine e;
    begin(e, 1);
    e.capture.begin();
    int pushes = 0;
    int newsAt = 0;
    fakeSession.push = [&](size_t) {
      if (++pushes != 5) return std::string("[]");
      if (c.news != "[]") newsAt = fakeSession.count;
      return c.news;
    };
    std::thread microphone([&] {
      const std::vector<int16_t> tenth(1600);
      for (int i = 0; i < 200 && !e.capture.closed(); ++i) {
        while (fakeSession.count + 16000 < i * 1600 && !e.capture.closed()) std::this_thread::yield();
        e.capture.push(tenth.data(), tenth.size());
      }
      e.capture.close("stopped");
    });
    int closed = 0;
    const auto end = e.listen(1, [](const std::string&) {}, [&] { ++closed; }, autoStop);
    microphone.join();
    assert(closed == 1);
    assert(end.find(autoStop ? R"({"reason":"silence")" : R"({"reason":"stopped")") == 0);
    if (!autoStop) { assert(fakeSession.count == 320000); continue; }
    const double quiet = (fakeSession.count - newsAt) / 16000.;
    assert(quiet >= c.quiet);
    assert(quiet <= c.quiet + 2.2);  // the last block and what waited in the buffer
  }
}
// Pushes tenths of a second until the recording ends by itself; how many seconds that took.
static double stopsAfter(tiny::Engine& e, int id) {
  e.capture.begin();
  std::atomic<int> taken{0};
  std::thread microphone([&] {
    const std::vector<int16_t> tenth(1600);
    for (int i = 0; i < 400 && !e.capture.closed(); ++i) {
      e.capture.push(tenth.data(), tenth.size());
      ++taken;
      std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    e.capture.close("stopped");
  });
  const auto end = e.listen(id, [](const std::string&) {}, {}, true);
  microphone.join();
  assert(end.find(R"({"reason":"silence")") == 0);
  return taken / 10.;
}
static void waitsForASpeakerWhoseLanguageIsUnclear() {
  DetectorFiles files;
  fake = {};
  fakeSession = {};
  fakeDetector = {};
  fakeDetector.probability = 0.3f;
  // Silence for 8.5 s, then 4 s of speech in no clear language.
  size_t last = 0, heard = 0;
  fakeDetector.speech = [&](size_t n) {
    heard += n > last ? n - last : 8000;  // silence is dropped from the front
    last = n;
    return heard <= 136000 ? size_t(0) : std::min<size_t>({heard - 136000, 64000, n});
  };
  fakeSession.push = [](size_t) { return std::string("[]"); };
  tiny::Engine e;
  e.begin(1, "a", "vad", "", {}, {}, "lid");
  assert(stopsAfter(e, 1) >= 13);
}
static void keepsAShortWordBeforeALongSilence() {
  DetectorFiles files;
  fake = {};
  fakeSession = {};
  fakeDetector = {};
  fakeDetector.speech = [](size_t n) { return std::min<size_t>(n, 12800); };
  fakeSession.push = [](size_t) { return std::string("[]"); };
  tiny::Engine e;
  e.begin(1, "a", "vad", "", {}, {}, "lid");
  const std::vector<int16_t> half(8000);
  for (int i = 0; i < 70; ++i) e.push(1, half.data(), half.size());
  assert(fakeSession.created >= 1);
  assert(fakeSession.count >= 35 * 16000);
}
// The detector does not count a word under a quarter of a second as speech.
static void keepsAWordTooShortForTheDetector() {
  DetectorFiles files;
  fake = {};
  fakeSession = {};
  fakeDetector = {};
  fakeDetector.speech = [](size_t) { return size_t(0); };
  fakeSession.push = [](size_t) { return std::string("[]"); };
  tiny::Engine e;
  e.begin(1, "a", "vad", "", {}, {}, "lid");
  const std::vector<int16_t> half(8000);
  for (int i = 0; i < 21; ++i) e.push(1, half.data(), half.size());
  e.finish(1);
  assert(fakeSession.count == 21 * 8000);
}
static void waitsLongerOnceTheNextSentenceBegan() {
  fakeSession = {};
  tiny::Engine e;
  begin(e, 1);
  int pushes = 0;
  fakeSession.push = [&](size_t) {
    ++pushes;
    if (pushes == 2) return std::string(R"([{"type":"commit","words":[{"text":"a"}]},{"type":"eou","at":1.5,"p":0.93}])");
    if (pushes == 4) return std::string(R"([{"type":"partial","open":[{"text":"b"}],"tail":[]}])");
    return std::string("[]");
  };
  assert(stopsAfter(e, 1) >= 4);
}

int main() {
  neverWaitsForAPipe();
  acceptsRegularFilesOnly();
  limitsTheVadFile();
  joinsAnyNumberOfPieces();
  limitsTheOutput();
  returnsTheOutputWithoutACopy();
  rejectsBadPcm();
  feedsScaledSamplesInChunks();
  listensForTermsWithAWiderBeam();
  readsRecordingsOfAnyLength();
  reloadsOnlyWhenAPathChanges();
  forgetsOnlyTheNamedModel();
  reportsProgress();
  stopsWhenAskedAndKeepsTheModel();
  refusesAllWorkOnceStopped();
  rejectsARecordingThatShrinksWhileRead();
  reportsFailuresAndRecovers();
  std::remove("test.pcm");
  feedsLiveAudioAndOwnsTheSession();
  reportsBatchesWithoutNoise();
  replacesAQuietSession();
  finishesWordsThatStoppedChanging();
  cancelsOnlyTheNamedWork();
  tellsTheStateOfTheModel();
  listensUntilTheEnd();
  endsARecordingThatOverflows();
  decodesBase64();
  resamplesFilesInBlocksOfAnySize();
  resamplesWithoutAliasing();
  reportsAboutAHundredSteps();
  setsParagraphsWithoutAnotherLoad();
  givesParagraphsToAQuietSession();
  keepsTheStartOfAWordWithParagraphs();
  losesParagraphsBeforeWords();
  detectsTheLanguage();
  detectsFromTheFirstMinuteOnly();
  tellsTheWordsOfAFileOnTheWay();
  findsTheLanguageOfAFileBeforeItsWords();
  choosesTheLanguageOnceItIsSure();
  choosesTheLanguageAtThePauseOrTheEnd();
  stopsByItselfAfterTheLastWord();
  waitsForASpeakerWhoseLanguageIsUnclear();
  keepsAShortWordBeforeALongSilence();
  keepsAWordTooShortForTheDetector();
  waitsLongerOnceTheNextSentenceBegan();
  std::puts("engine: all cases ran");
}
