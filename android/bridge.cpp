#include <jni.h>
#include "Engine.hpp"
using tiny::Engine;

#define JAVA(type, name) extern "C" JNIEXPORT type JNICALL Java_dev_tinyasr_TinyASRModule_##name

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
static Engine& at(jlong handle) { return *reinterpret_cast<Engine*>(handle); }
// Every failure becomes a Java exception; the engine keeps no half-done work.
template <class F> static auto guard(JNIEnv* env, Engine& engine, F&& work) -> decltype(work()) {
  try {
    return work();
  } catch (const std::exception& e) {
    engine.discard();
    raise(env, e.what());
  }
  return decltype(work())();
}
static jbyteArray bytes(JNIEnv* env, const std::string& data) {
  auto array = env->NewByteArray(data.size());
  if (array) env->SetByteArrayRegion(array, 0, data.size(), reinterpret_cast<const jbyte*>(data.data()));
  return array;
}
// onProgress(int, double, double) and onBatches(int, byte[]) of the module; called on the worker, inside a native method.
static jmethodID method(JNIEnv* env, jobject module, const char* name, const char* signature) {
  const auto type = env->GetObjectClass(module);
  const auto id = env->GetMethodID(type, name, signature);
  env->DeleteLocalRef(type);
  if (!id) throw std::runtime_error("E_JNI");  // Java's own exception is pending and wins
  return id;
}
static void tellNews(JNIEnv* env, jobject module, jmethodID onBatches, Engine& engine, jint job) {
  const auto news = engine.news();
  if (news.empty()) return;
  const auto array = bytes(env, news);
  if (array) env->CallVoidMethod(module, onBatches, job, array);
  if (env->ExceptionCheck()) throw std::runtime_error("E_JNI");
  env->DeleteLocalRef(array);
}
// With `stream` the words on the way too.
static tiny::Progress progress(JNIEnv* env, jobject module, Engine& engine, jint job, bool stream) {
  const auto onBatches = stream ? method(env, module, "onBatches", "(I[B)V") : nullptr;
  const auto onProgress = method(env, module, "onProgress", "(IDD)V");
  return [=, &engine, tell = tiny::every1Percent([=, &engine](double p) {
    env->CallVoidMethod(module, onProgress, job, p, engine.duration());
    if (env->ExceptionCheck()) throw std::runtime_error("E_JNI");
  })](double p) {
    if (onBatches) tellNews(env, module, onBatches, engine, job);
    return tell(p);
  };
}

JAVA(jlong, createEngine)(JNIEnv* env, jclass) {
  auto ptr = new(std::nothrow) Engine;
  if (!ptr) raise(env, "E_ALLOC");
  return reinterpret_cast<jlong>(ptr);
}
JAVA(void, destroyEngine)(JNIEnv*, jclass, jlong handle) { delete reinterpret_cast<Engine*>(handle); }

// From any thread, while the module holds its lock and the engine exists.
JAVA(void, stopEngine)(JNIEnv*, jclass, jlong handle) { at(handle).stop(); }
JAVA(void, cancelJob)(JNIEnv*, jclass, jlong handle, jint job) { at(handle).cancel(job); }
JAVA(jstring, state)(JNIEnv* env, jclass, jlong handle) { return env->NewStringUTF(at(handle).state()); }
JAVA(void, endCapture)(JNIEnv*, jclass, jlong handle, jint job, jboolean stopped, jboolean background) {
  auto& engine = at(handle);
  if (engine.live() == job) engine.capture.close(stopped ? "stopped" : background ? "background" : "interrupted");
}
// From the thread of the microphone, which ends before the engine does.
JAVA(void, capture)(JNIEnv* env, jclass, jlong handle, jshortArray pcm, jint count) {
  jshort block[1600];
  for (jint from = 0, n; from < count; from += n) {
    n = std::min<jint>(count - from, 1600);
    env->GetShortArrayRegion(pcm, from, n, block);
    if (env->ExceptionCheck()) return;
    at(handle).capture.push(block, n);
  }
}

