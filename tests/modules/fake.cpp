// A fake TinyASR for the module tests. The paths and the language choose what happens.
// A test can hold the worker at one point of the engine, act, and let it go on. Nothing here sleeps.
// Every engine must use its own model path: calls and models are checked per path, because
// two engines may run at once, but the calls of one engine may not overlap.
#include <tinyasr.h>
#include <tinylid.h>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <mutex>
#include <set>
#include <string>

struct tinyasr_models { std::string path; int files = 0; std::string line{}; };  // line: what ends a text with paragraphs
struct tinyasr_session { tinyasr_models* model; size_t heard = 0; std::string json{}, text = "Привіт 🙂"; };
struct tinyasr_file { tinyasr_models* model; int ready = 0; size_t heard = 0; bool finished = false; std::string json{}, text = "Привіт 🙂"; };

static std::mutex lock;
static std::condition_variable changed;
static std::map<std::string, int> running, live;
static std::set<const void*> objects;  // models and files that are not freed yet
static int models = 0, loads = 0, pushes = 0;
static int point = 0;  // where the next call stops; 0: nowhere
static bool held = false, released = true;

[[noreturn]] static void die(const char* why) { std::fprintf(stderr, "%s\n", why); std::abort(); }
static bool wait(std::unique_lock<std::mutex>& l, const bool& flag) {
  return changed.wait_for(l, std::chrono::seconds(8), [&] { return flag; });
}
struct Call {
  const std::string path;
  Call(std::string p, int where) : path(std::move(p)) {
    std::unique_lock<std::mutex> l(lock);
    if (running[path]++) die("concurrent calls of one engine");
    if (where != point) return;
    point = 0;  // only the first call stops: another engine passes
    held = true;
    changed.notify_all();
    if (!wait(l, released)) die("a held engine was never let go");
    held = false;
  }
  ~Call() { std::lock_guard<std::mutex> l(lock); --running[path]; }
};
static void created(const void* p) { std::lock_guard<std::mutex> l(lock); objects.insert(p); }
static void destroyed(const void* p) {
  std::lock_guard<std::mutex> l(lock);
  if (!objects.erase(p)) die("freed twice");
}
template <class T> static T* alive(T* p) {
  std::lock_guard<std::mutex> l(lock);
  if (!objects.count(p)) die("a call on a freed object");
  return p;
}

enum { LOAD = 1, PUSH, NEXT, FINISH, FREE, HEAR, DETECT };  // as in the tests
extern "C" {
void fake_hold(int where) { std::lock_guard<std::mutex> l(lock); point = where; held = released = false; }
bool fake_held() { std::unique_lock<std::mutex> l(lock); return wait(l, held); }
void fake_go() { std::lock_guard<std::mutex> l(lock); released = true; changed.notify_all(); }
int fake_models() { std::lock_guard<std::mutex> l(lock); return models; }
int fake_loads() { std::lock_guard<std::mutex> l(lock); return loads; }
int fake_pushes() { std::lock_guard<std::mutex> l(lock); return pushes; }
// The native methods of ModuleTest, written without jni.h because the iOS test compiles this file too.
#define JAVA(type, name) __attribute__((visibility("default"))) type Java_dev_tinyasr_ModuleTest_##name
JAVA(void, hold)(void*, void*, int32_t where) { fake_hold(where); }
JAVA(uint8_t, held)(void*, void*) { return fake_held(); }
JAVA(void, go)(void*, void*) { fake_go(); }
JAVA(int32_t, models)(void*, void*) { return fake_models(); }
JAVA(int32_t, loads)(void*, void*) { return fake_loads(); }
JAVA(int32_t, pushes)(void*, void*) { return fake_pushes(); }
int fake_objects();
JAVA(int32_t, objects)(void*, void*) { return fake_objects(); }
}

