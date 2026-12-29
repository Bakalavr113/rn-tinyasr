// Deterministic tests of cpp/Engine.hpp against a fake TinyASR C API.
#include "Engine.hpp"
#include <cassert>
#include <cstdio>
#include <vector>

struct tinyasr_models {};
struct tinyasr_session {};

struct Fake {
  uint32_t version = 10;
  bool failLoad = false, failSession = false, failPush = false, failFinish = false;
  std::string reply = "[]";
  int loads = 0, frees = 0, sessions = 0, pushes = 0;
  uint32_t threads = 0;
  std::string lang;
  std::vector<float> heard;
} fake;

uint32_t tinyasr_version() { return fake.version; }
tinyasr_models* tinyasr_load_file(const char*, const char*, char* err, size_t n) {
  assert(fake.loads == fake.frees);  // never two models in memory
  if (fake.failLoad) { std::snprintf(err, n, "bad model"); return nullptr; }
  ++fake.loads;
  return new tinyasr_models;
}
void tinyasr_free(tinyasr_models* m) { assert(fake.sessions == 0); ++fake.frees; delete m; }
void tinyasr_set_threads(tinyasr_models* m, uint32_t n) { assert(m); fake.threads = n; }
tinyasr_session* tinyasr_session_new(const tinyasr_models* m, const char* lang, double (*)(), uint32_t beam,
                                     int low, char* err, size_t n) {
  assert(m && beam == 1 && low == 1);
  if (fake.failSession) { std::snprintf(err, n, "bad language"); return nullptr; }
  fake.lang = lang;
  ++fake.sessions;
  return new tinyasr_session;
}
void tinyasr_session_free(tinyasr_session* s) { --fake.sessions; delete s; }
const char* tinyasr_session_push(tinyasr_session* s, const float* p, size_t n) {
  assert(s && n > 0 && n <= 4000);
  ++fake.pushes;
  fake.heard.insert(fake.heard.end(), p, p + n);
  return fake.failPush ? nullptr : fake.reply.c_str();
}
const char* tinyasr_session_finish(tinyasr_session* s) {
  assert(s);
  return fake.failFinish ? nullptr : fake.reply.c_str();
}

static void write(const std::string& bytes) { std::ofstream("test.pcm", std::ios::binary) << bytes; }
static std::string run(tiny::Engine& e, size_t bytes = 2, const char* model = "a", const char* vad = "vad") {
  write(std::string(bytes, '\0'));
  return e.run(model, vad, "uk", "test.pcm");
}
template <class F> static void fails(const std::string& expected, F&& f) {
  try { f(); } catch (const std::runtime_error& ex) {
    assert(ex.what() == expected);
    assert(fake.sessions == 0);
    return;
  }
  assert(false);
}

static void rejectsBadPcm() {
  fake = {};
  tiny::Engine e;
  for (size_t size : {0, 3, 960002}) fails("E_PCM", [&] { run(e, size); });
  assert(fake.loads == 0);
}
static void feedsScaledSamplesInChunks() {
  fake = {};
  tiny::Engine e;
  write(std::string("\x00\x40\x00\x80\x00\x00", 6));  // 16384, -32768, 0
  e.run("a", "vad", "uk", "test.pcm");
  assert((fake.heard == std::vector<float>{0.5f, -1.f, 0.f}));
  assert(fake.lang == "uk" && fake.threads == 1);
  assert(run(e, 8002) == "[[],[],[]]");
  fake.pushes = 0;
  run(e, 960000);
  assert(fake.pushes == 120 && fake.sessions == 0);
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
static void reportsFailuresAndRecovers() {
  fake = {};
  tiny::Engine e;
  fake.version = 9;
  fails("E_ABI", [&] { run(e); });
  fake.version = 10;
  fake.failLoad = true;
  fails("E_MODEL bad model", [&] { run(e); });
  fake.failLoad = false;
  fake.failSession = true;
  fails("E_SESSION bad language", [&] { run(e); });
  fake.failSession = false;
  fake.failPush = true;
  fails("E_DECODE", [&] { run(e); });
  fake.failPush = false;
  fake.failFinish = true;
  fails("E_DECODE", [&] { run(e); });
  fake.failFinish = false;
  fake.reply = std::string(600 * 1024, ' ');
  fails("E_OUTPUT_LIMIT", [&] { run(e); });
  fake.reply = "[]";
  assert(run(e) == "[[],[]]");
}

int main() {
  rejectsBadPcm();
  feedsScaledSamplesInChunks();
  reloadsOnlyWhenAPathChanges();
  reportsFailuresAndRecovers();
  std::remove("test.pcm");
  std::puts("engine: all cases ran");
}
