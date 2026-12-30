#pragma once
#include <algorithm>
#include <atomic>
#include <tinyasr.h>
#include <fstream>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace tiny {
using std::string;
using std::runtime_error;
// Called on the worker with the recognized share of the recording, 0 to 1. Return false to cancel.
// A cancel takes effect after the piece being decoded, not at once.
using Progress = std::function<bool(double)>;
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
    std::ifstream stream(pcm, std::ios::binary | std::ios::ate);
    const std::streamoff bytes = stream.tellg();
    if (bytes <= 0 || bytes % 2) throw runtime_error("E_PCM");
    stream.seekg(0);
    if (tinyasr_version() != 10) throw runtime_error("E_ABI");
    char err[512]{};
    if (!model || path != modelPath || vad != vadPath) {
      release();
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
      const auto n = std::min<std::streamoff>(left / 2, input.size());
      if (!stream.read(reinterpret_cast<char*>(input.data()), n * 2)) throw runtime_error("E_READ");
      for (int i = 0; i < n; ++i) samples[i] = input[i] / 32768.f;
      tinyasr_file_push(file.get(), samples.data(), n);
      drain();
      report(tinyasr_file_position(file.get()));
      left -= n * 2;
    }
    tinyasr_file_finish(file.get());
    drain();
    report(seconds);  // the engine's position stops before trailing silence
    return result + "]";
  }
};
}
