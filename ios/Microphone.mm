#import "Microphone.h"
#import <AVFoundation/AVFoundation.h>
#import <UIKit/UIKit.h>
#include <mutex>
#include <stdexcept>

@implementation TinyASRMicrophone {
  std::function<void(const int16_t *, size_t)> _samples;
  std::function<void(const char *)> _ended;
  AVAudioEngine *_engine;
  NSMutableArray *_observers;
  std::mutex _lock;   // held while a block runs, so that none runs after stop
  std::mutex _setup;  // held while the engine is changed. Never taken with _lock held: stopping may wait for a tap.
  BOOL _running, _background;
  BOOL _open;         // the audio session is ours; worker only
  AVAudioSessionCategory _oldCategory;
  AVAudioSessionMode _oldMode;
  AVAudioSessionCategoryOptions _oldOptions;
}

+ (void)authorize {
  // iOS ends an app that asks without this text.
  if (![NSBundle.mainBundle objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"])
    throw std::runtime_error("E_PERMISSION NSMicrophoneUsageDescription is missing in Info.plist");
  __block BOOL allowed = NO;
  dispatch_semaphore_t answered = dispatch_semaphore_create(0);
  void (^answer)(BOOL) = ^(BOOL granted) {
    allowed = granted;
    dispatch_semaphore_signal(answered);
  };
  if (@available(iOS 17.0, *)) [AVAudioApplication requestRecordPermissionWithCompletionHandler:answer];
  else [AVAudioSession.sharedInstance requestRecordPermission:answer];
  dispatch_semaphore_wait(answered, DISPATCH_TIME_FOREVER);
  if (!allowed) throw std::runtime_error("E_PERMISSION");
}

- (instancetype)initWithSamples:(std::function<void(const int16_t *, size_t)>)samples
                          ended:(std::function<void(const char *)>)ended {
  if ((self = [super init])) {
    _samples = std::move(samples);
    _ended = std::move(ended);
    _engine = [AVAudioEngine new];
    _observers = [NSMutableArray new];
    [self observe:UIApplicationDidEnterBackgroundNotification object:nil with:
      ^(TinyASRMicrophone *mic, NSNotification *) { [mic leave]; }];
    // It may have left the screen before. Only the main thread may ask, and the worker must not wait for it.
    __weak TinyASRMicrophone *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (UIApplication.sharedApplication.applicationState == UIApplicationStateBackground) [weakSelf leave];
    });
  }
  return self;
}

- (void)end:(const char *)reason {
  std::lock_guard<std::mutex> l(_lock);
  if (!_running) return;
  _running = NO;
  _ended(reason);
}

- (void)leave {
  {
    std::lock_guard<std::mutex> l(_lock);
    _background = YES;
  }
  [self end:"background"];
}

- (void)observe:(NSNotificationName)name object:(id)object with:(void (^)(TinyASRMicrophone *, NSNotification *))block {
  __weak TinyASRMicrophone *weakSelf = self;
  [_observers addObject:[NSNotificationCenter.defaultCenter addObserverForName:name object:object queue:nil
    usingBlock:^(NSNotification *note) {
      TinyASRMicrophone *mic = weakSelf;
      if (mic) block(mic, note);
    }]];
}

// The hardware format changes with the route, so this runs again for headphones that come or go.
- (BOOL)connect {
  AVAudioInputNode *input = _engine.inputNode;
  [input removeTapOnBus:0];
  AVAudioFormat *from = [input outputFormatForBus:0];
  if (from.sampleRate <= 0 || from.channelCount < 1) return NO;
  AVAudioFormat *to = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16 sampleRate:16000
                                                         channels:1 interleaved:YES];
  AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:from toFormat:to];
  if (!converter) return NO;
  converter.downmix = YES;
  __weak TinyASRMicrophone *weakSelf = self;
  [input installTapOnBus:0 bufferSize:AVAudioFrameCount(from.sampleRate / 10) format:from
                   block:^(AVAudioPCMBuffer *buffer, AVAudioTime *) {
    TinyASRMicrophone *mic = weakSelf;
    if (!mic) return;
    const auto room = AVAudioFrameCount(buffer.frameLength * 16000 / from.sampleRate) + 512;
    AVAudioPCMBuffer *out = [[AVAudioPCMBuffer alloc] initWithPCMFormat:to frameCapacity:room];
    __block BOOL given = NO;
    NSError *error = nil;
    // "No data now" keeps the converter's history for the next buffer.
    const auto status = [converter convertToBuffer:out error:&error withInputFromBlock:
      ^AVAudioBuffer *(AVAudioPacketCount, AVAudioConverterInputStatus *state) {
        *state = given ? AVAudioConverterInputStatus_NoDataNow : AVAudioConverterInputStatus_HaveData;
        if (given) return nil;
        given = YES;
        return buffer;
      }];
    if (status == AVAudioConverterOutputStatus_Error) { [mic end:"interrupted"]; return; }
    std::lock_guard<std::mutex> l(mic->_lock);
    if (mic->_running && out.frameLength) mic->_samples(out.int16ChannelData[0], out.frameLength);
  }];
  [_engine prepare];
  return [_engine startAndReturnError:nil];
}
- (BOOL)running {
  std::lock_guard<std::mutex> l(_lock);
  return _running;
}
// Also NO once stopped.
- (BOOL)tryConnect {
  std::lock_guard<std::mutex> l(_setup);
  if (![self running]) return NO;
  @try { return [self connect]; } @catch (NSException *) { return NO; }  // the tap refuses some formats this way
}

- (void)start {
  {
    std::lock_guard<std::mutex> l(_lock);
    if (_background) { _ended("background"); return; }
    _running = YES;
  }
  AVAudioSession *session = AVAudioSession.sharedInstance;
  _oldCategory = session.category;
  _oldMode = session.mode;
  _oldOptions = session.categoryOptions;
  _open = YES;
  [self observe:AVAudioSessionInterruptionNotification object:session with:^(TinyASRMicrophone *mic, NSNotification *n) {
    if ([n.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue] == AVAudioSessionInterruptionTypeBegan)
      [mic end:"interrupted"];
  }];
  [self observe:AVAudioSessionMediaServicesWereResetNotification object:session with:
    ^(TinyASRMicrophone *mic, NSNotification *) { [mic end:"interrupted"]; }];
  // The engine has stopped itself. It must not be changed inside this notification.
  [self observe:AVAudioEngineConfigurationChangeNotification object:_engine with:
    ^(TinyASRMicrophone *mic, NSNotification *) {
      dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        if (![mic tryConnect]) [mic end:"interrupted"];
      });
    }];
  const BOOL started = [session setCategory:AVAudioSessionCategoryRecord mode:AVAudioSessionModeDefault options:0
                                      error:nil] && [session setActive:YES error:nil] && [self tryConnect];
  // Not a failure if it has ended meanwhile: the reason is told already.
  if (!started && [self running]) {
    [self stop];
    throw std::runtime_error("E_MICROPHONE");
  }
}

- (void)stop {
  {
    std::lock_guard<std::mutex> l(_lock);
    _running = NO;
  }
  for (id observer in _observers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  [_observers removeAllObjects];
  if (!_open) return;
  _open = NO;
  std::lock_guard<std::mutex> l(_setup);
  [_engine.inputNode removeTapOnBus:0];
  [_engine stop];
  AVAudioSession *session = AVAudioSession.sharedInstance;
  [session setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
  if (_oldCategory) [session setCategory:_oldCategory mode:_oldMode options:_oldOptions error:nil];
}
@end
