// ios/AudioDecoder.hpp on real files of a 440 Hz tone; every argument must give the same loudness and length.
#include "AudioDecoder.hpp"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>

static void check(bool ok, const char* what) {
  if (!ok) { std::fprintf(stderr, "%s\n", what); std::exit(1); }
}
static const char* reason(const char* path) {
  static std::string why;
  why = "none";
  try { tiny::AudioDecoder d(path); d.read([](const int16_t*, size_t, int) { return true; }); }
  catch (const std::runtime_error& e) { why = e.what(); }
  return why.c_str();
}
int main(int argc, char** argv) {
  for (int i = 1; i < argc; ++i) {
    tiny::AudioDecoder decoder(argv[i]);
    check(std::abs(decoder.seconds() - 3) < 0.2, "another length");
    double loudest = 0;
    size_t frames = 0;
    decoder.read([&](const int16_t* pcm, size_t n, int channels) {
      check(n > 0, "an empty block");
      check(n <= 16000, "a block of another size");
      for (size_t f = 0; f < n; ++f)
        for (int c = 0; c < channels; ++c) loudest = std::max(loudest, std::abs(double(pcm[f * channels + c])));
      frames += n;
      return true;
    });
    check(frames > 2.8 * 16000 && frames < 3.2 * 16000, "samples are missing");
    check(loudest > 14000, "a channel is missing");
    int blocks = 0;
    tiny::AudioDecoder(argv[i]).read([&](const int16_t*, size_t, int) { return ++blocks < 2; });
    check(blocks == 2, "read on for nobody");
    // An exception of the consumer leaves the decoder clean.
    try {
      tiny::AudioDecoder(argv[i]).read([](const int16_t*, size_t, int) -> bool { throw std::runtime_error("E_CANCELLED"); });
      check(false, "not cancelled");
    } catch (const std::runtime_error& e) { check(std::string(e.what()) == "E_CANCELLED", e.what()); }
  }
  std::ofstream("empty").flush();
  std::ofstream("noise.m4a") << std::string(5000, 'x');
  for (const char* bad : {"", "missing", ".", "empty", "noise.m4a", "pipe"})
    check(std::string(reason(bad)) == "E_PCM", bad);
}
