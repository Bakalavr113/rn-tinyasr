#import "RNTinyASR.h"
#import "Microphone.h"
#import "ModelStore.h"
#include "AudioDecoder.hpp"
#include "Engine.hpp"
#include <atomic>

static NSString *text(const std::string &s) { return [NSString stringWithUTF8String:s.c_str()] ?: @"E_READ"; }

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
      dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
  }
  return self;
}

// One piece of work at a time; a live session keeps others out between its calls too. The task may throw C++ exceptions.
- (void)submit:(int)job resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
          task:(id (^)(tiny::Engine &))task {
  if (_closed.load()) { reject(@"E_ASR", @"E_CANCELLED", nil); return; }
  if (_busy.exchange(true)) { reject(@"E_BUSY", @"Busy", nil); return; }
  const int live = _engine.live();
  if (live && live != job) {
    _busy.store(false);
    reject(@"E_BUSY", @"Busy", nil);
    return;
  }
  dispatch_async(_worker, ^{
    id value = nil;
    NSString *failure = nil;
    try {
      value = task(self->_engine);
    } catch (const std::exception &e) {
      failure = text(e.what());
      self->_engine.discard();
    }
    self->_busy.store(false);
    if (failure) reject(@"E_ASR", failure, nil); else resolve(value);
  });
}
- (void)tell:(int)job type:(NSString *)type progress:(double)progress duration:(double)duration
     batches:(const std::string &)batches {
  if (_closed.load()) return;
  @autoreleasepool {
    [self emitOnEvent:@{@"id": @(job), @"type": type, @"progress": @(progress),
                        @"duration": @(duration), @"batches": text(batches)}];
  }
}

