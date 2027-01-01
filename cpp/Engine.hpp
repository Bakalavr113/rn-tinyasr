#pragma once
#include "CaptureBuffer.hpp"
#include "Resampler.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <tinyasr.h>
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <functional>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#ifdef __APPLE__
#include <sys/sysctl.h>
#endif
#include <unistd.h>
#include <utility>
#include <vector>

namespace tiny {
using std::string;
using std::runtime_error;
// Called on the worker with the recognized share of the recording, 0 to 1. Return false to cancel.
// A cancel takes effect after the piece being decoded, not at once.
using Progress = std::function<bool(double)>;
// At most about a hundred calls for a recording of any length, the last one with 1.
inline Progress every1Percent(std::function<void(double)> to) {
  return [to = std::move(to), last = -1.0](double p) mutable {
    if (p - last >= 0.01 || (p >= 1 && last < 1)) to(last = p);
    return true;
  };
}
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
inline std::vector<int16_t> fromBase64(const string& text) {
  if (text.empty() || text.size() % 4) throw runtime_error("E_PCM");
  const size_t padding = text.back() != '=' ? 0 : text[text.size() - 2] != '=' ? 1 : 2;
  const size_t bytes = text.size() / 4 * 3 - padding;
  if (bytes % 2) throw runtime_error("E_PCM");
  std::vector<int16_t> pcm(bytes / 2);
  uint32_t bits = 0;
  size_t at = 0;
  for (size_t i = 0; i < text.size() - padding; ++i) {
    const char c = text[i];
    const int v = c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26 :
                  c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : c == '/' ? 63 : -1;
    if (v < 0) throw runtime_error("E_PCM");
    bits = bits << 6 | uint32_t(v);
    if (i % 4 == 0) continue;
    reinterpret_cast<unsigned char*>(pcm.data())[at++] = static_cast<unsigned char>(bits >> (6 - 2 * (i % 4)));
  }
  return pcm;
}

// The engine gives the same words for any number of threads. It should have one for each core of the fastest kind;
// more than 4 bring little. On an iPhone 14 Pro 2 threads take 0.7 of the time of one. Android stays at one until
// it is measured on a phone: there the threads must also be kept on the fast cores.
inline uint32_t engineThreads() {
  int32_t fast = 1;
#ifdef __APPLE__
  size_t size = sizeof fast;
  if (::sysctlbyname("hw.perflevel0.physicalcpu", &fast, &size, nullptr, 0)) fast = 1;
#endif
  return uint32_t(std::clamp(fast, 1, 4));
}
// The last ids that were cancelled. More than one: a late cancel of ended work must not undo that of running work.
class CancelledIds {
  mutable std::mutex lock;
  std::array<int, 64> ids;
  size_t next = 0;
public:
  CancelledIds() { ids.fill(-1); }
  void add(int id) {
    std::lock_guard<std::mutex> l(lock);
    ids[next++ % ids.size()] = id;
  }
  bool has(int id) const {
    std::lock_guard<std::mutex> l(lock);
    return std::find(ids.begin(), ids.end(), id) != ids.end();
  }
};

// Owned by one serial worker. Other threads may only call stop(), cancel(), state(), live() and use `capture`.
// Work is named by an id above 0, so that a late cancel() never hits the next work.
// Targets little-endian Android and iOS.
class Engine {
  using Model = std::unique_ptr<tinyasr_models, decltype(&tinyasr_free)>;
  using Session = std::unique_ptr<tinyasr_session, decltype(&tinyasr_session_free)>;
  using File = std::unique_ptr<tinyasr_file, decltype(&tinyasr_file_free)>;
  static constexpr size_t second = 16000;
  static constexpr size_t outputLimit = 1024 * 1024;

  // Declared first: sessions and files are destroyed before their model, on teardown too.
  Model model{nullptr, tinyasr_free};
  string modelPath, vadPath;
  std::atomic<const char*> modelState{"unloaded"};
  std::atomic_bool stopped{false};
  std::atomic_int owner{0};
  CancelledIds cancelled;

