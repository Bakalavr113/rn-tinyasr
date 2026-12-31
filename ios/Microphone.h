#import <Foundation/Foundation.h>
#include <cstddef>
#include <cstdint>
#include <functional>

// The microphone as mono 16 kHz PCM16. Failures are std::runtime_error. Worker only.
@interface TinyASRMicrophone : NSObject
// Asks the user the first time, and waits for the answer.
+ (void)authorize;
// `samples` runs on an audio thread. `ended` runs once at most, on any thread, when iOS ends the recording: a call or
// another app ("interrupted"), or the app left the screen ("background").
- (instancetype)initWithSamples:(std::function<void(const int16_t *, size_t)>)samples
                          ended:(std::function<void(const char *)>)ended;
// From then on it notices when the app leaves the screen; start then ends at once with "background".
- (void)start;
// Neither block runs after this. May be called again.
- (void)stop;
@end
