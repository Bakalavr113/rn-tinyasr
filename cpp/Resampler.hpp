#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <numeric>
#include <stdexcept>
#include <vector>

namespace tiny {
// Interleaved PCM16 of any usual rate to mono 16 kHz: channels are averaged, then a windowed sinc removes what
// 16 kHz cannot carry (an average of neighbouring samples would fold 10 kHz into speech at -7 dB).
// Blocks may have any size; the result does not depend on how the audio is cut.
class Resampler {
  static constexpr int target = 16000;
  int up, down, half;  // one output sample is down/up input samples after the one before it
  std::vector<float> taps;   // `up` filters of 2 * half values
  std::vector<float> input;  // mono, from sample `first` on
  int64_t first, heard = 0, made = 0;

  void make(std::vector<int16_t>& out, int64_t end) {
    for (; made < end; ++made) {
      const int64_t at = made * down / up;
      if (at + half >= first + static_cast<int64_t>(input.size())) break;
      const float* h = &taps[made * down % up * 2 * half];
      const float* x = &input[at - half + 1 - first];
      float sum = 0;
      for (int i = 0; i < 2 * half; ++i) sum += h[i] * x[i];
      out.push_back(static_cast<int16_t>(std::lrint(std::clamp(sum, -32768.f, 32767.f))));
    }
    const int64_t unused = std::min<int64_t>(made * down / up - half + 1 - first, input.size());
    if (unused > 0) {
      input.erase(input.begin(), input.begin() + unused);
      first += unused;
    }
  }
public:
  const int rate, channels;
  Resampler(int rate, int channels) : rate(rate), channels(channels) {
    if (rate < 8000 || rate > 192000 || channels < 1 || channels > 8) throw std::runtime_error("E_PCM");
    const int common = std::gcd(rate, target);
    up = target / common;
    down = rate / common;
    const double cut = 0.94 * std::min(1.0, double(target) / rate);  // of the input's upper limit
    half = static_cast<int>(std::ceil(24 / cut));
    first = 1 - half;
    input.assign(half - 1, 0.f);
    if (rate == target) return;
    const double pi = std::acos(-1.0);
    taps.resize(size_t(up) * 2 * half);
    for (int phase = 0; phase < up; ++phase) {
      float* h = &taps[size_t(phase) * 2 * half];
      double sum = 0;
      for (int i = 0; i < 2 * half; ++i) {
        const double x = i - half + 1 - double(phase) / up, w = x / half;
        const double sinc = x == 0 ? cut : std::sin(pi * cut * x) / (pi * x);
        h[i] = static_cast<float>(sinc * (0.42 + 0.5 * std::cos(pi * w) + 0.08 * std::cos(2 * pi * w)));
        sum += h[i];
      }
      for (int i = 0; i < 2 * half; ++i) h[i] = static_cast<float>(h[i] / sum);
    }
  }
  void add(const int16_t* pcm, size_t frames, std::vector<int16_t>& out) {
    heard += frames;
    for (size_t i = 0; i < frames; ++i) {
      int sum = 0;
      for (int c = 0; c < channels; ++c) sum += *pcm++;
      if (rate == target) out.push_back(static_cast<int16_t>(sum / channels));
      else input.push_back(float(sum) / channels);
    }
    if (rate != target) make(out, INT64_MAX);
  }
  void finish(std::vector<int16_t>& out) {
    if (rate == target) return;
    input.insert(input.end(), half + 1, 0.f);
    make(out, (heard * up + down - 1) / down);
  }
};
}
