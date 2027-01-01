#pragma once
// A fake tinylid: the test chooses what it answers.
#include <tinylid.h>
#include <algorithm>
#include <cassert>
#include <cstring>
#include <functional>
#include <string>

struct TinylidModel { bool vad = false; };
struct FakeDetector {
  int active = 0, result = 1;
  size_t heard = 0;
  float last = 0;
  std::string candidates, language = "uk";
  float probability = 0.875f;
  int asked = 0;
  std::function<size_t(size_t)> speech = [](size_t n) { return n; };  // how much of n samples is speech
};
inline FakeDetector fakeDetector;

TinylidModel* tinylid_load(const uint8_t* bytes, size_t n) {
  if (!n || std::string(reinterpret_cast<const char*>(bytes), std::min<size_t>(n, 3)) == "bad") return nullptr;
  auto m = new TinylidModel;
  ++fakeDetector.active;
  return m;
}
void tinylid_free(TinylidModel* m) { --fakeDetector.active; delete m; }
void tinylid_set_threads(TinylidModel* m, uint32_t n) { assert(m && n >= 1); }
int32_t tinylid_set_vad(TinylidModel* m, const uint8_t* bytes, size_t n) {
  m->vad = n && std::string(reinterpret_cast<const char*>(bytes), std::min<size_t>(n, 3)) != "bad";
  return m->vad ? 0 : -1;
}
int64_t tinylid_speech(const TinylidModel* m, const float* audio, size_t n, float* out) {
  assert(m->vad && audio && out != audio);
  const size_t speech = fakeDetector.speech(n);
  std::fill_n(out, speech, 0.f);
  return speech;
}
int32_t tinylid_detect(const TinylidModel* m, const float* audio, size_t n, const char* candidates, char* out,
                       size_t size, float* p) {
  assert(m->vad && audio && n && size >= 32);
  fakeDetector.heard = n;
  ++fakeDetector.asked;
  fakeDetector.last = audio[n - 1];
  fakeDetector.candidates = candidates;
  out[0] = 0;
  if (fakeDetector.result != 1) return fakeDetector.result;
  std::strcpy(out, fakeDetector.language.c_str());
  *p = fakeDetector.probability;
  return 1;
}
