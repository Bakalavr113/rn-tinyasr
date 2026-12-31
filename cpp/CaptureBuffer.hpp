#pragma once
#include <algorithm>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

namespace tiny {
// Between the thread that delivers microphone audio and the recognition worker. The lock is held only while
// samples are copied, so the audio thread never waits for recognition. Memory is taken only while recording.
class CaptureBuffer {
  std::mutex lock;
  std::condition_variable changed;
  std::vector<int16_t> ring;
  size_t start = 0, held = 0;
  bool open = false;
  std::string why;
public:
  static constexpr size_t capacity = 8 * 16000;  // a phone 8 s behind will not catch up

  void begin() {
    std::lock_guard<std::mutex> l(lock);
    ring.resize(capacity);
    start = held = 0;
    open = true;
    why.clear();
  }
  // Audio that does not fit ends the recording: words must not go missing in the middle unnoticed.
  void push(const int16_t* pcm, size_t count) {
    {
      std::lock_guard<std::mutex> l(lock);
      if (!open) return;
      if (count > ring.size() - held) {
        open = false;
        why = "overrun";
      } else {
        const size_t at = (start + held) % ring.size(), before = std::min(count, ring.size() - at);
        std::copy_n(pcm, before, ring.data() + at);
        std::copy_n(pcm + before, count - before, ring.data());
        held += count;
      }
    }
    changed.notify_one();
  }
  // No more audio. The first reason counts; what was captured is still read.
  void close(const char* reason) {
    {
      std::lock_guard<std::mutex> l(lock);
      if (!open) return;
      open = false;
      why = reason;
    }
    changed.notify_one();
  }
  // Makes pop() look at its `cancelled` again.
  void wake() {
    { std::lock_guard<std::mutex> l(lock); }
    changed.notify_one();
  }
  // Waits for `least` samples or the end; 0 at the end or once cancelled.
  template <class F> size_t pop(int16_t* to, size_t least, size_t most, F&& cancelled) {
    std::unique_lock<std::mutex> l(lock);
    changed.wait(l, [&] { return held >= least || !open || cancelled(); });
    if (cancelled()) return 0;
    const size_t n = std::min(held, most);
    if (!n) return 0;
    const size_t before = std::min(n, ring.size() - start);
    std::copy_n(ring.data() + start, before, to);
    std::copy_n(ring.data(), n - before, to + before);
    start = (start + n) % ring.size();
    held -= n;
    return n;
  }
  bool closed() {
    std::lock_guard<std::mutex> l(lock);
    return !open;
  }
  std::string reason() {
    std::lock_guard<std::mutex> l(lock);
    return why;
  }
  void end() {
    std::lock_guard<std::mutex> l(lock);
    open = false;
    held = 0;
    std::vector<int16_t>().swap(ring);
  }
};
}
