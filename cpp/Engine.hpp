#pragma once
#include <algorithm>
#include <tinyasr.h>
#include <array>
#include <fstream>
#include <memory>
#include <stdexcept>
#include <string>

namespace tiny {
using std::string;
using std::runtime_error;
// Owned by one serial worker. Targets little-endian Android and iOS.
class Engine {
  std::unique_ptr<tinyasr_models, decltype(&tinyasr_free)> model{nullptr, tinyasr_free};
  string modelPath, vadPath;
public:
  void release() { model.reset(); modelPath.clear(); vadPath.clear(); }

  string run(const string& path, const string& vad, const string& lang, const string& pcm) {
    std::ifstream stream(pcm, std::ios::binary | std::ios::ate);
    const std::streamoff bytes = stream.tellg();
    if (bytes <= 0 || bytes % 2 || bytes > 30 * 32000) throw runtime_error("E_PCM");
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
    std::unique_ptr<tinyasr_session, decltype(&tinyasr_session_free)> session(
      tinyasr_session_new(model.get(), lang.c_str(), nullptr, 1, 1, err, sizeof err),
      tinyasr_session_free);
    if (!session) throw runtime_error(string("E_SESSION ") + err);
    std::array<int16_t, 4000> input;
    std::array<float, 4000> samples;
    string result = "[";
    auto append = [&](const char* json) {
      if (!json) throw runtime_error("E_DECODE");
      if (result.size() > 1) result += ',';
      result += json;
      if (result.size() > 1024 * 1024) throw runtime_error("E_OUTPUT_LIMIT");
    };
    for (auto left = bytes; left > 0;) {
      auto n = std::min<std::streamoff>(left / 2, input.size());
      if (!stream.read(reinterpret_cast<char*>(input.data()), n * 2)) throw runtime_error("E_READ");
      for (int i = 0; i < n; ++i) samples[i] = input[i] / 32768.f;
      append(tinyasr_session_push(session.get(), samples.data(), n));
      left -= n * 2;
    }
    append(tinyasr_session_finish(session.get()));
    return result + "]";
  }
};
}