uint32_t tinyasr_version() { return 10; }
tinyasr_models* tinyasr_load_file(const char* path, const char*, char* err, size_t n) {
  Call c(path, LOAD);
  std::ifstream(path).peek();  // as upstream: opened by path, may block
  {
    std::lock_guard<std::mutex> l(lock);
    ++loads;
    if (live[path]) die("one engine holds two models");
    if (std::strstr(path, "bad")) { std::snprintf(err, n, "bad model"); return nullptr; }
    ++live[path];
    ++models;
  }
  auto m = new tinyasr_models{path};
  created(m);
  return m;
}
void tinyasr_free(tinyasr_models* m) {
  const std::string path = alive(m)->path;
  {
    Call c(path, FREE);
    if (m->files) die("a model was freed before its file or session");
    destroyed(m);
    delete m;
  }
  // After the call has ended: a test that sees no model may use the path again.
  std::lock_guard<std::mutex> l(lock);
  --live[path];
  --models;
}
uint32_t tinyasr_lang_count(const tinyasr_models* m) { alive(m); return 2; }
const char* tinyasr_lang(const tinyasr_models*, uint32_t i) { return i ? "no-Bokmål" : "uk"; }
int tinyasr_set_para_file(tinyasr_models* m, const char* path, char* err, size_t n) {
  Call c(alive(m)->path, -1);
  if (m->files) die("paragraphs were set while a file or session was open");
  m->line.clear();
  if (path && std::strstr(path, "bad")) { std::snprintf(err, n, "bad paragraphs"); return 0; }
  if (path) m->line = ",{\"text\":\"\\n\\n\",\"start\":1,\"end\":1,\"join\":true}";
  return 1;
}
// Answers the first candidate; its probability tells the seconds heard.
struct TinylidModel { bool vad = false; };
TinylidModel* tinylid_load(const uint8_t* bytes, size_t n) {
  if (n < 3 || !std::memcmp(bytes, "bad", 3)) return nullptr;
  auto m = new TinylidModel;
  created(m);
  return m;
}
void tinylid_free(TinylidModel* m) { alive(m); destroyed(m); delete m; }
void tinylid_set_threads(TinylidModel* m, uint32_t) { alive(m); }
int32_t tinylid_set_vad(TinylidModel* m, const uint8_t* bytes, size_t n) {
  alive(m)->vad = n >= 3 && std::memcmp(bytes, "bad", 3);
  return m->vad ? 0 : -1;
}
int64_t tinylid_speech(const TinylidModel* m, const float*, size_t n, float*) {
  if (!alive(m)->vad) die("speech without a VAD");
  return n;
}
int32_t tinylid_detect(const TinylidModel* m, const float*, size_t n, const char* candidates, char* out, size_t, float* p) {
  if (!alive(m)->vad) die("detection without a VAD");
  Call c("detector " + std::to_string(reinterpret_cast<uintptr_t>(m)), DETECT);
  const size_t length = std::strcspn(candidates, ",");
  if (!std::strncmp(candidates, "xx", length)) return 0;
  std::memcpy(out, candidates, length);
  out[length] = 0;
  *p = n / 16000.f / 100;
  return 1;
}
int fake_objects() { std::lock_guard<std::mutex> l(lock); return int(objects.size()); }
void tinyasr_set_threads(tinyasr_models* m, uint32_t) { alive(m); }
tinyasr_file* tinyasr_file_new(const tinyasr_models* model, const char* lang, uint32_t, char* err, size_t n) {
  auto m = const_cast<tinyasr_models*>(alive(model));
  Call c(m->path, -1);
  // As upstream, the reason names the languages of the model.
  if (std::strcmp(lang, "uk") && std::strcmp(lang, "no-Bokmål")) {
    std::snprintf(err, n, "no such language, only: uk, no-Bokmål 🙂");
    return nullptr;
  }
  ++m->files;
  auto f = new tinyasr_file{m};
  created(f);
  return f;
}
// Terms take the place of the word, so that a test sees them arrive.
void tinyasr_file_set_context(tinyasr_file* f, const char* title, const char*, const char*, float) {
  Call c(alive(f)->model->path, -1);
  f->text = title;
}
void tinyasr_file_free(tinyasr_file* f) {
  Call c(alive(f)->model->path, -1);
  --alive(f->model)->files;
  destroyed(f);
  delete f;
}
void tinyasr_file_push(tinyasr_file* f, const float*, size_t n) {
  Call c(alive(f)->model->path, PUSH);
  if (f->finished) die("a push after the finish");
  f->heard += n;
  std::lock_guard<std::mutex> l(lock);
  ++pushes;
}
void tinyasr_file_finish(tinyasr_file* f) {
  Call c(alive(f)->model->path, FINISH);
  f->finished = true;
  f->ready = 1;
}
const char* tinyasr_file_next(tinyasr_file* f) {
  Call c(alive(f)->model->path, NEXT);
  f->json = "[{\"text\":\"" + f->text + "\",\"start\":0,\"end\":1}" + f->model->line + "]";
  return f->ready-- > 0 ? f->json.c_str() : nullptr;
}
float tinyasr_file_position(const tinyasr_file* f) { return alive(f)->heard / 16000.f; }

// Live: the first push brings a word that is not final, the end makes it final, with the seconds heard.
tinyasr_session* tinyasr_session_new(const tinyasr_models* model, const char* lang, double (*)(), uint32_t, int lowCpu,
                                     char* err, size_t n) {
  auto m = const_cast<tinyasr_models*>(alive(model));
  Call c(m->path, -1);
  if (std::strcmp(lang, "uk")) { std::snprintf(err, n, "no such language, only: uk, no-Bokmål 🙂"); return nullptr; }
  ++m->files;
  auto s = new tinyasr_session{m};
  if (lowCpu) s->text = "low power";
  created(s);
  return s;
}
void tinyasr_session_set_context(tinyasr_session* s, const char* title, const char*, const char*, float) {
  Call c(alive(s)->model->path, -1);
  s->text = title;
}
void tinyasr_session_free(tinyasr_session* s) {
  Call c(alive(s)->model->path, -1);
  --alive(s->model)->files;
  destroyed(s);
  delete s;
}
const char* tinyasr_session_push(tinyasr_session* s, const float*, size_t n) {
  Call c(alive(s)->model->path, HEAR);
  // A hundredth of a second says that the sentence is over.
  s->json = s->heard ? n == 160 ? "[{\"type\":\"eou\",\"at\":1,\"p\":0.9}]" : "[]" : "[{\"type\":\"partial\",\"open\":[{\"text\":\"При\",\"start\":0,\"end\":1}],\"tail\":[]}]";
  s->heard += n;
  std::lock_guard<std::mutex> l(lock);
  ++pushes;
  return s->json.c_str();
}
const char* tinyasr_session_finish(tinyasr_session* s) {
  Call c(alive(s)->model->path, FINISH);
  s->json = "[{\"type\":\"commit\",\"words\":[{\"text\":\"" + s->text + "\",\"start\":0,\"end\":" +
            std::to_string(s->heard / 1600) + "}" + s->model->line + "]}]";
  return s->json.c_str();
}
