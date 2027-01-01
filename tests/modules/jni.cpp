#include "../session-fake.hpp"
#include "../detector-fake.hpp"
// android/bridge.cpp with a stand-in for Java: a C++ exception that leaves a native method
// ends the app, so every allocation of a call fails here once.
#include <jni.h>
#include <tinyasr.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <string>
#include <type_traits>

static void check(bool ok, const char* why) {
  if (!ok) { std::fprintf(stderr, "%s\n", why); std::exit(1); }
}

static int allowed = -1;  // allocations until all fail; -1: they never do
void* operator new(size_t n) {
  if (allowed == 0) throw std::bad_alloc();
  if (allowed > 0) --allowed;
  if (void* p = std::malloc(n)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, size_t) noexcept { std::free(p); }

// The engine: loading fails with this reason, if there is one.
static const char* reason = nullptr;
uint32_t tinyasr_version() { return 10; }
tinyasr_models* tinyasr_load_file(const char*, const char*, char* err, size_t n) {
  if (reason) { std::snprintf(err, n, "%s", reason); return nullptr; }
  return reinterpret_cast<tinyasr_models*>(1);
}
void tinyasr_free(tinyasr_models*) {}
void tinyasr_set_threads(tinyasr_models*, uint32_t) {}
uint32_t tinyasr_lang_count(const tinyasr_models*) { return 1; }
const char* tinyasr_lang(const tinyasr_models*, uint32_t) { return "uk"; }
int tinyasr_set_para_file(tinyasr_models*, const char*, char*, size_t) { return 1; }
tinyasr_file* tinyasr_file_new(const tinyasr_models*, const char*, uint32_t, char*, size_t) {
  return reinterpret_cast<tinyasr_file*>(1);
}
void tinyasr_file_set_context(tinyasr_file*, const char*, const char*, const char*, float) {}
void tinyasr_file_free(tinyasr_file*) {}
void tinyasr_file_push(tinyasr_file*, const float*, size_t) {}
void tinyasr_file_finish(tinyasr_file*) {}
const char* tinyasr_file_next(tinyasr_file*) { return nullptr; }
float tinyasr_file_position(const tinyasr_file*) { return 0; }

// Java: an array is a C string, and an exception is pending or not.
static bool pending = false, noClass = false, throwFails = false, noArray = false, noMethod = false,
  callFails = false;
static int called = 0;
static int thrown = 0;
static char message[4096];
static void callable() { check(!pending, "a JNI call with an exception pending"); }
static jclass JNICALL findClass(JNIEnv*, const char* name) {
  callable();
  check(!std::strcmp(name, "java/lang/IllegalStateException"), "another exception class");
  if (noClass) { pending = true; return nullptr; }
  return reinterpret_cast<jclass>(1);
}
static jint JNICALL throwNew(JNIEnv*, jclass type, const char* text) {
  callable();
  check(type, "ThrowNew without a class");
  pending = true;
  if (throwFails) return JNI_ERR;
  ++thrown;
  std::snprintf(message, sizeof message, "%s", text);
  return JNI_OK;
}
static jboolean JNICALL exceptionCheck(JNIEnv*) { return pending; }
static jsize JNICALL arrayLength(JNIEnv*, jarray a) {
  callable();
  return std::strlen(reinterpret_cast<const char*>(a));
}
static void JNICALL getRegion(JNIEnv*, jbyteArray a, jsize from, jsize n, jbyte* to) {
  callable();
  std::memcpy(to, reinterpret_cast<const char*>(a) + from, n);
}
static jbyteArray JNICALL newArray(JNIEnv*, jsize) {
  callable();
  if (noArray) { pending = true; return nullptr; }
  return reinterpret_cast<jbyteArray>(1);
}
static jclass JNICALL objectClass(JNIEnv*, jobject o) { callable(); check(o, "no module"); return reinterpret_cast<jclass>(1); }
static jmethodID JNICALL methodId(JNIEnv*, jclass, const char*, const char*) {
  callable();
  if (noMethod) { pending = true; return nullptr; }
  return reinterpret_cast<jmethodID>(1);
}
static void JNICALL deleteRef(JNIEnv*, jobject) {}
// Any call of Java may fail: with Java's own exception, which the native method must leave as it is.
static void JNICALL callVoid(JNIEnv*, jobject, jmethodID, va_list) {
  callable();
  ++called;
  if (callFails) pending = true;
}
static void JNICALL setRegion(JNIEnv*, jbyteArray, jsize, jsize, const jbyte*) { callable(); }

extern "C" {
jlong Java_dev_tinyasr_TinyASRModule_createEngine(JNIEnv*, jclass);
void Java_dev_tinyasr_TinyASRModule_stopEngine(JNIEnv*, jclass, jlong);
void Java_dev_tinyasr_TinyASRModule_destroyEngine(JNIEnv*, jclass, jlong);
void Java_dev_tinyasr_TinyASRModule_begin(JNIEnv*, jclass, jlong, jint, jbyteArray, jbyteArray, jbyteArray, jbyteArray, jbyteArray,
  jbyteArray, jboolean, jboolean);
jbyteArray Java_dev_tinyasr_TinyASRModule_push(JNIEnv*, jclass, jlong, jint, jbyteArray);
void Java_dev_tinyasr_TinyASRModule_endCapture(JNIEnv*, jclass, jlong, jint, jboolean, jboolean);
jbyteArray Java_dev_tinyasr_TinyASRModule_listen(JNIEnv*, jobject, jlong, jint, jboolean);
jbyteArray Java_dev_tinyasr_TinyASRModule_decode(JNIEnv*, jobject, jlong, jint, jbyteArray, jbyteArray, jbyteArray, jbyteArray,
  jbyteArray, jbyteArray, jbyteArray, jboolean);
jbyteArray Java_dev_tinyasr_TinyASRModule_detect(JNIEnv*, jclass, jlong, jint, jbyteArray, jbyteArray, jbyteArray, jbyteArray);
}

static JNIEnv env;
static const jobject module = reinterpret_cast<jobject>(1);
static jbyteArray java(const char* s) { return reinterpret_cast<jbyteArray>(const_cast<char*>(s)); }
static bool withDetector = false;  // the language is found first
// A new engine decodes once with this many allocations.
static bool decode(int allocations) {
  const auto engine = Java_dev_tinyasr_TinyASRModule_createEngine(&env, nullptr);
  check(engine, "no engine");
  pending = false;
  thrown = 0;
  message[0] = 0;
  allowed = allocations;
  bool escaped = false;
  jbyteArray out = nullptr;
  try {
    out = Java_dev_tinyasr_TinyASRModule_decode(&env, module, engine, 1, java("/a model with quite a long path"),
      java(withDetector ? "voice" : "/a vad with quite a long path"), java("uk"), java("a term that is long enough to need memory"),
      java("/paragraphs with quite a long path"), java(withDetector ? "detector" : ""), java("short.pcm"), withDetector);
  } catch (...) { escaped = true; }
  allowed = -1;
  check(!escaped, "a C++ exception left decode()");
  check(pending == !out, "no result and no exception, or both");
  Java_dev_tinyasr_TinyASRModule_stopEngine(&env, nullptr, engine);
  Java_dev_tinyasr_TinyASRModule_destroyEngine(&env, nullptr, engine);
  return out;
}
// A session hears one push, then a recording ends, with this many allocations.
static bool live(int allocations) {
  const auto engine = Java_dev_tinyasr_TinyASRModule_createEngine(&env, nullptr);
  pending = false;
  thrown = 0;
  allowed = allocations;
  bool escaped = false;
  jbyteArray out = nullptr;
  try {
    Java_dev_tinyasr_TinyASRModule_begin(&env, nullptr, engine, 1, java("/a model with quite a long path"),
      java(withDetector ? "voice" : "/a vad with quite a long path"), java("uk"), java("a term that is long enough to need memory"),
      java("/paragraphs with quite a long path"), java(withDetector ? "detector" : ""), false, true);
    if (!pending) Java_dev_tinyasr_TinyASRModule_push(&env, nullptr, engine, 1, java("AAA="));
    if (!pending) {
      Java_dev_tinyasr_TinyASRModule_endCapture(&env, nullptr, engine, 1, true, false);
      out = Java_dev_tinyasr_TinyASRModule_listen(&env, module, engine, 1, true);
    }
  } catch (...) { escaped = true; }
  allowed = -1;
  check(!escaped, "a C++ exception left a method of a session");
  check(pending == !out, "no result and no exception, or both");
  Java_dev_tinyasr_TinyASRModule_destroyEngine(&env, nullptr, engine);
  check(!fakeSession.active, "a session was left");
  return out;
}
static bool detect(int allocations) {
  const auto engine = Java_dev_tinyasr_TinyASRModule_createEngine(&env, nullptr);
  pending = false;
  thrown = 0;
  allowed = allocations;
  bool escaped = false;
  jbyteArray out = nullptr;
  try {
    out = Java_dev_tinyasr_TinyASRModule_detect(&env, nullptr, engine, 1, java("detector"), java("voice"),
      java("uk,en,and more languages than fit without memory"), java("short.pcm"));
  } catch (...) { escaped = true; }
  allowed = -1;
  check(!escaped, "a C++ exception left detect()");
  check(pending == !out, "no result and no exception, or both");
  Java_dev_tinyasr_TinyASRModule_destroyEngine(&env, nullptr, engine);
  check(!fakeDetector.active, "a detector was left");
  return out;
}
static void raises(const std::string& from, const std::string& expected) {
  reason = from.c_str();
  check(!decode(-1) && thrown == 1, "not raised once");
  if (message != "E_MODEL " + expected) {
    std::fprintf(stderr, "expected E_MODEL %s\ngot      %s\n", expected.c_str(), message);
    std::exit(1);
  }
}

int main() {
  std::remove_const_t<std::remove_pointer_t<decltype(env.functions)>> table{};
  table.FindClass = findClass;
  table.ThrowNew = throwNew;
  table.ExceptionCheck = exceptionCheck;
  table.GetArrayLength = arrayLength;
  table.GetByteArrayRegion = getRegion;
  table.NewByteArray = newArray;
  table.SetByteArrayRegion = setRegion;
  table.GetObjectClass = objectClass;
  table.GetMethodID = methodId;
  table.DeleteLocalRef = deleteRef;
  table.CallVoidMethodV = callVoid;
  env.functions = &table;

  // Any allocation may fail, with a result and with a failure to report.
  check(decode(-1), "no result");
  int n = 0;
  while (!decode(n)) check(thrown == 1 && ++n < 100, "a failed allocation was not reported");
  check(n > 3, "allocations did not fail");
  check(live(-1), "no result");
  n = 0;
  while (!live(n)) check(thrown == 1 && ++n < 200, "a failed allocation of a session was not reported");
  check(n > 5, "allocations of a session did not fail");
  withDetector = true;
  check(decode(-1) && live(-1), "no result with a detector");
  n = 0;
  while (!decode(n)) check(thrown == 1 && ++n < 200, "a failed allocation was not reported");
  n = 0;
  while (!live(n)) check(thrown == 1 && ++n < 300, "a failed allocation of a session was not reported");
  check(!fakeDetector.active, "a detector was left");
  withDetector = false;
  check(detect(-1), "no result");
  n = 0;
  while (!detect(n)) check(thrown == 1 && ++n < 100, "a failed allocation of a detection was not reported");
  check(n > 3, "allocations of a detection did not fail");
  const std::string longReason = "a reason that is too long for a string without an allocation";
  reason = longReason.c_str();
  n = 0;
  do check(!decode(n) && thrown == 1, "a failed allocation was not reported");
  while (("E_MODEL " + longReason) != message && ++n < 100);
  check(n > 3 && n < 100, "the reason was not reported");

  // Java reports its own failures.
  noClass = true;
  check(!decode(-1) && !thrown, "raised without a class");
  noClass = false;
  throwFails = true;
  check(!decode(-1) && !thrown, "raised twice");
  throwFails = false;
  reason = nullptr;
  noArray = true;
  check(!decode(-1) && !thrown, "raised over a pending exception");
  noArray = false;
  noMethod = true;
  called = 0;
  check(!decode(-1) && !thrown && !called, "called a missing method");
  noMethod = false;
  callFails = true;
  check(!decode(-1) && !thrown && called == 1, "went on after Java failed");
  callFails = false;

  pending = false;
  thrown = 0;
  allowed = 0;
  check(!Java_dev_tinyasr_TinyASRModule_createEngine(&env, nullptr), "an engine without memory");
  allowed = -1;
  check(thrown == 1 && !std::strcmp(message, "E_ALLOC"), "E_ALLOC was not raised");

  // The text reaches ThrowNew as modified UTF-8: four-byte characters become two halves of three bytes.
  raises("Bokmål, мова: 中\n", "Bokmål, мова: 中\n");
  raises("a🙂b", "a\xED\xA0\xBD\xED\xB9\x82" "b");
  raises("\xF4\x8F\xBF\xBF", "\xED\xAF\xBF\xED\xBF\xBF");
  // Not UTF-8: stray and missing continuation bytes, overlong forms, halves, above U+10FFFF.
  raises("a\x80z \xC3z \xE2\x82", "a?z ?z ??");
  raises("\xC0\x80 \xE0\x80\x80 \xED\xA0\xBD \xF0\x80\x80\x80 \xF4\x90\x80\x80 \xFF", "?? ??? ??? ???? ???? ?");
  // The longest reason of the engine, in the characters that grow most.
  std::string smiles, halves;
  for (int i = 0; i < 127; ++i) { smiles += "🙂"; halves += "\xED\xA0\xBD\xED\xB9\x82"; }
  raises(smiles, halves);
  std::puts("jni: all cases ran");
}
