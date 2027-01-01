package dev.tinyasr;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.system.Os;
import android.system.OsConstants;
import java.io.FileDescriptor;
import java.io.IOException;
import java.nio.ByteBuffer;

// A local file that Android can decode (WAV with 16-bit samples, M4A, MP3) as interleaved PCM16. Its path, or a
// content:// URI that the app may read.
// Recognition worker only. Nothing is written to disk.
final class AudioDecoder {
  interface Sink {
    void open(double seconds); // 0: unknown
    // `pcm` is direct and only valid during the call. False: nothing more is needed.
    boolean accept(ByteBuffer pcm, int offset, int size, int rate, int channels);
  }
  // What the sink throws must not be taken for a failure of the codec, which throws the same types.
  private static final class SinkFailed extends RuntimeException {
    SinkFailed(RuntimeException cause) { super(cause); }
  }
  private static final long STALLED = 10_000_000_000L; // ns without any output

  static void decode(Context context, String path, Sink sink) throws IOException {
    MediaExtractor extractor = new MediaExtractor();
    MediaCodec codec = null;
    try {
      MediaFormat format = open(extractor, context, path);
      try {
        codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME));
        codec.configure(format, null, null, 0);
        codec.start();
      } catch (IOException | RuntimeException e) { throw new IOException("E_PCM"); }
      long micros = format.containsKey(MediaFormat.KEY_DURATION) ? format.getLong(MediaFormat.KEY_DURATION) : 0;
      sink.open(micros / 1e6);
      try { drain(extractor, codec, sink); }
      catch (SinkFailed e) { throw (RuntimeException) e.getCause(); }
      catch (RuntimeException e) { throw new IOException("E_READ"); }
    } finally {
      try { if (codec != null) codec.release(); } finally { extractor.release(); }
    }
  }

  // Selects the first audio track.
  private static MediaFormat open(MediaExtractor extractor, Context context, String path) throws IOException {
    FileDescriptor fd = null;
    AssetFileDescriptor shared = null;
    try {
      long from = 0, size = AssetFileDescriptor.UNKNOWN_LENGTH;
      if (path.startsWith("content://")) {
        shared = context.getContentResolver().openAssetFileDescriptor(Uri.parse(path), "r");
        from = shared.getStartOffset();
        size = shared.getDeclaredLength(); // a part of a larger file, or unknown
      } else {
        // Without waiting for the writer of a pipe, and checked on the open file.
        fd = Os.open(path, OsConstants.O_RDONLY | OsConstants.O_NONBLOCK | OsConstants.O_CLOEXEC, 0);
      }
      FileDescriptor file = shared != null ? shared.getFileDescriptor() : fd;
      android.system.StructStat stat = Os.fstat(file);
      if (!OsConstants.S_ISREG(stat.st_mode)) throw new IOException();
      extractor.setDataSource(file, from, size < 0 ? stat.st_size - from : size);
      for (int i = 0; i < extractor.getTrackCount(); ++i) {
        MediaFormat format = extractor.getTrackFormat(i);
        String mime = format.getString(MediaFormat.KEY_MIME);
        if (mime == null || !mime.startsWith("audio/")) continue;
        extractor.selectTrack(i);
        return format;
      }
    } catch (Exception e) {
      // The reason may name the path.
    } finally {
      if (shared != null) try { shared.close(); } catch (IOException ignored) {}
      if (fd != null) try { Os.close(fd); } catch (android.system.ErrnoException ignored) {}
    }
    throw new IOException("E_PCM");
  }

  private static void drain(MediaExtractor source, MediaCodec codec, Sink sink) throws IOException {
    MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
    boolean fed = false;
    long last = System.nanoTime();
    while ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) == 0) {
      if (System.nanoTime() - last > STALLED) throw new IOException("E_READ");
      int input = fed ? -1 : codec.dequeueInputBuffer(0);
      if (input >= 0) {
        int size = source.readSampleData(codec.getInputBuffer(input), 0);
        fed = size < 0;
        codec.queueInputBuffer(input, 0, Math.max(0, size), fed ? 0 : source.getSampleTime(),
            fed ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
        if (!fed) source.advance();
      }
      info.flags = 0; // kept from the last buffer when there is no output
      int output = codec.dequeueOutputBuffer(info, 10_000);
      if (output < 0) continue;
      if (info.size > 0) {
        MediaFormat format = codec.getOutputFormat(output);
        if (format.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
            format.getInteger(MediaFormat.KEY_PCM_ENCODING) != AudioFormat.ENCODING_PCM_16BIT)
          throw new IOException("E_PCM");
        boolean more;
        try {
          more = sink.accept(codec.getOutputBuffer(output), info.offset, info.size,
              format.getInteger(MediaFormat.KEY_SAMPLE_RATE), format.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
        } catch (RuntimeException e) { throw new SinkFailed(e); }
        if (!more) return;
      }
      codec.releaseOutputBuffer(output, false);
      last = System.nanoTime(); // the time the sink took is no stall
    }
  }
}
