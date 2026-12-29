#import "RNTinyASR.h"
#include "Engine.hpp"
#include <atomic>

@implementation RNTinyASR {
  tiny::Engine _engine;
  std::atomic_bool _busy;
  std::atomic_bool _closed;
  dispatch_queue_t _worker;
}
RCT_EXPORT_MODULE(TinyASR)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (instancetype)init {
  if ((self = [super init])) {
    _busy.store(false);
    _closed.store(false);
    _worker = dispatch_queue_create("dev.tinyasr.worker",
      dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));
  }
  return self;
}
- (void)transcribe:(NSString *)model vad:(NSString *)vad language:(NSString *)language
               pcm:(NSString *)pcm resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  if (_closed.load()) { reject(@"E_ASR", @"E_CANCELLED", nil); return; }
  if (_busy.exchange(true)) { reject(@"E_BUSY", @"Busy", nil); return; }
  dispatch_async(_worker, ^{
    try {
      auto json = self->_engine.run(model.UTF8String, vad.UTF8String, language.UTF8String, pcm.UTF8String);
      self->_busy.store(false);
      resolve([NSString stringWithUTF8String:json.c_str()]);
    } catch (const std::exception& e) {
      self->_busy.store(false);
      reject(@"E_ASR", [NSString stringWithUTF8String:e.what()], nil);
    }
  });
}
- (void)unload:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  if (_closed.load()) { reject(@"E_ASR", @"E_CANCELLED", nil); return; }
  if (_busy.exchange(true)) { reject(@"E_BUSY", @"Busy", nil); return; }
  dispatch_async(_worker, ^{
    self->_engine.release();
    self->_busy.store(false);
    resolve(@YES);
  });
}
- (void)invalidate {
  _closed.store(true);
  _engine.stop();
  dispatch_async(_worker, ^{ self->_engine.release(); });
}
- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeTinyASRSpecJSI>(params);
}
@end
