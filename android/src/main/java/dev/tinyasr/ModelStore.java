package dev.tinyasr;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import java.util.zip.GZIPInputStream;

// The downloaded models: one folder and one list of running downloads for the process, so that modules before and
// after a reload never download a file twice. Nothing here touches the engine or its worker.
// A file under its own name is always complete; unfinished ones end in ".part". The same rules are in
// ios/ModelStore.mm.
final class ModelStore {
  interface Listener {
    void progress(double share);
    void done(String path, String error); // once; `error` is null if it worked
  }
  private static final class Failed extends Exception {
    Failed(String reason) { super(reason); }
  }
  private static final class Waiter {
    Object owner;
    int id;
    Listener listener;
  }
  private static final long UNPACKED_LIMIT = 128L * 1024 * 1024;
  // Ends idle threads. Every download has its own; they wait for the network most of the time.
  private static final ExecutorService threads = new ThreadPoolExecutor(0, Integer.MAX_VALUE, 1, TimeUnit.SECONDS,
    new SynchronousQueue<>(), work -> new Thread(work, "tinyasr-download"));
  // Under the lock of this map: itself and the fields of every Download that are not final.
  private static final Map<String, Download> running = new HashMap<>();
  private static boolean swept;

  // `file` comes from JavaScript: it must not leave the folder.
  private static boolean isName(String file) { return file.matches("[A-Za-z0-9_][A-Za-z0-9_.-]*") && !file.endsWith(".part"); }
  private static File find(File folder, String file) throws Failed {
    if (!isName(file)) throw new Failed("E_ARGUMENT");
    return new File(folder, file);
  }

  // Its path, "" if it is not there.
  static String path(File folder, String file) throws Exception {
    File there = find(folder, file);
    return there.isFile() ? there.getPath() : "";
  }
  static String delete(File folder, String file) throws Exception {
    File old = find(folder, file);
    synchronized (running) {
      if (running.containsKey(file)) throw new Failed("E_BUSY The model is being downloaded");
      if (!old.delete() && old.exists()) throw new Failed("E_STORAGE");
    }
    return old.getPath();
  }

  static void download(File folder, Object owner, int id, String url, String file, String sha256, double size,
                       Listener listener) {
    Waiter waiter = new Waiter();
    waiter.owner = owner;
    waiter.id = id;
    waiter.listener = listener;
    String path, error = null;
    try {
      if (!url.matches("https?://.+") || !sha256.matches("[0-9a-f]{64}") || !(size >= 1)) throw new Failed("E_ARGUMENT");
      synchronized (running) {
        path = path(folder, file);
        if (path.isEmpty()) {
          Download download = running.get(file);
          if (download != null) { download.waiters.add(waiter); return; }
          download = new Download(folder, url, file, sha256, (long) size);
          download.waiters.add(waiter);
          threads.execute(download); // it cannot end before this lock is free
          running.put(file, download);
          return;
        }
      }
    } catch (Throwable e) { // also: no thread could start
      path = null;
      error = e instanceof Failed ? e.getMessage() : "E_UNKNOWN " + e.getMessage();
    }
    listener.done(path, error);
  }

  // False if nobody waits under this id. Afterwards no part of a file is left.
  static boolean cancel(Object owner, int id) {
    Waiter found = null;
    synchronized (running) {
      for (Download download : new ArrayList<>(running.values())) {
        for (Waiter waiter : download.waiters) if (waiter.owner == owner && waiter.id == id) found = waiter;
        if (found == null) continue;
        download.waiters.remove(found);
        if (download.waiters.isEmpty()) download.cancel(); // otherwise others still want it
        break;
      }
    }
    if (found == null) return false;
    found.listener.done(null, "E_CANCELLED");
    return true;
  }
  static void cancelAll(Object owner) {
    List<Integer> ids = new ArrayList<>();
    synchronized (running) {
      for (Download download : running.values())
        for (Waiter waiter : download.waiters) if (waiter.owner == owner) ids.add(waiter.id);
    }
    for (int id : ids) cancel(owner, id);
  }

  private static final class Download implements Runnable {
    final File folder;
    final String url, file, sha256;
    final long size;
    final List<Waiter> waiters = new ArrayList<>();
    volatile boolean cancelled;
    HttpURLConnection connection;
    final File archive, part; // at the same time, before the file gets its name

    Download(File folder, String url, String file, String sha256, long size) {
      this.folder = folder;
      this.url = url;
      this.file = file;
      this.sha256 = sha256;
      this.size = size;
      String name = file + "." + UUID.randomUUID();
      archive = new File(folder, name + ".gz.part");
      part = new File(folder, name + ".part");
    }
    // Under the lock. The thread may wait for the network a little longer, but it makes no file any more.
    void cancel() {
      cancelled = true;
      running.remove(file); // a new call starts again and does not join this one
      archive.delete();
      part.delete();
      HttpURLConnection http = connection;
      // Ends a read that waits. Closing may use the network, which not every thread may do.
      if (http != null) try { threads.execute(http::disconnect); } catch (Throwable e) { /* it times out */ }
    }
    private FileOutputStream create(File file) throws Failed {
      synchronized (running) {
        check();
        sweep(folder);
        try { return new FileOutputStream(file); } catch (IOException e) { throw new Failed("E_STORAGE"); }
      }
    }

