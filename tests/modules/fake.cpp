// A fake TinyASR for the module tests. The paths and the language choose what happens.
// Pushes sleep, so that a test can act while a recording is being transcribed.
#include <tinyasr.h>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <thread>

struct tinyasr_models { bool slow; };
struct tinyasr_file { int ready = 0; size_t heard = 0; };
static std::atomic_int calls{0}, models{0};
// One serial worker per engine, and the tests run one engine at a time: calls never overlap.
struct Call {
  Call() { if (calls++) { std::fputs("concurrent engine calls\n", stderr); std::abort(); } }
  ~Call() { --calls; }
};
extern "C" int fake_models() { return models; }
// ModuleTest.models(), written without jni.h because the iOS test compiles this file too.
extern "C" __attribute__((visibility("default"))) int32_t Java_dev_tinyasr_ModuleTest_models(void*, void*) {
  return models;
}

uint32_t tinyasr_version() { return 10; }
tinyasr_models* tinyasr_load_file(const char* path, const char*, char* err, size_t n) {
  Call c;
  if (std::strstr(path, "bad")) { std::snprintf(err, n, "bad model"); return nullptr; }
  ++models;
  return new tinyasr_models{std::strstr(path, "slow") != nullptr};
}
void tinyasr_free(tinyasr_models* m) {
  {
    Call c;
    if (m->slow) std::this_thread::sleep_for(std::chrono::seconds(1));
    delete m;
  }
  --models;  // last, so that a test that sees 0 may start another engine
}
void tinyasr_set_threads(tinyasr_models*, uint32_t) {}
tinyasr_file* tinyasr_file_new(const tinyasr_models*, const char* lang, uint32_t, char* err, size_t n) {
  Call c;
  if (std::strcmp(lang, "uk")) { std::snprintf(err, n, "no such language"); return nullptr; }
  return new tinyasr_file;
}
void tinyasr_file_free(tinyasr_file* f) { delete f; }
void tinyasr_file_push(tinyasr_file* f, const float*, size_t n) {
  Call c;
  f->heard += n;
  std::this_thread::sleep_for(std::chrono::milliseconds(10));
}
void tinyasr_file_finish(tinyasr_file* f) { f->ready = 1; }
const char* tinyasr_file_next(tinyasr_file* f) {
  return f->ready-- > 0 ? "[{\"text\":\"Привіт 🙂\",\"start\":0,\"end\":1}]" : nullptr;
}
float tinyasr_file_position(const tinyasr_file* f) { return f->heard / 16000.f; }
