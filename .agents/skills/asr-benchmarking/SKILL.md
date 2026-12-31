---
name: asr-benchmarking
description: Use for TinyASR accuracy, WER, timestamp, latency, memory and battery benchmarks or comparisons with Whisper and sherpa-onnx on desktop and mobile.
---

# Reproducible ASR comparisons

Identify the measurement layer (engine, native wrapper or JS end to end). Read cpp/Engine.hpp and src/index.ts for current limits and event semantics. Keep desktop results separate from phone results.

## Inputs and scoring

- Use authorized local recordings and human references. Keep raw speech, transcripts and paths private. Pair systems by opaque clip ID, identical audio boundaries and language policy. Record corpus version, speaker split, duration, language, noise and synthetic versus real origin. Report mixed speech separately with the chosen language.
- The current wrapper accepts up to 30 seconds of 16 kHz mono signed little-endian PCM16. Duration in seconds equals bytes / 32000. Label external chunking and repeated clips explicitly. Repetition tests throughput, not coverage.
- Score the final Word array after finish. When replaying batches, append commit words, reset on replace and append replacement words, ignore partials. Respect join when reconstructing text.
- Freeze one normalization and tokenization policy for references and all hypotheses. Document Unicode normalization, case, punctuation, internal apostrophes, hyphens and numbers. Preserve language-specific letters. Report corpus WER as 100 × sum(substitutions + deletions + insertions) / sum(reference words). For example, 2 errors in 10 words and 1 in 90 give 3%. Report silence false positives separately. Count failures and missing outputs explicitly.
- For timestamps compare matched words against aligned references in a common time unit. Report coverage and absolute start/end errors. Without references check ordering and bounds only.

## Performance and reporting

Record device, OS, build mode, engine revision, model and VAD hashes, quantization, backend, threads and decoding options. Compare specific models. Separate cold load, warm recognition and full file-to-result time. Use a monotonic clock, include finish and disclose preprocessing. Alternate engine order, record repetitions and summarize median and spread.

RTF equals elapsed seconds divided by audio seconds. State the timing boundary. Report peak memory with metric and baseline. For energy tests control screen state, charging and temperature, and use equal audio duration. Leave unmeasured metrics blank. Report per-language sample counts, errors and failure rates alongside timings. Keep vendor claims separate from measured results.
