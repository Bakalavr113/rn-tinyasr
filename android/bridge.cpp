#include <jni.h>
#include "Engine.hpp"
using tiny::Engine;

static std::string utf(JNIEnv* env, jbyteArray input) {
  std::string value(env->GetArrayLength(input), '\0');
  env->GetByteArrayRegion(input, 0, value.size(), reinterpret_cast<jbyte*>(value.data()));
  return value;
}
extern "C" JNIEXPORT jlong JNICALL Java_dev_tinyasr_TinyASRModule_createEngine(JNIEnv* env, jclass) {
  auto ptr = new(std::nothrow) Engine;
  if (!ptr) env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), "E_ALLOC");
  return reinterpret_cast<jlong>(ptr);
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
  } catch (const std::exception&) {
    env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), "TinyASR decode failed");
    return nullptr;
  }
}
