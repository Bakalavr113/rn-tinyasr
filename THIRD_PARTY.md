# Third-party components

## In the package

- **TinyASR** (`vendor/`: headers and compiled libraries), <https://github.com/dkaraush/tinyasr> at the commit in
  `vendor/ENGINE_VERSION`. Apache License 2.0, see `TinyASR-LICENSE`. Unmodified. It has no other Rust dependencies.
- **Rust standard library**, compiled into the same libraries. MIT or Apache License 2.0,
  <https://github.com/rust-lang/rust/blob/master/COPYRIGHT>.

## Downloaded by `tinyasr-models`, `downloadModel()` or `downloadExtra()`, not in the package

If you ship these files in your app, or download them from your own server, their terms apply to it.

- **en-ru-uk.tzf**, part of TinyASR, Apache License 2.0. According to its authors it was trained mainly on
  [YODAS v3](https://huggingface.co/datasets/espnet/yodas3) (CC BY 3.0).
- **The other `.tzf` models**, part of TinyASR, Apache License 2.0. See TinyASR for their training data.
- **tinylid.bin** (language detection) and **tinypar.tpar** (paragraphs), part of TinyASR, Apache License 2.0. See
  TinyASR for their training data. The detector has the encoder of OpenAI Whisper tiny, which is under the MIT License.
- **silero_vad.onnx**, [Silero VAD](https://github.com/snakers4/silero-vad), MIT License.