  struct FileJob {
    int id;
    File file;
    double seconds;
    Progress progress;
    string result = "[";
    double share = 0;
    size_t heard = 0;
    std::unique_ptr<Resampler> resampler{};
    std::vector<int16_t> pcm{};
  };
  std::unique_ptr<FileJob> job;

  // The engine keeps all audio since the last sentence, so a quiet microphone would take 220 MiB an hour. After
  // `restartAfter` without news the session is replaced; the new one hears the last seconds again, and `offset`
  // moves its times.
  static constexpr size_t restartAfter = 30 * second, again = 2 * second;
  Session session{nullptr, tinyasr_session_free};
  string language, terms;
  std::vector<float> tail, samples;
  int64_t heard = 0, offset = 0;
  size_t quiet = 0;
  bool shown = false;  // words that are not final yet

  bool ended(int id) const { return stopped || cancelled.has(id); }
  void check(int id) const { if (ended(id)) throw runtime_error("E_CANCELLED"); }
  const float* floats(const int16_t* pcm, size_t n) {
    samples.resize(n);
    for (size_t i = 0; i < n; ++i) samples[i] = pcm[i] / 32768.f;
    return samples.data();
  }
  static void requireLanguage(const string& lang) {
    if (lang.empty() || lang.find('\0') != string::npos || lang.find(',') != string::npos)
      throw runtime_error("E_SESSION expected one language");
  }
  // The engine extracts about 30 names from this text by itself.
  static void requireTerms(const string& terms) {
    if (terms.size() > 65536 || terms.find('\0') != string::npos) throw runtime_error("E_SESSION bad terms");
  }
  // Greedy decoding ignores terms. They matter to a search only, here with the engine's own default width.
  static uint32_t beam(const string& terms) { return terms.empty() ? 1 : 4; }
  void prepare(int id, const string& path, const string& vad) {
    check(id);
    for (const auto& p : {path, vad})
      if (p.empty() || p.find('\0') != string::npos) throw runtime_error("E_MODEL");
    if (tinyasr_version() != 10) throw runtime_error("E_ABI");
    if (!model || path != modelPath || vad != vadPath) {
      release();
      requireRegular(vad, "vad file");
      requireRegular(path, "model file");
      requireSmallVad(vad);
      char err[512]{};
      modelState = "loading";
      model.reset(tinyasr_load_file(path.c_str(), vad.c_str(), err, sizeof err));
      modelState = model ? "ready" : "unloaded";
      if (!model) throw runtime_error(string("E_MODEL ") + err);
      modelPath = path;
      vadPath = vad;
      tinyasr_set_threads(model.get(), engineThreads());
    }
    check(id);  // cancelled while the model was loading: it stays for the next call
  }

  void report(double position) {
    if (job->seconds > 0) job->share = std::min(position / job->seconds, 1.0);
    if (job->progress && !job->progress(job->share)) throw runtime_error("E_CANCELLED");
    check(job->id);
  }
  void drain() {
    auto& result = job->result;
    while (const char* words = tinyasr_file_next(job->file.get())) {
      if (result.size() > 1) result += ',';
      result += "[{\"type\":\"commit\",\"words\":";
      result += words;
      result += "}]";
      if (result.size() > outputLimit) throw runtime_error("E_OUTPUT_LIMIT");
      report(tinyasr_file_position(job->file.get()));
    }
  }
  void feed16k(const int16_t* pcm, size_t count) {
    for (size_t n; count; pcm += n, count -= n) {
      n = std::min(count, second);
      tinyasr_file_push(job->file.get(), floats(pcm, n), n);
      job->heard += n;
      drain();
      report(tinyasr_file_position(job->file.get()));
    }
  }
  void flushResampler() {
    if (!job->resampler) return;
    job->pcm.clear();
    job->resampler->finish(job->pcm);
    job->resampler.reset();
    feed16k(job->pcm.data(), job->pcm.size());
  }

