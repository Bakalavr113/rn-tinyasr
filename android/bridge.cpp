#include <jni.h>
#include "Engine.hpp"
using tiny::Engine;

static std::string utf(JNIEnv* env, jbyteArray input) {
  std::string value(env->GetArrayLength(input), '\0');
  env->GetByteArrayRegion(input, 0, value.size(), reinterpret_cast<jbyte*>(value.data()));
  return value;
}
// Called from catch blocks: nothing here may allocate in C++ or throw.
// ThrowNew takes modified UTF-8 and may abort on anything else: a character of four bytes becomes two
// surrogates of three bytes each, and every byte that is not UTF-8 a '?'.
static void raise(JNIEnv* env, const char* message) noexcept {
  if (env->ExceptionCheck()) return;
  char text[1024];  // the engine's reasons are under 512 bytes and grow by half at most
  size_t n = 0;
  const auto put = [&](uint32_t c) {
    text[n++] = static_cast<char>(0xE0 | c >> 12);
    text[n++] = static_cast<char>(0x80 | (c >> 6 & 0x3F));
    text[n++] = static_cast<char>(0x80 | (c & 0x3F));
  };
  for (auto at = reinterpret_cast<const unsigned char*>(message); *at && n + 6 < sizeof text;) {
    static const uint32_t least[] = {0, 0x80, 0x800, 0x10000};  // by the number of bytes that follow
    const int follow = *at < 0x80 ? 0 : *at < 0xC0 ? -1 : *at < 0xE0 ? 1 : *at < 0xF0 ? 2 : *at < 0xF8 ? 3 : -1;
    uint32_t c = follow > 0 ? *at & 0x3F >> follow : *at;
    int got = 0;
    while (got < follow && (at[got + 1] & 0xC0) == 0x80) c = c << 6 | (at[++got] & 0x3F);
    if (got != follow || c < least[follow] || c > 0x10FFFF || (c >= 0xD800 && c < 0xE000)) {
      text[n++] = '?';
      ++at;
      continue;
    }
    if (follow == 3) {
      put(0xD800 + ((c - 0x10000) >> 10));
      put(0xDC00 + ((c - 0x10000) & 0x3FF));
    } else {
      for (int i = 0; i <= follow; ++i) text[n++] = static_cast<char>(at[i]);
    }
    at += follow + 1;
  }
  text[n] = '\0';
  // Without the class or the memory for it, Java's own exception is already pending.
  if (const auto type = env->FindClass("java/lang/IllegalStateException")) env->ThrowNew(type, text);
}
extern "C" JNIEXPORT jlong JNICALL Java_dev_tinyasr_TinyASRModule_createEngine(JNIEnv* env, jclass) {
  auto ptr = new(std::nothrow) Engine;
  if (!ptr) raise(env, "E_ALLOC");
  return reinterpret_cast<jlong>(ptr);
}
extern "C" JNIEXPORT void JNICALL Java_dev_tinyasr_TinyASRModule_stopEngine(JNIEnv*, jclass, jlong handle) {
  reinterpret_cast<Engine*>(handle)->stop();
}
extern "C" JNIEXPORT void JNICALL Java_dev_tinyasr_TinyASRModule_destroyEngine(JNIEnv*, jclass, jlong handle) {
  delete reinterpret_cast<Engine*>(handle);
}
extern "C" JNIEXPORT jbyteArray JNICALL Java_dev_tinyasr_TinyASRModule_decode(
    JNIEnv* env, jclass, jlong handle, jbyteArray model, jbyteArray vad, jbyteArray lang, jbyteArray pcm) {
  try {
    auto data = reinterpret_cast<Engine*>(handle)->run(utf(env,model), utf(env,vad), utf(env,lang), utf(env,pcm));
    auto bytes = env->NewByteArray(data.size());
    if (bytes) env->SetByteArrayRegion(bytes, 0, data.size(), reinterpret_cast<const jbyte*>(data.data()));
    return bytes;
  } catch (const std::exception& e) {
    raise(env, e.what());
    return nullptr;
  }
}