    @Override public void run() {
      String error = null;
      try { fetch(); }
      catch (Failed e) { error = e.getMessage(); }
      catch (Throwable e) { error = "E_UNKNOWN " + e.getClass().getSimpleName(); }
      List<Waiter> all;
      synchronized (running) {
        if (running.get(file) == this) running.remove(file);
        all = new ArrayList<>(waiters); // none if it was cancelled
      }
      for (Waiter waiter : all) waiter.listener.done(error == null ? new File(folder, file).getPath() : null, error);
    }
    private void check() throws Failed { if (cancelled) throw new Failed("E_CANCELLED"); }

    private void fetch() throws Failed {
      if (!folder.isDirectory() && !folder.mkdirs() && !folder.isDirectory()) throw new Failed("E_STORAGE");
      // For the archive and the unpacked file, which is a little larger.
      if (folder.getUsableSpace() / 3 < size) throw new Failed("E_STORAGE not enough free space");
      HttpURLConnection http = null;
      try {
        try {
          http = (HttpURLConnection) new URL(url).openConnection();
          synchronized (running) {
            check();
            connection = http;
          }
          http.setConnectTimeout(30_000);
          http.setReadTimeout(60_000);
          http.setUseCaches(false);
          http.setRequestProperty("Accept-Encoding", "identity"); // the archive as it is
          http.setRequestProperty("User-Agent", "rn-tinyasr");
          int status = http.getResponseCode();
          if (status != 200) throw new Failed("E_NETWORK HTTP " + status);
          // iOS would unpack it by itself and leave nothing to check, so neither platform takes it.
          if (!"identity".equals(Objects.toString(http.getContentEncoding(), "identity")))
            throw new Failed("E_NETWORK the server sent Content-Encoding");
        }
        catch (SecurityException e) { throw new Failed("E_NETWORK the app lacks the INTERNET permission"); }
        catch (IOException | RuntimeException e) { throw new Failed("E_NETWORK"); }
        receive(http);
        unpack();
        check();
        if (!part.renameTo(new File(folder, file))) throw new Failed("E_STORAGE");
        deleteOtherVersions();
      } finally {
        archive.delete();
        part.delete();
        if (http != null) http.disconnect();
      }
    }

    private void receive(HttpURLConnection http) throws Failed {
      long got = 0;
      double told = 0;
      MessageDigest digest;
      try { digest = MessageDigest.getInstance("SHA-256"); }
      catch (java.security.GeneralSecurityException e) { throw new Failed("E_UNKNOWN no SHA-256"); }
      byte[] block = new byte[64 * 1024];
      try (OutputStream out = create(archive)) {
        InputStream in;
        try { in = http.getInputStream(); } catch (IOException e) { throw new Failed("E_NETWORK"); }
        for (;;) {
          int n;
          try { n = in.read(block); } catch (IOException | RuntimeException e) { throw new Failed("E_NETWORK"); }
          check();
          if (n < 0) break;
          got += n;
          if (got > size) throw new Failed("E_CHECKSUM");
          digest.update(block, 0, n);
          out.write(block, 0, n);
          double share = (double) got / size;
          if (share - told < 0.01 && share < 1) continue;
          if (share > told) tell(told = share);
        }
      } catch (IOException e) { throw new Failed("E_STORAGE"); }
      if (got < http.getContentLength()) throw new Failed("E_NETWORK"); // not every Java says so itself
      StringBuilder hash = new StringBuilder();
      for (byte b : digest.digest()) hash.append(String.format(Locale.ROOT, "%02x", b));
      if (got != size || !hash.toString().equals(sha256)) throw new Failed("E_CHECKSUM");
    }
    private void tell(double share) {
      List<Waiter> all;
      synchronized (running) { all = new ArrayList<>(waiters); }
      for (Waiter waiter : all) waiter.listener.progress(share);
    }

    private void unpack() throws Failed {
      byte[] block = new byte[64 * 1024];
      long got = 0;
      try (InputStream file = new FileInputStream(archive); FileOutputStream out = create(part)) {
        InputStream in;
        try { in = new GZIPInputStream(file, block.length); } catch (IOException e) { throw new Failed("E_CHECKSUM"); }
        for (;;) {
          int n;
          try { n = in.read(block); } catch (IOException e) { throw new Failed("E_CHECKSUM"); }
          check();
          if (n < 0) break;
          got += n;
          if (got > UNPACKED_LIMIT) throw new Failed("E_CHECKSUM larger than 128 MiB");
          out.write(block, 0, n);
        }
        out.getFD().sync(); // or a phone that loses power could keep the name without the data
      } catch (IOException e) { throw new Failed("E_STORAGE"); }
    }

    // "uk-0123456789ab.tzf" of an older release of this library; nothing would ever delete it.
    private void deleteOtherVersions() {
      String version = "-[0-9a-f]{12}\\.";
      String[] names = folder.list();
      if (names == null || !file.matches(".+" + version + "\\w+")) return;
      for (String name : names)
        if (!name.equals(file) && name.matches("[\\w.-]+" + version + "\\w+")
            && name.replaceFirst(version, ".").equals(file.replaceFirst(version, "."))) new File(folder, name).delete();
    }
  }
  // Under the lock, before this process makes its first part: what a killed app left.
  private static void sweep(File folder) {
    if (swept) return;
    swept = true;
    File[] parts = folder.listFiles((dir, name) -> name.endsWith(".part"));
    if (parts != null) for (File part : parts) part.delete();
  }
}