// The rest: on the worker only.
JAVA(jint, live)(JNIEnv*, jclass, jlong handle) { return at(handle).live(); }
JAVA(void, discard)(JNIEnv*, jclass, jlong handle) { at(handle).discard(); }
JAVA(void, forget)(JNIEnv* env, jclass, jlong handle, jbyteArray model) {
  guard(env, at(handle), [&] { at(handle).forget(utf(env, model)); });
}
JAVA(void, load)(JNIEnv* env, jclass, jlong handle, jint job, jbyteArray model, jbyteArray vad) {
  guard(env, at(handle), [&] { at(handle).load(job, utf(env, model), utf(env, vad)); });
}
JAVA(jbyteArray, decode)(JNIEnv* env, jobject module, jlong handle, jint job, jbyteArray model, jbyteArray vad,
                         jbyteArray lang, jbyteArray terms, jbyteArray paragraphs, jbyteArray detector, jbyteArray pcm,
                         jboolean stream) {
  return guard(env, at(handle), [&] {
    return bytes(env, at(handle).run(utf(env, model), utf(env, vad), utf(env, lang), utf(env, pcm),
                                     progress(env, module, at(handle), job, stream), job, utf(env, terms),
                                     utf(env, paragraphs), utf(env, detector)));
  });
}
// A file that Java decodes: openFile, any number of feed, closeFile. feed returns the recognized share.
JAVA(void, openFile)(JNIEnv* env, jclass, jlong handle, jint job, jbyteArray model, jbyteArray vad, jbyteArray lang,
                     jbyteArray terms, jbyteArray paragraphs, jbyteArray detector, jdouble seconds) {
  guard(env, at(handle), [&] {
    at(handle).openFile(job, utf(env, model), utf(env, vad), utf(env, lang), seconds, {}, utf(env, terms),
                        utf(env, paragraphs), utf(env, detector));
  });
}
JAVA(jdouble, feed)(JNIEnv* env, jclass, jlong handle, jobject buffer, jint offset, jint size, jint rate,
                    jint channels) {
  return guard(env, at(handle), [&] {
    const auto data = static_cast<const char*>(env->GetDirectBufferAddress(buffer));
    if (!data || offset < 0 || size < 0 || offset % 2 || channels < 1 || size % (2 * channels) ||
        int64_t(offset) + size > env->GetDirectBufferCapacity(buffer)) throw std::runtime_error("E_READ");
    at(handle).feed(reinterpret_cast<const int16_t*>(data + offset), size / (2 * channels), rate, channels);
    return at(handle).share();
  });
}
// What came since the last call; null if nothing did.
JAVA(jbyteArray, news)(JNIEnv* env, jclass, jlong handle) {
  return guard(env, at(handle), [&]() -> jbyteArray {
    const auto news = at(handle).news();
    return news.empty() ? nullptr : bytes(env, news);
  });
}
JAVA(jbyteArray, closeFile)(JNIEnv* env, jclass, jlong handle) {
  return guard(env, at(handle), [&] { return bytes(env, at(handle).closeFile()); });
}
// The same for the language of a file: openDetection, feed while wants, closeDetection. detect reads headerless PCM.
JAVA(jbyteArray, detect)(JNIEnv* env, jclass, jlong handle, jint job, jbyteArray detector, jbyteArray vad,
                         jbyteArray languages, jbyteArray pcm) {
  return guard(env, at(handle), [&] {
    return bytes(env, at(handle).detect(job, utf(env, detector), utf(env, vad), utf(env, languages), utf(env, pcm)));
  });
}
JAVA(void, openDetection)(JNIEnv* env, jclass, jlong handle, jint job, jbyteArray detector, jbyteArray vad,
                          jbyteArray languages) {
  guard(env, at(handle), [&] {
    at(handle).openDetection(job, utf(env, detector), utf(env, vad), utf(env, languages));
  });
}
JAVA(jboolean, wants)(JNIEnv*, jclass, jlong handle) { return at(handle).wants(); }
JAVA(jbyteArray, closeDetection)(JNIEnv* env, jclass, jlong handle) {
  return guard(env, at(handle), [&] { return bytes(env, at(handle).closeDetection()); });
}
JAVA(void, begin)(JNIEnv* env, jclass, jlong handle, jint job, jbyteArray model, jbyteArray vad, jbyteArray lang,
                  jbyteArray terms, jbyteArray paragraphs, jbyteArray detector, jboolean lowPower, jboolean microphone) {
  guard(env, at(handle), [&] {
    at(handle).begin(job, utf(env, model), utf(env, vad), utf(env, lang), utf(env, terms), utf(env, paragraphs),
                     utf(env, detector), lowPower);
    if (microphone) at(handle).capture.begin();
  });
}
JAVA(jbyteArray, push)(JNIEnv* env, jclass, jlong handle, jint job, jbyteArray base64) {
  return guard(env, at(handle), [&] {
    const auto pcm = tiny::fromBase64(utf(env, base64));
    return bytes(env, at(handle).push(job, pcm.data(), pcm.size()));
  });
}
JAVA(jbyteArray, finish)(JNIEnv* env, jclass, jlong handle, jint job) {
  return guard(env, at(handle), [&] { return bytes(env, at(handle).finish(job)); });
}
JAVA(jbyteArray, listen)(JNIEnv* env, jobject module, jlong handle, jint job, jboolean autoStop) {
  return guard(env, at(handle), [&] {
    const auto onBatches = method(env, module, "onBatches", "(I[B)V");
    const auto onClosed = method(env, module, "onCaptureClosed", "()V");
    return bytes(env, at(handle).listen(job, [&](const std::string& batches) {
      // A recording may last hours: without this the table of local references fills up.
      const auto array = bytes(env, batches);
      if (array) env->CallVoidMethod(module, onBatches, job, array);
      if (env->ExceptionCheck()) throw std::runtime_error("E_JNI");
      env->DeleteLocalRef(array);
    }, [&] {
      env->CallVoidMethod(module, onClosed);
      if (env->ExceptionCheck()) throw std::runtime_error("E_JNI");
    }, autoStop));
  });
}
