#pragma once
// A session of the fake TinyASR: the test chooses what a push answers.
#include <tinyasr.h>
#include <atomic>
#include <functional>
#include <string>
#include <vector>

struct tinyasr_session { std::string borrowed; };
struct FakeSession {
  int active = 0, created = 0, finishes = 0;
  std::atomic_int count{0};       // samples heard, readable from other threads
  std::vector<float> heard;       // by the current session
  uint32_t beam = 0;              // of the current session
  int lowCpu = 0;
  std::string language;
  std::string terms;
  std::function<std::string(size_t)> push;
  std::string last = R"([{"type":"commit","words":[{"text":"a"}]}])";  // what a finish answers
  FakeSession& operator=(FakeSession&& o) {
    active = o.active; created = o.created; finishes = o.finishes; count = 0;
    heard = std::move(o.heard); push = std::move(o.push); last = std::move(o.last);
    return *this;
  }
};
inline FakeSession fakeSession;

inline const char* answer(tinyasr_session* s, std::string json) {
  s->borrowed.assign(s->borrowed.size(), '#');  // the previous string is no longer valid
  s->borrowed = std::move(json);
  return s->borrowed.c_str();
}
tinyasr_session* tinyasr_session_new(const tinyasr_models*, const char* language, double (*)(), uint32_t beam, int lowCpu, char*,
                                     size_t) {
  auto s = new tinyasr_session;  // may throw in jni.cpp
  fakeSession.beam = beam;
  fakeSession.lowCpu = lowCpu;
  fakeSession.language = language;
  fakeSession.terms.clear();
  ++fakeSession.active;
  ++fakeSession.created;
  fakeSession.heard.clear();
  return s;
}
void tinyasr_session_set_context(tinyasr_session*, const char* title, const char*, const char*, float) {
  fakeSession.terms = title;
}
const char* tinyasr_session_push(tinyasr_session* s, const float* pcm, size_t n) {
  fakeSession.heard.insert(fakeSession.heard.end(), pcm, pcm + n);
  fakeSession.count += int(n);
  return answer(s, fakeSession.push ? fakeSession.push(n) : R"([{"type":"partial","open":[],"tail":[]}])");
}
const char* tinyasr_session_finish(tinyasr_session* s) {
  ++fakeSession.finishes;
  return answer(s, fakeSession.last);
}
void tinyasr_session_free(tinyasr_session* s) { --fakeSession.active; delete s; }