- (NSString *)modelState { return @(_engine.state()); }
- (void)load:(double)job model:(NSString *)model vad:(NSString *)vad
     resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:job resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    engine.load(job, model.UTF8String, vad.UTF8String);
    return @YES;
  }];
}
- (void)unload:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:0 resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    engine.release();
    return @YES;
  }];
}
- (void)transcribe:(NSString *)model vad:(NSString *)vad language:(NSString *)language
             terms:(NSString *)terms paragraphs:(NSString *)paragraphs detector:(NSString *)detector
              path:(NSString *)path id:(double)job decode:(BOOL)decode stream:(BOOL)stream
           resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:job resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    const auto progress = [&, tell = tiny::every1Percent([&](double p) {
      [self tell:job type:@"progress" progress:p duration:engine.duration() batches:"[]"];
    })](double p) mutable {
      const auto news = stream ? engine.news() : std::string();
      if (!news.empty()) [self tell:job type:@"words" progress:0 duration:0 batches:news];
      return tell(p);
    };
    if (!decode)
      return text(engine.run(model.UTF8String, vad.UTF8String, language.UTF8String, path.UTF8String, progress, job,
                             terms.UTF8String, paragraphs.UTF8String, detector.UTF8String));
    tiny::AudioDecoder audio(path.UTF8String);
    engine.openFile(job, model.UTF8String, vad.UTF8String, language.UTF8String, audio.seconds(), progress,
                    terms.UTF8String, paragraphs.UTF8String, detector.UTF8String);
    audio.read([&](const int16_t *pcm, size_t frames, int channels) {
      engine.feed(pcm, frames, 16000, channels);
      return true;
    });
    return text(engine.closeFile());
  }];
}
- (void)detect:(double)job detector:(NSString *)detector vad:(NSString *)vad languages:(NSString *)languages
          path:(NSString *)path decode:(BOOL)decode
       resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:job resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    if (!decode)
      return text(engine.detect(job, detector.UTF8String, vad.UTF8String, languages.UTF8String, path.UTF8String));
    tiny::AudioDecoder audio(path.UTF8String);
    engine.openDetection(job, detector.UTF8String, vad.UTF8String, languages.UTF8String);
    audio.read([&](const int16_t *pcm, size_t frames, int channels) {
      engine.feed(pcm, frames, 16000, channels);
      return engine.wants();
    });
    return text(engine.closeDetection());
  }];
}
- (void)begin:(double)job model:(NSString *)model vad:(NSString *)vad language:(NSString *)language terms:(NSString *)terms
   paragraphs:(NSString *)paragraphs detector:(NSString *)detector lowPower:(BOOL)lowPower
      resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:job resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    engine.begin(job, model.UTF8String, vad.UTF8String, language.UTF8String, terms.UTF8String,
                 paragraphs.UTF8String, detector.UTF8String, lowPower);
    return @YES;
  }];
}
- (void)push:(double)job pcm:(NSString *)pcm
     resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:job resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    const auto samples = tiny::fromBase64(pcm.UTF8String);
    return text(engine.push(job, samples.data(), samples.size()));
  }];
}
- (void)finish:(double)job resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:job resolve:resolve reject:reject task:^id(tiny::Engine &engine) { return text(engine.finish(job)); }];
}
- (void)listen:(double)job model:(NSString *)model vad:(NSString *)vad language:(NSString *)language terms:(NSString *)terms
   paragraphs:(NSString *)paragraphs detector:(NSString *)detector lowPower:(BOOL)lowPower autoStop:(BOOL)autoStop
       resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:job resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    auto &capture = engine.capture;
    TinyASRMicrophone *microphone = [[TinyASRMicrophone alloc]
      initWithSamples:[&capture](const int16_t *pcm, size_t n) { capture.push(pcm, n); }
                ended:[&capture](const char *reason) { capture.close(reason); }];
    // Made before the model loads, so that it sees the app leave the screen meanwhile.
    try {
      [TinyASRMicrophone authorize];
      engine.begin(job, model.UTF8String, vad.UTF8String, language.UTF8String, terms.UTF8String,
                 paragraphs.UTF8String, detector.UTF8String, lowPower);
      capture.begin();
      [microphone start];
      [self tell:job type:@"started" progress:0 duration:0 batches:"[]"];
      const auto end = engine.listen(job, [&](const std::string &batches) {
        [self tell:job type:@"words" progress:0 duration:0 batches:batches];
      }, [&] { [microphone stop]; }, autoStop);
      return text(end);
    } catch (...) {
      [microphone stop];
      throw;
    }
  }];
}
- (void)stopListening:(double)job resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  if (_engine.live() == int(job)) _engine.capture.close("stopped");
  resolve(@YES);
}
// Beside the worker. Synchronized, so that invalidate sees every download that has begun.
- (void)download:(double)job url:(NSString *)url file:(NSString *)file sha256:(NSString *)sha256 size:(double)size
         resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  @synchronized(self) {
    if (_closed.load()) { reject(@"E_ASR", @"E_CANCELLED", nil); return; }
    [TinyASRModelStore.shared download:url file:file sha256:sha256 size:size owner:self job:job
      progress:^(double share) { [self tell:job type:@"progress" progress:share duration:0 batches:"[]"]; }
      done:^(NSString *path, NSString *error) { if (error) reject(@"E_ASR", error, nil); else resolve(path); }];
  }
}
- (void)downloaded:(NSString *)file resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [TinyASRModelStore.shared find:file done:^(NSString *path, NSString *error) {
    if (error) reject(@"E_ASR", error, nil); else resolve(path);
  }];
}
- (void)deleteDownloaded:(NSString *)file resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [self submit:0 resolve:resolve reject:reject task:^id(tiny::Engine &engine) {
    engine.forget([TinyASRModelStore.shared remove:file].UTF8String);
    return @YES;
  }];
}
// Never busy. Settles when nothing of the work is left.
- (void)cancel:(double)job resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  _engine.cancel(job);
  // At once: the store may be unpacking a model.
  dispatch_async(_worker, ^{ if (self->_engine.live() == int(job)) self->_engine.discard(); });
  [TinyASRModelStore.shared cancel:job of:self done:^(BOOL found) {
    if (found) resolve(@YES); else dispatch_async(self->_worker, ^{ resolve(@YES); });
  }];
}
- (void)invalidate {
  @synchronized(self) { _closed.store(true); }
  [TinyASRModelStore.shared cancelAllOf:self];
  _engine.stop();
  dispatch_async(_worker, ^{ self->_engine.release(); });
}
- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeTinyASRSpecJSI>(params);
}
@end
