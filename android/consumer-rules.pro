# Found by name from android/bridge.cpp.
-keep class dev.tinyasr.TinyASRModule {
  native <methods>;
  void onProgress(int, double, double);
  void onBatches(int, byte[]);
  void onCaptureClosed();
}
