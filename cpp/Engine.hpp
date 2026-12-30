#pragma once
#include <algorithm>
#include <atomic>
#include <tinyasr.h>
#include <cerrno>
#include <fcntl.h>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace tiny {
using std::string;
using std::runtime_error;
// Called on the worker with the recognized share of the recording, 0 to 1. Return false to cancel.
// A cancel takes effect after the piece being decoded, not at once.
using Progress = std::function<bool(double)>;
// Opening a FIFO waits for its writer, and stop() cannot end that wait. So the recording is opened without
// waiting, and its type is checked on the open file: it cannot be replaced in between.
class Recording {
  const int fd;
public:
  explicit Recording(const string& path) : fd(::open(path.c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC)) {}
  ~Recording() { if (fd >= 0) ::close(fd); }
  Recording(const Recording&) = delete;
  Recording& operator=(const Recording&) = delete;
  // In bytes; -1 if it cannot be opened or is not a regular file.
  int64_t size() const {
    struct stat s;
    return fd >= 0 && ::fstat(fd, &s) == 0 && S_ISREG(s.st_mode) ? s.st_size : -1;
  }
  bool read(void* to, size_t bytes) {
    for (auto p = static_cast<char*>(to); bytes;) {
      const auto n = ::read(fd, p, bytes);
      if (n < 0 && errno == EINTR) continue;
      if (n <= 0) return false;
      p += n;
      bytes -= n;
    }
    return true;
  }
};
// The engine opens the model files by path and would wait for a FIFO too. A file replaced between this check and
// the engine's open is not caught. A missing file is left to the engine, which names the reason.
inline void requireRegular(const string& path, const char* what) {
  struct stat s;
  if (::stat(path.c_str(), &s) == 0 && !S_ISREG(s.st_mode))
    throw runtime_error(string("E_MODEL ") + what + ": not a regular file");
}
// The engine reads this file into memory whole before it checks the format. Silero v5 and v6 take about 2 MiB.
inline void requireSmallVad(const string& path) {
  struct stat s;
  if (::stat(path.c_str(), &s) == 0 && s.st_size > 16 * 1024 * 1024)
    throw runtime_error("E_MODEL vad file: larger than 16 MiB");
}
// Owned by one serial worker; only stop() may be called from another thread. Targets little-endian Android and iOS.
class Engine {
  std::unique_ptr<tinyasr_models, decltype(&tinyasr_free)> model{nullptr, tinyasr_free};
  string modelPath, vadPath;
  std::atomic_bool stopped{false};
public:
  // For good: the module is going away. Running work ends after the piece being decoded.
  void stop() { stopped = true; }
  void release() { model.reset(); modelPath.clear(); vadPath.clear(); }

  string run(const string& path, const string& vad, const string& lang, const string& pcm,
             const Progress& progress = {}) {
    if (stopped) throw runtime_error("E_CANCELLED");
    Recording recording(pcm);
    const int64_t bytes = recording.size();
    if (bytes <= 0 || bytes % 2) throw runtime_error("E_PCM");
    if (tinyasr_version() != 10) throw runtime_error("E_ABI");
    char err[512]{};
    if (!model || path != modelPath || vad != vadPath) {
      release();
      requireRegular(vad, "vad file");
      requireRegular(path, "model file");
      requireSmallVad(vad);
      model.reset(tinyasr_load_file(path.c_str(), vad.c_str(), err, sizeof err));
      if (!model) throw runtime_error(string("E_MODEL ") + err);
      modelPath = path;
      vadPath = vad;
      tinyasr_set_threads(model.get(), 1);
    }
    std::unique_ptr<tinyasr_file, decltype(&tinyasr_file_free)> file(
      tinyasr_file_new(model.get(), lang.c_str(), 1, err, sizeof err), tinyasr_file_free);
    if (!file) throw runtime_error(string("E_SESSION ") + err);
    const double seconds = bytes / 32000.0;
    auto report = [&](double position) {
      const bool goOn = !progress || progress(std::min(position / seconds, 1.0));
      if (!goOn || stopped) throw runtime_error("E_CANCELLED");
    };
    string result = "[";
    auto drain = [&] {
      while (const char* words = tinyasr_file_next(file.get())) {
        if (result.size() > 1) result += ',';
        result += "[{\"type\":\"commit\",\"words\":";
        result += words;
        result += "}]";
        if (result.size() > 1024 * 1024) throw runtime_error("E_OUTPUT_LIMIT");
        report(tinyasr_file_position(file.get()));
      }
    };
    report(0);
    std::vector<int16_t> input(16000);
    std::vector<float> samples(input.size());
    for (auto left = bytes; left > 0;) {
      const auto n = std::min<int64_t>(left / 2, input.size());
      if (!recording.read(input.data(), n * 2)) throw runtime_error("E_READ");
      for (int i = 0; i < n; ++i) samples[i] = input[i] / 32768.f;
      tinyasr_file_push(file.get(), samples.data(), n);
      drain();
      report(tinyasr_file_position(file.get()));
      left -= n * 2;
    }
    tinyasr_file_finish(file.get());
    drain();
    report(seconds);  // the engine's position stops before trailing silence
    result += ']';
    return result;
  }
};
}
