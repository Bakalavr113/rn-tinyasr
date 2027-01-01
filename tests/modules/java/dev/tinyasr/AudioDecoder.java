package dev.tinyasr;

import com.facebook.react.bridge.ReactApplicationContext;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.*;

// Stands in for the decoder of Android: reads the 16 kHz mono WAV files of the test.
final class AudioDecoder {
  interface Sink {
    void open(double seconds);
    boolean accept(ByteBuffer pcm, int offset, int size, int rate, int channels);
  }
  static void decode(ReactApplicationContext context, String path, Sink sink) throws IOException {
    if (context == null) throw new IOException("no context for a content URI");
    Path file = Paths.get(path);
    if (!Files.isRegularFile(file)) throw new IOException("E_PCM");
    byte[] wav = Files.readAllBytes(file);
    sink.open((wav.length - 44) / 32000.0);
    ByteBuffer buffer = ByteBuffer.allocateDirect(8 + 32000);
    for (int at = 44; at < wav.length; at += 32000) {
      int n = Math.min(32000, wav.length - at);
      buffer.position(8);
      buffer.put(wav, at, n);
      if (!sink.accept(buffer, 8, n, 16000, 1)) return;
    }
  }
}
