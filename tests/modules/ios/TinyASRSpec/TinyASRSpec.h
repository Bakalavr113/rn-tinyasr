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
- (NSString *)modelState;
- (void)load:(double)id model:(NSString *)model vad:(NSString *)vad
     resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)unload:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)transcribe:(NSString *)model vad:(NSString *)vad language:(NSString *)language
             terms:(NSString *)terms paragraphs:(NSString *)paragraphs detector:(NSString *)detector
              path:(NSString *)path id:(double)id decode:(BOOL)decode stream:(BOOL)stream
           resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)detect:(double)id detector:(NSString *)detector vad:(NSString *)vad languages:(NSString *)languages
          path:(NSString *)path decode:(BOOL)decode
       resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)begin:(double)id model:(NSString *)model vad:(NSString *)vad language:(NSString *)language terms:(NSString *)terms paragraphs:(NSString *)paragraphs
     detector:(NSString *)detector lowPower:(BOOL)lowPower
      resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)push:(double)id pcm:(NSString *)pcm
     resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)finish:(double)id resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)listen:(double)id model:(NSString *)model vad:(NSString *)vad language:(NSString *)language terms:(NSString *)terms paragraphs:(NSString *)paragraphs
      detector:(NSString *)detector lowPower:(BOOL)lowPower autoStop:(BOOL)autoStop
       resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)stopListening:(double)id resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)cancel:(double)id resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)download:(double)id url:(NSString *)url file:(NSString *)file sha256:(NSString *)sha256 size:(double)size
         resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)downloaded:(NSString *)file resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
- (void)deleteDownloaded:(NSString *)file resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;
@end
@interface NativeTinyASRSpecBase : NSObject
- (void)emitOnEvent:(NSDictionary *)value;  // main.mm collects the events
@end
