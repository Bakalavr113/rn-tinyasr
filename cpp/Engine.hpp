#pragma once
#include "CaptureBuffer.hpp"
#include "Resampler.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <tinyasr.h>
#include <tinylid.h>
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <functional>
#include <locale>
#include <memory>
#include <mutex>
#include <sstream>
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
// The helper files are read into memory whole before their format is checked. The largest takes about 4 MiB.
inline void requireSmall(const string& path, const char* what) {
  struct stat s;
  if (::stat(path.c_str(), &s) == 0 && s.st_size > 16 * 1024 * 1024)
    throw runtime_error(string("E_MODEL ") + what + ": larger than 16 MiB");
}
inline std::vector<uint8_t> readSmall(const string& path, const char* what) {
  if (path.find('\0') != string::npos) throw runtime_error("E_MODEL");
  requireSmall(path, what);
  Recording file(path);
  const auto size = file.size();
  std::vector<uint8_t> bytes(size > 0 ? std::min<int64_t>(size, 16 * 1024 * 1024) : 0);
  if (bytes.empty() || !file.read(bytes.data(), bytes.size()))
    throw runtime_error(string("E_MODEL ") + what + ": cannot read");
  return bytes;
}
// A JSON number. The C locale of an app may write a comma.
inline string decimal(double value) {
  char text[32];
  std::snprintf(text, sizeof text, "%.4f", value);
  for (char* c = text; *c; ++c) if (*c == ',') *c = '.';
  return text;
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
  using Detector = std::unique_ptr<TinylidModel, decltype(&tinylid_free)>;
  static constexpr size_t second = 16000;
  static constexpr size_t outputLimit = 1024 * 1024;
  static constexpr size_t detected = 60 * second;  // the detector uses the first 30 s of speech in it

  // Declared first: sessions and files are destroyed before their model, on teardown too.
  Model model{nullptr, tinyasr_free};
  string modelPath, vadPath;
  string paragraphs;  // the file the model uses; empty: none
  std::atomic<const char*> modelState{"unloaded"};
  std::atomic_bool stopped{false};
  std::atomic_int owner{0};
  CancelledIds cancelled;

  // Recognizes a file, or finds its language. With a detector and `recognize` first one, then the other.
  struct FileJob {
    int id;
    File file;
    double seconds;
    Progress progress;
    Detector detector{nullptr, tinylid_free};
    string languages{};
    std::vector<float> speech{};
    bool recognize = false;
    string names{};
    size_t told = 1;  // of the result, by news()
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
  bool shown = false;   // words that are not final yet
  bool spoken = false;  // final words of this session
  bool lowPower = false;
  bool anyWords = false, finished = false;  // of this recording; finished: the last sentence, as the engine hears it

  // While the language of live audio is not known yet, its audio waits here.
  struct Ear {
    Detector detector;
    string languages;
    std::vector<float> audio{}, voice{};
    size_t checked = 0, speech = 0, paused = 0;
  };
  std::unique_ptr<Ear> ear;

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
  static void requireLanguages(const string& list) {
    if (list.empty() || list.size() > 65536 || list.find('\0') != string::npos)
      throw runtime_error("E_SESSION bad languages");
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
      requireSmall(vad, "vad file");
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

  // Adds line breaks to the words of the next files and sessions. Needs a model without either.
  void format(const string& path) {
    if (path == paragraphs) return;
    if (path.find('\0') != string::npos) throw runtime_error("E_MODEL");
    string next = path;  // before the call: afterwards nothing may fail
    requireRegular(path, "paragraphs file");
    requireSmall(path, "paragraphs file");
    char err[512]{};
    paragraphs.clear();
    if (!tinyasr_set_para_file(model.get(), path.empty() ? nullptr : path.c_str(), err, sizeof err)) {
      tinyasr_set_para_file(model.get(), nullptr, nullptr, 0);
      throw runtime_error(string("E_MODEL paragraphs file: ") + err);
    }
    paragraphs.swap(next);
  }

  static Detector loadDetector(const string& path, const string& vad) {
    const auto bytes = readSmall(path, "detector file"), voice = readSmall(vad, "vad file");
    Detector detector(tinylid_load(bytes.data(), bytes.size()), tinylid_free);
    if (!detector) throw runtime_error("E_MODEL detector file: not a language detector");
    tinylid_set_threads(detector.get(), engineThreads());
    if (tinylid_set_vad(detector.get(), voice.data(), voice.size()))
      throw runtime_error("E_MODEL vad file: not a Silero VAD");
    return detector;
  }
  struct Answer { string language; float probability = 0; };  // no language: nobody speaks
  static Answer ask(const Detector& detector, const std::vector<float>& audio, const string& languages) {
    char language[64]{};
    Answer answer;
    const auto found = tinylid_detect(detector.get(), audio.data(), audio.size(), languages.c_str(), language,
                                      sizeof language, &answer.probability);
    if (found < 0) throw runtime_error("E_SESSION");
    if (found) answer.language = language;
    return answer;
  }
  static string json(const Answer& a) {
    return "\"language\":\"" + a.language + "\",\"probability\":" + decimal(a.probability);
  }
  // `languages`, or all of the model if it is empty.
  string candidates(const string& languages) const {
    if (!languages.empty()) { requireLanguages(languages); return languages; }
    string all;
    for (uint32_t i = 0; i < tinyasr_lang_count(model.get()); ++i) {
      if (i) all += ',';
      all += tinyasr_lang(model.get(), i);
    }
    return all;
  }
  static string firstOf(const string& languages) { return languages.substr(0, languages.find(',')); }
  File newFile(const string& lang, const string& names) const {
    char err[512]{};
    File file(tinyasr_file_new(model.get(), lang.c_str(), beam(names), err, sizeof err), tinyasr_file_free);
    if (!file) throw runtime_error(string("E_SESSION ") + err);
    if (!names.empty()) tinyasr_file_set_context(file.get(), names.c_str(), nullptr, nullptr, 0);
    return file;
  }
  // The language of the file is known or as good as it gets: recognizes what has waited for it.
  void chooseForFile() {
    const auto answer = ask(job->detector, job->speech, job->languages);
    check(job->id);
    job->detector.reset();
    if (!answer.language.empty()) job->result += "[{\"type\":\"language\"," + json(answer) + "}]";
    job->file = newFile(answer.language.empty() ? firstOf(job->languages) : answer.language, job->names);
    const auto speech = std::exchange(job->speech, {});
    for (size_t at = 0; at < speech.size(); at += second) recognize(&speech[at], std::min(second, speech.size() - at));
  }
  void recognize(const float* x, size_t n) {
    tinyasr_file_push(job->file.get(), x, n);
    drain();
    report(tinyasr_file_position(job->file.get()));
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
      if (job->detector) {
        check(job->id);
        const float* x = floats(pcm, n);
        job->heard += n;
        if (job->recognize) {
          job->speech.insert(job->speech.end(), x, x + n);
          if (job->speech.size() >= detected) chooseForFile();
        } else {
          job->speech.insert(job->speech.end(), x, x + std::min(n, detected - job->speech.size()));
        }
        continue;
      }
      job->heard += n;
      recognize(floats(pcm, n), n);
    }
  }
  static int64_t samplesOf(const Recording& pcm) {
    const auto bytes = pcm.size();
    if (bytes <= 0 || bytes % 2) throw runtime_error("E_PCM");
    return bytes / 2;
  }
  void feedAll(Recording& pcm, int64_t left) {
    std::vector<int16_t> input(second);
    while (left > 0 && wants()) {
      const auto n = std::min<int64_t>(left, input.size());
      if (!pcm.read(input.data(), n * 2)) throw runtime_error("E_READ");
      feed(input.data(), n);
      left -= n;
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
    session.reset(tinyasr_session_new(model.get(), language.c_str(), nullptr, beam(terms), lowPower, err,
                                      sizeof err));
    if (!session) throw runtime_error(string("E_SESSION ") + err);
    if (!terms.empty()) tinyasr_session_set_context(session.get(), terms.c_str(), nullptr, nullptr, 0);
    quiet = 0;
    shown = spoken = false;
  }
  // {"offset":seconds,"events":[...]}, or nothing if there is no news.
  void batch(string& out, const char* events) {
    if (!events) throw runtime_error("E_SESSION");
    string json(events);  // valid until the next call only
    // It comes last and repeats all words of the session with their line breaks. The words are there already.
    const auto replace = json.size() > outputLimit ? json.rfind(R"({"type":"replace")") : string::npos;
    if (replace != string::npos) json.replace(replace > 1 ? replace - 1 : replace, string::npos, "]");
    // A new session begins with an empty partial.
    if (json == "[]" || (!shown && json == R"([{"type":"partial","open":[],"tail":[]}])")) return;
    if (json.size() > outputLimit) throw runtime_error("E_OUTPUT_LIMIT");
    quiet = 0;
    if (json.find("\"type\":\"commit\"") != string::npos) spoken = true;
    const auto partial = json.rfind("\"type\":\"partial\"");
    const auto pause = json.rfind("\"type\":\"eou\"");
    const auto p = pause == string::npos ? pause : json.find("\"p\":", pause);
    if (p != string::npos) {
      std::istringstream number(json.substr(p + 4, 32));
      number.imbue(std::locale::classic());
      double value = 0;
      number >> value;
      finished = value > 0.5;
    }
    if (partial != string::npos) shown = json.find("\"open\":[],\"tail\":[]", partial) == string::npos;
    anyWords |= shown || spoken;
    out += out.size() > 1 ? ",{\"offset\":" : "{\"offset\":";
    out += decimal(double(offset) / second);
    out += ",\"events\":" + json + "}";
  }
  void hear(string& out, const float* x, size_t n) {
    heard += n;
    quiet += n;
    batch(out, tinyasr_session_push(session.get(), x, n));
    tail.insert(tail.end(), x, x + n);
    if (tail.size() > again) tail.erase(tail.begin(), tail.end() - again);
    if (quiet < restartAfter) return;
    // Words that did not change for so long are final. Without any, the start of a word may be in the tail.
    // Paragraphs are made when a session finishes.
    if (shown || (spoken && !paragraphs.empty())) {
      const bool open = shown;
      spoken = false;
      batch(out, tinyasr_session_finish(session.get()));
      if (open || spoken) tail.clear();
    }
    startSession();
    offset = heard - int64_t(tail.size());
    if (!tail.empty()) batch(out, tinyasr_session_push(session.get(), tail.data(), tail.size()));
  }
  // Asks every half a second. The less speech, the surer the answer must be: of 80 recordings in Ukrainian, one was
  // taken for Russian. A pause after two seconds of speech, half a minute, or the end settle it.
  void chooseForSession(string& out, bool end) {
    auto& audio = ear->audio;
    if (audio.empty() || (!end && audio.size() < ear->checked + second / 2)) return;
    ear->checked = audio.size();
    ear->voice.resize(audio.size());
    const size_t speech = std::max<int64_t>(0, tinylid_speech(ear->detector.get(), audio.data(), audio.size(),
                                                              ear->voice.data()));
    ear->paused = speech > ear->speech ? 0 : ear->paused + 1;
    if (speech > ear->speech) quiet = 0;  // somebody speaks, though there are no words yet
    ear->speech = speech;
    const bool full = audio.size() >= restartAfter;
    if (!end && speech < second) {
      // Only silence is dropped, so that a slow phone need not go through it again. Not before `autoStop` ends a
      // recording without words: the detector does not count a very short one.
      if (!speech && audio.size() >= 12 * second) {
        audio.erase(audio.begin(), audio.end() - again);
        ear->checked = audio.size();
      }
      if (!full || !speech) return;
    }
    const auto answer = ask(ear->detector, audio, ear->languages);
    const float least = speech >= 10 * second ? 0 : speech >= 5 * second ? 0.6f : speech >= 2 * second ? 0.75f : 0.85f;
    const bool settled = end || full || (speech >= 2 * second && ear->paused >= 3);
    if (!settled && (answer.language.empty() || answer.probability < least)) return;
    language = answer.language.empty() ? firstOf(ear->languages) : answer.language;
    const auto waited = std::move(audio);
    ear.reset();
    offset = heard -= waited.size();
    startSession();
    if (!answer.language.empty()) batch(out, ("[{\"type\":\"language\"," + json(answer) + "}]").c_str());
    for (size_t at = 0; at < waited.size(); at += second) {
      check(owner);
      hear(out, &waited[at], std::min(second, waited.size() - at));
    }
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
    ear.reset();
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
    paragraphs.clear();
  }
  // Its file is going away.
  void forget(const string& path) { if (model && path == modelPath) release(); }
  void load(int id, const string& path, const string& vad) { prepare(id, path, vad); }

  // A recorded file in blocks. `seconds` may be an estimate and only serves the progress. After an exception
  // call discard(). With `detector`, its file, `lang` are the languages to choose from, separated by commas; empty:
  // those of the model. The result then begins with {"type":"language"}, unless nobody speaks in the first minute.
  void openFile(int id, const string& path, const string& vad, const string& lang, double seconds,
                Progress progress = {}, const string& names = {}, const string& breaks = {},
                const string& detector = {}) {
    if (session || job || ear) throw runtime_error("E_BUSY");
    if (detector.empty()) requireLanguage(lang);
    requireTerms(names);
    prepare(id, path, vad);
    format(breaks);
    auto file = detector.empty() ? newFile(lang, names) : File(nullptr, tinyasr_file_free);
    job.reset(new FileJob{id, std::move(file), seconds, std::move(progress)});
    job->recognize = true;
    if (!detector.empty()) {
      job->languages = candidates(lang);
      job->detector = loadDetector(detector, vad);
      job->names = names;
    }
    report(0);
  }
  // The words that came since the last call, in the format of the result; "" if none did. Also valid inside the
  // progress callback. The result of closeFile() has all of them.
  string news() {
    if (!job || job->result.size() == job->told) return {};
    const auto from = job->told == 1 ? 1 : job->told + 1;  // after a comma
    job->told = job->result.size();
    return "[" + job->result.substr(from) + "]";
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
    if (!job || !job->recognize) throw runtime_error("E_SESSION");
    flushResampler();
    if (!job->heard) throw runtime_error("E_PCM");
    if (job->detector) chooseForFile();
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
             const Progress& progress = {}, int id = 0, const string& names = {}, const string& breaks = {},
             const string& detector = {}) try {
    check(id);
    Recording recording(pcm);
    const auto samples = samplesOf(recording);
    openFile(id, path, vad, lang, samples / double(second), progress, names, breaks, detector);
    feedAll(recording, samples);
    return closeFile();
  } catch (...) {
    job.reset();
    throw;
  }

  // Which of `languages`, separated by commas, a file is in. As a file above, but feed() only while it wants more.
  // Needs no model, and the detector is freed at the end: loading it takes 20 ms.
  void openDetection(int id, const string& path, const string& vad, const string& languages) {
    if (session || job || ear) throw runtime_error("E_BUSY");
    requireLanguages(languages);
    check(id);
    auto detector = loadDetector(path, vad);
    job.reset(new FileJob{id, File(nullptr, tinyasr_file_free), 0, {}});
    job->detector = std::move(detector);
    job->languages = languages;
  }
  bool wants() const { return job && (job->recognize || job->speech.size() < detected); }
  // {"language":"uk","probability":0.93}, or null without speech.
  string closeDetection() {
    if (!job || job->recognize) throw runtime_error("E_SESSION");
    flushResampler();
    if (job->speech.empty()) throw runtime_error("E_PCM");
    const auto answer = ask(job->detector, job->speech, job->languages);
    check(job->id);
    job.reset();
    return answer.language.empty() ? "null" : "{" + json(answer) + "}";
  }
  string detect(int id, const string& path, const string& vad, const string& languages, const string& pcm) try {
    check(id);
    Recording recording(pcm);
    const auto samples = samplesOf(recording);
    openDetection(id, path, vad, languages);
    feedAll(recording, samples);
    return closeDetection();
  } catch (...) {
    job.reset();
    throw;
  }

  // Live audio. push() and finish() return a JSON array of batches. After an exception call discard().
  // `detector` as in openFile(): the words come once the language is known. `saving`: fewer drafts for less work.
  void begin(int id, const string& path, const string& vad, const string& lang, const string& names = {},
             const string& breaks = {}, const string& detector = {}, bool saving = false) {
    if (session || job || ear) throw runtime_error("E_BUSY");
    if (detector.empty()) requireLanguage(lang);
    requireTerms(names);
    prepare(id, path, vad);
    format(breaks);
    language = lang;
    terms = names;
    lowPower = saving;
    heard = offset = 0;
    quiet = 0;
    anyWords = finished = false;
    if (detector.empty()) startSession();
    else ear.reset(new Ear{loadDetector(detector, vad), candidates(lang)});
    owner = id;
  }
  string push(int id, const int16_t* pcm, size_t count) {
    check(id);
    if ((!session && !ear) || owner != id) throw runtime_error("E_SESSION");
    if (!pcm || !count) throw runtime_error("E_PCM");
    string out = "[";
    for (size_t n; count; pcm += n, count -= n) {
      n = std::min(count, second);
      check(id);
      const float* x = floats(pcm, n);
      if (!ear) {
        hear(out, x, n);
        continue;
      }
      heard += n;
      quiet += n;
      ear->audio.insert(ear->audio.end(), x, x + n);
      chooseForSession(out, false);
    }
    return out += ']';
  }
  string finish(int id) {
    check(id);
    if ((!session && !ear) || owner != id) throw runtime_error("E_SESSION");
    string out = "[";
    if (ear) chooseForSession(out, true);
    if (session) batch(out, tinyasr_session_finish(session.get()));
    discard();
    return out += ']';
  }
  // Recognizes what others put into `capture` until it is closed. `emit` gets the batches of every step; the result
  // has the last ones and the reason of the end. `closed` runs once `capture` is closed, before the rest is
  // recognized: the microphone need not stay on for that.
  // `autoStop` ends it after the last word: after 1.5 s if the sentence sounded finished, else after 4; or after 10 s
  // without any word. None of 80 read sentences was cut off so.
  string listen(int id, const std::function<void(const string&)>& emit, std::function<void()> closed = {},
                bool autoStop = false) {
    const auto tell = [&] { if (auto f = std::exchange(closed, nullptr)) f(); };
    std::vector<int16_t> block(second);
    // A tenth of a second at a time; more after a delay, so that a slow phone sends fewer, larger updates.
    while (const size_t n = capture.pop(block.data(), second / 10, block.size(), [&] { return ended(id); })) {
      if (capture.closed()) tell();
      const auto news = push(id, block.data(), n);
      if (news != "[]") emit(news);
      if (autoStop && quiet >= (!anyWords ? 10 * second : finished && !shown ? second * 3 / 2 : 4 * second)) capture.close("silence");
    }
    check(id);
    tell();
    const auto reason = capture.reason();
    return "{\"reason\":\"" + reason + "\",\"batches\":" + finish(id) + "}";
  }
};
}
