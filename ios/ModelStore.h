#import <Foundation/Foundation.h>

// The downloaded models: one folder and one list of running downloads for the process, so that modules before and
// after a reload never download a file twice. Nothing here touches the engine or its worker.
// A file under its own name is always complete; unfinished ones end in ".part". The same rules are in
// android/src/main/java/dev/tinyasr/ModelStore.java.
@interface TinyASRModelStore : NSObject
+ (TinyASRModelStore *)shared;
// `done` runs once; `error` is nil if it worked.
- (void)download:(NSString *)url file:(NSString *)file sha256:(NSString *)sha256 size:(double)size
           owner:(id)owner job:(int)job
        progress:(void (^)(double share))progress done:(void (^)(NSString *path, NSString *error))done;
// Its path, @"" if it is not there.
- (void)find:(NSString *)file done:(void (^)(NSString *path, NSString *error))done;
// Returns where it was. Waits; throws std::runtime_error.
- (NSString *)remove:(NSString *)file;
// `done` gets NO if nobody waits for this job. Otherwise no part of the file is left.
- (void)cancel:(int)job of:(id)owner done:(void (^)(BOOL found))done;
- (void)cancelAllOf:(id)owner;
@end
