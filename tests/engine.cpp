// Deterministic tests of cpp/Engine.hpp against a fake TinyASR C API.
#include "Engine.hpp"
#include <cassert>
#include <cstdio>
#include <filesystem>
#include <vector>

struct tinyasr_models {};
struct tinyasr_file {};

struct Fake {
  uint32_t version = 10;
  bool failLoad = false, failFile = false;
  std::string reply = R"([{"text":"a"}])";
  int loads = 0, frees = 0, files = 0, pushes = 0, finishes = 0, ready = 0;
  uint32_t threads = 0;
  std::string lang, borrowed;
  std::vector<float> heard;
} fake;

uint32_t tinyasr_version() { return fake.version; }
tinyasr_models* tinyasr_load_file(const char*, const char*, char* err, size_t n) {
  assert(fake.loads == fake.frees);  // never two models in memory
  if (fake.failLoad) { std::snprintf(err, n, "bad model"); return nullptr; }
  ++fake.loads;
  return new tinyasr_models;
}
void tinyasr_free(tinyasr_models* m) { assert(fake.files == 0); ++fake.frees; delete m; }
void tinyasr_set_threads(tinyasr_models* m, uint32_t n) { assert(m && fake.files == 0); fake.threads = n; }
tinyasr_file* tinyasr_file_new(const tinyasr_models* m, const char* lang, uint32_t beam, char* err, size_t n) {
  assert(m && beam == 1);
  if (fake.failFile) { std::snprintf(err, n, "bad language"); return nullptr; }
  fake.lang = lang;
  ++fake.files;
  return new tinyasr_file;
}
void tinyasr_file_free(tinyasr_file* f) { --fake.files; delete f; }
void tinyasr_file_push(tinyasr_file* f, const float* p, size_t n) {
  assert(f);
  assert(n > 0);
  assert(n <= 16000);
  assert(fake.finishes == 0);
  assert(fake.ready == 0);
  ++fake.pushes;
  ++fake.ready;  // every push completes one piece
  fake.heard.insert(fake.heard.end(), p, p + n);
}
void tinyasr_file_finish(tinyasr_file* f) { assert(f && fake.ready == 0); ++fake.finishes; ++fake.ready; }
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
  assert(fake.lang == "uk" && fake.threads == 1);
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

int main() {
  rejectsBadPcm();
  feedsScaledSamplesInChunks();
  readsRecordingsOfAnyLength();
  reloadsOnlyWhenAPathChanges();
  reportsProgress();
  stopsWhenAskedAndKeepsTheModel();
  refusesAllWorkOnceStopped();
  rejectsARecordingThatShrinksWhileRead();
  reportsFailuresAndRecovers();
  std::remove("test.pcm");
  std::puts("engine: all cases ran");
}
