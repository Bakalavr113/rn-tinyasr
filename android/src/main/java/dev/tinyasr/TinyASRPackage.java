package dev.tinyasr;

import com.facebook.react.BaseReactPackage;
import com.facebook.react.bridge.*;
import com.facebook.react.module.model.*;
import java.util.Collections;

public final class TinyASRPackage extends BaseReactPackage {
  @Override public NativeModule getModule(String name, ReactApplicationContext context) {
    return NativeTinyASRSpec.NAME.equals(name) ? new TinyASRModule(context) : null;
  }
  @Override public ReactModuleInfoProvider getReactModuleInfoProvider() {
    String name = NativeTinyASRSpec.NAME;
    return () -> Collections.singletonMap(name, new ReactModuleInfo(
      name, TinyASRModule.class.getName(), false, false, false, true));
  }
}
