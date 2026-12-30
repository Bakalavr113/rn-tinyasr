// The wrapper with the real engine, on this computer. Paths and words are never printed.
//   c++ -std=c++17 -O2 -Icpp -Ivendor/include tests/native-smoke.cpp vendor/engine/target/release/libtinyasr.a -o smoke
//   ./smoke runs model vad language file.pcm...     (speech as PCM16LE, mono, 16 kHz)
#include "Engine.hpp"
#include <chrono>
#include <fstream>
#include <iostream>
#include <iterator>
#include <thread>
#ifdef __APPLE__
#include <mach/mach.h>
static double memory() {
  task_vm_info_data_t info{};
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &count);
  return info.phys_footprint / 1048576.;
}
#else
static double memory() { return 0; }
#endif
using Clock = std::chrono::steady_clock;
static double since(Clock::time_point t) { return std::chrono::duration<double>(Clock::now() - t).count(); }
static void check(bool ok, const char* what) { if (!ok) throw std::runtime_error(what); }
static bool cancelled(const std::function<void()>& work) {
  try { work(); } catch (const std::runtime_error& e) { return std::string(e.what()) == "E_CANCELLED"; }
  return false;
}

int main(int argc, char** argv) try {
  if (argc < 6) return 2;
  const int runs = std::atoi(argv[1]);
  const std::string model = argv[2], vad = argv[3], language = argv[4], first = argv[5];
  tiny::Engine engine;
  int id = 0;
  for (int i = 5; i < argc; ++i) {
    const auto start = Clock::now();
    double last = 0;
    const auto words = engine.run(model, vad, language, argv[i], [&](double p) {
      check(p >= last && p <= 1, "the progress went back");
      last = p;
      return true;
    }, ++id);
    check(last == 1 && words.find("\"text\"") != std::string::npos, "no words");
    std::cout << "file " << i - 4 << ": " << tiny::Recording(argv[i]).size() / 32000. << " s in " << since(start) << " s\n";
  }

  // The same recording again and again: the same words, and no growing memory.
  const auto expected = engine.run(model, vad, language, first, {}, ++id);
  double early = 0;
  for (int i = 0; i < runs; ++i) {
    check(engine.run(model, vad, language, first, {}, ++id) == expected, "other words");
    if (i == runs / 10) early = memory();
  }
  std::cout << runs << " runs: " << early << " MiB, then " << memory() << " MiB\n";

  // Live, in tenths of a second.
  std::ifstream file(first, std::ios::binary);
  const std::string bytes{std::istreambuf_iterator<char>(file), {}};
  const auto pcm = reinterpret_cast<const int16_t*>(bytes.data());
  const size_t samples = bytes.size() / 2;
  const auto live = [&](size_t until) {
    engine.begin(++id, model, vad, language);
    std::string all;
    for (size_t at = 0; at < until; at += 1600) all += engine.push(id, pcm + at, std::min<size_t>(1600, until - at));
    return all;
  };
  for (int i = 0; i < std::max(1, runs / 20); ++i) {
    const auto all = live(samples) + engine.finish(id);
    check(all.find("\"commit\"") != std::string::npos, "no final words");
  }
  live(samples / 2);
  engine.discard();
  std::cout << "live: " << memory() << " MiB\n";

  // Cancelled at any moment, a loading model included; the next call works.
  for (int i = 0; i < std::max(10, runs / 10); ++i) {
    if (i % 5 == 0) engine.release();
    const int job = ++id;
    std::thread other([&] {
      std::this_thread::sleep_for(std::chrono::milliseconds(i * 7 % 160));
      engine.cancel(job);
    });
    const bool stopped = cancelled([&] { for (;;) engine.run(model, vad, language, first, {}, job); });
    other.join();
    check(stopped, "not cancelled");
  }
  check(engine.run(model, vad, language, first, {}, ++id) == expected, "other words after a cancel");
  for (int i = 0; i < std::max(5, runs / 20); ++i) { engine.release(); engine.load(++id, model, vad); }
  engine.release();
  std::cout << "cancelled and reloaded: " << memory() << " MiB without a model\n";
} catch (const std::exception& e) {
  std::cerr << "failed: " << e.what() << "\n";
  return 1;
}