  void startSession() {
    char err[512]{};
    session.reset();
    session.reset(tinyasr_session_new(model.get(), language.c_str(), nullptr, beam(terms), 0, err, sizeof err));
    if (!session) throw runtime_error(string("E_SESSION ") + err);
    if (!terms.empty()) tinyasr_session_set_context(session.get(), terms.c_str(), nullptr, nullptr, 0);
    quiet = 0;
    shown = false;
  }
  // {"offset":seconds,"events":[...]}, or nothing if there is no news.
  void batch(string& out, const char* events) {
    if (!events) throw runtime_error("E_SESSION");
    const string json(events);  // valid until the next call only
    // A new session begins with an empty partial.
    if (json == "[]" || (!shown && json == R"([{"type":"partial","open":[],"tail":[]}])")) return;
    if (json.size() > outputLimit) throw runtime_error("E_OUTPUT_LIMIT");
    quiet = 0;
    const auto partial = json.rfind("\"type\":\"partial\"");
    if (partial != string::npos) shown = json.find("\"open\":[],\"tail\":[]", partial) == string::npos;
    char seconds[32];
    std::snprintf(seconds, sizeof seconds, "%.4f", double(offset) / second);
    // The C locale of an app may write a comma.
    for (char* c = seconds; *c; ++c) if (*c == ',') *c = '.';
    out += out.size() > 1 ? ",{\"offset\":" : "{\"offset\":";
    out += seconds;
    out += ",\"events\":" + json + "}";
  }
public:
  CaptureBuffer capture;

  // For good: the module is going away. Running work ends after the piece being decoded.
  void stop() { stopped = true; capture.wake(); }
  void cancel(int id) { cancelled.add(id); capture.wake(); }
  const char* state() const { return modelState; }
  // The session that occupies the engine between calls; 0: none.
  int live() const { return owner; }

  // Ends unfinished work; the model stays.
  void discard() {
    job.reset();
    session.reset();
    std::vector<float>().swap(tail);
    capture.end();
    owner = 0;
  }
  void release() {
    discard();
    model.reset();
    modelState = "unloaded";
    modelPath.clear();
    vadPath.clear();
  }
  // Its file is going away.
  void forget(const string& path) { if (model && path == modelPath) release(); }
  void load(int id, const string& path, const string& vad) { prepare(id, path, vad); }

  // A recorded file in blocks. `seconds` may be an estimate and only serves the progress. After an exception
  // call discard().
  void openFile(int id, const string& path, const string& vad, const string& lang, double seconds,
                Progress progress = {}, const string& names = {}) {
    if (session || job) throw runtime_error("E_BUSY");
    requireLanguage(lang);
    requireTerms(names);
    prepare(id, path, vad);
    char err[512]{};
    File file(tinyasr_file_new(model.get(), lang.c_str(), beam(names), err, sizeof err), tinyasr_file_free);
    if (!file) throw runtime_error(string("E_SESSION ") + err);
    if (!names.empty()) tinyasr_file_set_context(file.get(), names.c_str(), nullptr, nullptr, 0);
    job.reset(new FileJob{id, std::move(file), seconds, std::move(progress)});
    report(0);
  }
  // The recognized share of the file, 0 to 1.
  double share() const { return job ? job->share : 0; }
  // Its length in seconds as openFile() got it. Also valid inside the progress callback.
  double duration() const { return job ? job->seconds : 0; }
  void feed(const int16_t* pcm, size_t frames, int rate = 16000, int channels = 1) {
    if (!job) throw runtime_error("E_SESSION");
    if (rate == 16000 && channels == 1) {
      flushResampler();
      feed16k(pcm, frames);
      return;
    }
    // Some AAC decoders change the format once they have heard the stream.
    if (job->resampler && (job->resampler->rate != rate || job->resampler->channels != channels)) flushResampler();
    if (!job->resampler) job->resampler = std::make_unique<Resampler>(rate, channels);
    job->pcm.clear();
    job->resampler->add(pcm, frames, job->pcm);
    feed16k(job->pcm.data(), job->pcm.size());
  }
  string closeFile() {
    if (!job) throw runtime_error("E_SESSION");
    flushResampler();
    if (!job->heard) throw runtime_error("E_PCM");
    tinyasr_file_finish(job->file.get());
    drain();
    report(job->seconds > 0 ? job->seconds : 1);  // the engine's position stops before trailing silence
    if (job->progress && job->seconds <= 0) job->progress(1);
    string result = std::move(job->result);
    job.reset();
    result += ']';
    return result;
  }
  string run(const string& path, const string& vad, const string& lang, const string& pcm,
             const Progress& progress = {}, int id = 0, const string& names = {}) try {
    check(id);
    Recording recording(pcm);
    const int64_t bytes = recording.size();
    if (bytes <= 0 || bytes % 2) throw runtime_error("E_PCM");
    openFile(id, path, vad, lang, bytes / 32000.0, progress, names);
    std::vector<int16_t> input(second);
    for (auto left = bytes; left > 0;) {
      const auto n = std::min<int64_t>(left / 2, input.size());
      if (!recording.read(input.data(), n * 2)) throw runtime_error("E_READ");
      feed(input.data(), n);
      left -= n * 2;
    }
    return closeFile();
  } catch (...) {
    job.reset();
    throw;
  }

