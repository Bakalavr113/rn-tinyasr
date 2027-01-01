#pragma once
#include <AudioToolbox/AudioToolbox.h>
#include <algorithm>
#include <climits>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <vector>

namespace tiny {
// A WAV, M4A, MP3 or other local file that iOS can decode, as interleaved 16 kHz PCM16 with the channels of the
// file: the system would drop all channels but the first. Serial worker only. Nothing is written to disk.
class AudioDecoder {
  ExtAudioFileRef file = nullptr;
  UInt32 channels = 0;
  double length = 0;

  template <class T> void get(ExtAudioFilePropertyID id, T& value) const {
    UInt32 size = sizeof value;
    if (ExtAudioFileGetProperty(file, id, &size, &value)) throw std::runtime_error("E_PCM");
  }
  void open(const std::string& path) {
    struct stat st;
    // Not a pipe: opening one waits for its writer.
    if (path.empty() || path.find('\0') != std::string::npos || ::stat(path.c_str(), &st) || !S_ISREG(st.st_mode))
      throw std::runtime_error("E_PCM");
    const auto url = CFURLCreateFromFileSystemRepresentation(
      nullptr, reinterpret_cast<const UInt8*>(path.data()), path.size(), false);
    if (!url) throw std::runtime_error("E_PCM");
    const auto failed = ExtAudioFileOpenURL(url, &file);
    CFRelease(url);
    if (failed) { file = nullptr; throw std::runtime_error("E_PCM"); }
    AudioStreamBasicDescription source{};
    get(kExtAudioFileProperty_FileDataFormat, source);
    channels = source.mChannelsPerFrame;
    if (channels < 1 || channels > 8 || !(source.mSampleRate > 0)) throw std::runtime_error("E_PCM");
    SInt64 frames = 0;
    get(kExtAudioFileProperty_FileLengthFrames, frames);
    length = std::max(0.0, frames / source.mSampleRate);
    AudioStreamBasicDescription format{};
    format.mSampleRate = 16000;
    format.mFormatID = kAudioFormatLinearPCM;
    format.mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked;
    format.mBytesPerPacket = format.mBytesPerFrame = 2 * channels;
    format.mFramesPerPacket = 1;
    format.mChannelsPerFrame = channels;
    format.mBitsPerChannel = 16;
    if (ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, sizeof format, &format))
      throw std::runtime_error("E_PCM");
  }
public:
  explicit AudioDecoder(const std::string& path) {
    try { open(path); } catch (...) { if (file) ExtAudioFileDispose(file); throw; }
  }
  ~AudioDecoder() { ExtAudioFileDispose(file); }
  AudioDecoder(const AudioDecoder&) = delete;
  AudioDecoder& operator=(const AudioDecoder&) = delete;
  double seconds() const { return length; }
  // consume(const int16_t* interleaved, size_t frames, int channels), a second at most at a time. False ends the reading.
  template <class F> void read(F&& consume) {
    std::vector<int16_t> samples(16000 * channels);
    for (;;) {
      AudioBufferList buffers{1, {{channels, UInt32(samples.size() * 2), samples.data()}}};
      UInt32 frames = 16000;
      if (ExtAudioFileRead(file, &frames, &buffers)) throw std::runtime_error("E_READ");
      if (!frames) return;
      if (!consume(samples.data(), size_t(frames), int(channels))) return;
    }
  }
};
}
