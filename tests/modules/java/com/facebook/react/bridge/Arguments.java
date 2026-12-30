package com.facebook.react.bridge;
public class Arguments {
  public static WritableMap createMap() {
    var map = new java.util.HashMap<String, Object>();
    return new WritableMap() {
      public Object get(String key) { return map.get(key); }
      public void putInt(String key, int value) { map.put(key, value); }
      public void putDouble(String key, double value) { map.put(key, value); }
      public void putString(String key, String value) { map.put(key, value); }
    };
  }
}
