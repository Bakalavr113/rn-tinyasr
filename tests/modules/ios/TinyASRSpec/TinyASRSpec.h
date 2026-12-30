// Stands in for the header Codegen makes from src/NativeTinyASR.ts.
#import <Foundation/Foundation.h>
#include <memory>
typedef void (^RCTPromiseResolveBlock)(id);
typedef void (^RCTPromiseRejectBlock)(NSString *, NSString *, NSError *);
#define RCT_EXPORT_MODULE(name)
namespace facebook::react {
struct TurboModule { virtual ~TurboModule() = default; };
struct ObjCTurboModule { struct InitParams {}; };
struct NativeTinyASRSpecJSI : TurboModule { NativeTinyASRSpecJSI(const ObjCTurboModule::InitParams &) {} };
}
@protocol NativeTinyASRSpec <NSObject>
- (void)transcribe:(NSString *)model vad:(NSString *)vad language:(NSString *)language
               pcm:(NSString *)pcm resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)unload:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
@end