  // Live audio. push() and finish() return a JSON array of batches. After an exception call discard().
  void begin(int id, const string& path, const string& vad, const string& lang, const string& names = {}) {
    if (session || job) throw runtime_error("E_BUSY");
    requireLanguage(lang);
    requireTerms(names);
    prepare(id, path, vad);
    language = lang;
    terms = names;
    heard = offset = 0;
    startSession();
    owner = id;
  }
  string push(int id, const int16_t* pcm, size_t count) {
    check(id);
    if (!session || owner != id) throw runtime_error("E_SESSION");
    if (!pcm || !count) throw runtime_error("E_PCM");
    string out = "[";
    for (size_t n; count; pcm += n, count -= n) {
      n = std::min(count, second);
      check(id);
      const float* x = floats(pcm, n);
      heard += n;
      quiet += n;
      batch(out, tinyasr_session_push(session.get(), x, n));
      tail.insert(tail.end(), x, x + n);
      if (tail.size() > again) tail.erase(tail.begin(), tail.end() - again);
      if (quiet < restartAfter) continue;
      // Words that did not change for so long are final. Without any, the start of a word may be in the tail.
      if (shown) {
        batch(out, tinyasr_session_finish(session.get()));
        tail.clear();
      }
      startSession();
      offset = heard - int64_t(tail.size());
      if (!tail.empty()) batch(out, tinyasr_session_push(session.get(), tail.data(), tail.size()));
    }
    return out += ']';
  }
  string finish(int id) {
    check(id);
    if (!session || owner != id) throw runtime_error("E_SESSION");
    string out = "[";
    batch(out, tinyasr_session_finish(session.get()));
    discard();
    return out += ']';
  }
  // Recognizes what others put into `capture` until it is closed. `emit` gets the batches of every step; the result
  // has the last ones and the reason of the end. `closed` runs once `capture` is closed, before the rest is
  // recognized: the microphone need not stay on for that.
  string listen(int id, const std::function<void(const string&)>& emit, std::function<void()> closed = {}) {
    const auto tell = [&] { if (auto f = std::exchange(closed, nullptr)) f(); };
    std::vector<int16_t> block(second);
    // A tenth of a second at a time; more after a delay, so that a slow phone sends fewer, larger updates.
    while (const size_t n = capture.pop(block.data(), second / 10, block.size(), [&] { return ended(id); })) {
      if (capture.closed()) tell();
      const auto news = push(id, block.data(), n);
      if (news != "[]") emit(news);
    }
    check(id);
    tell();
    const auto reason = capture.reason();
    return "{\"reason\":\"" + reason + "\",\"batches\":" + finish(id) + "}";
  }
};
}
