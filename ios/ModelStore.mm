#import "ModelStore.h"
#import <CommonCrypto/CommonDigest.h>
#include <cerrno>
#include <fcntl.h>
#include <stdexcept>
#include <unistd.h>
#include <utility>
#include <zlib.h>

static const int64_t kUnpackedLimit = 128LL * 1024 * 1024;

@interface TinyASRWaiter : NSObject
@property(nonatomic) id owner;
@property(nonatomic) int job;
@property(nonatomic, copy) void (^progress)(double);
@property(nonatomic, copy) void (^done)(NSString *, NSString *);
@end
@implementation TinyASRWaiter
@end

@interface TinyASRDownload : NSObject
@end
@implementation TinyASRDownload {
@public
  NSString *file, *sha256, *archive, *part;
  NSMutableArray<TinyASRWaiter *> *waiters;
  NSURLSessionDataTask *task;
  NSString *failure;  // why the task was stopped
  CC_SHA256_CTX hash;
  int64_t size, got;
  double told;
  int fd;
}
@end

@interface TinyASRModelStore () <NSURLSessionDataDelegate>
@end
@implementation TinyASRModelStore {
  dispatch_queue_t _queue;  // everything below, and the calls of the session
  NSString *_folder;
  NSURLSession *_session;
  NSMutableDictionary<NSString *, TinyASRDownload *> *_running;  // by file
  BOOL _ready;
}
+ (TinyASRModelStore *)shared {
  static TinyASRModelStore *store;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ store = [TinyASRModelStore new]; });
  return store;
}
- (instancetype)init {
  if ((self = [super init])) {
    _queue = dispatch_queue_create("dev.tinyasr.models",
      dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));
    _folder = [NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject
      stringByAppendingPathComponent:@"tinyasr"];
    _running = [NSMutableDictionary new];
    // Keeps no cache and no cookies.
    NSURLSessionConfiguration *configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    configuration.URLCache = nil;
    configuration.timeoutIntervalForRequest = 60;  // without any data
    configuration.HTTPAdditionalHeaders = @{@"Accept-Encoding": @"identity", @"User-Agent": @"rn-tinyasr"};
    NSOperationQueue *calls = [NSOperationQueue new];
    calls.underlyingQueue = _queue;
    _session = [NSURLSession sessionWithConfiguration:configuration delegate:self delegateQueue:calls];
  }
  return self;
}

static BOOL matches(NSString *text, NSString *pattern) {
  const NSRange all = NSMakeRange(0, text.length);
  return NSEqualRanges([text rangeOfString:pattern options:NSRegularExpressionSearch], all) && all.length;
}
// `file` comes from JavaScript: it must not leave the folder.
static BOOL isName(NSString *file) { return matches(file, @"[A-Za-z0-9_][A-Za-z0-9_.-]*") && ![file hasSuffix:@".part"]; }
// nil if it is not there.
- (NSString *)existing:(NSString *)file {
  NSString *path = [_folder stringByAppendingPathComponent:file];
  BOOL folder = NO;
  return [NSFileManager.defaultManager fileExistsAtPath:path isDirectory:&folder] && !folder ? path : nil;
}

- (void)find:(NSString *)file done:(void (^)(NSString *, NSString *))done {
  dispatch_async(_queue, ^{
    if (isName(file)) done([self existing:file] ?: @"", nil); else done(nil, @"E_ARGUMENT");
  });
}
- (NSString *)remove:(NSString *)file {
  if (!isName(file)) throw std::runtime_error("E_ARGUMENT");
  NSString *path = [_folder stringByAppendingPathComponent:file];
  __block const char *failure = nullptr;
  dispatch_sync(_queue, ^{
    if (self->_running[file]) failure = "E_BUSY The model is being downloaded";
    else if (unlink(path.fileSystemRepresentation) && errno != ENOENT) failure = "E_STORAGE";
  });
  if (failure) throw std::runtime_error(failure);
  return path;
}

- (void)download:(NSString *)url file:(NSString *)file sha256:(NSString *)sha256 size:(double)size
           owner:(id)owner job:(int)job
        progress:(void (^)(double))progress done:(void (^)(NSString *, NSString *))done {
  TinyASRWaiter *waiter = [TinyASRWaiter new];
  waiter.owner = owner;
  waiter.job = job;
  waiter.progress = progress;
  waiter.done = done;
  dispatch_async(_queue, ^{
    NSURL *from = matches(url, @"https?://.+") ? [NSURL URLWithString:url] : nil;
    if (!from || !isName(file) || !matches(sha256, @"[0-9a-f]{64}") || !(size >= 1 && size < 9e15)) {
      done(nil, @"E_ARGUMENT");
      return;
    }
    if (NSString *path = [self existing:file]) { done(path, nil); return; }
    TinyASRDownload *download = self->_running[file];
    if (download) { [download->waiters addObject:waiter]; return; }
    download = [TinyASRDownload new];
    download->file = file;
    download->sha256 = sha256;
    download->size = size;
    download->waiters = [NSMutableArray arrayWithObject:waiter];
    download->fd = -1;
    NSString *name = [NSString stringWithFormat:@"%@.%@", file, NSUUID.UUID.UUIDString];
    download->archive = [self->_folder stringByAppendingPathComponent:[name stringByAppendingString:@".gz.part"]];
    download->part = [self->_folder stringByAppendingPathComponent:[name stringByAppendingString:@".part"]];
    self->_running[file] = download;
    if (NSString *error = [self open:download]) { [self end:download error:error]; return; }
    download->task = [self->_session dataTaskWithURL:from];
    [download->task resume];
  });
}
// Everything from here on runs on the queue. The methods that can fail return the reason.
- (NSString *)open:(TinyASRDownload *)download {
  if (!_ready) {
    NSFileManager *files = NSFileManager.defaultManager;
    if (![files createDirectoryAtPath:_folder withIntermediateDirectories:YES attributes:nil error:nil]) return @"E_STORAGE";
    [[NSURL fileURLWithPath:_folder isDirectory:YES] setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
    // What a killed app left.
    for (NSString *name in [files contentsOfDirectoryAtPath:_folder error:nil])
      if ([name hasSuffix:@".part"]) unlink([_folder stringByAppendingPathComponent:name].fileSystemRepresentation);
    _ready = YES;
  }
  download->fd = open(download->archive.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (download->fd < 0) return @"E_STORAGE";
  // For the archive and the unpacked file, which is a little larger. Reserving tells of too little space without
  // the calls that need an entry in the app's privacy manifest.
  fstore_t space{F_ALLOCATEALL, F_PEOFPOSMODE, 0, download->size * 3, 0};
  if (fcntl(download->fd, F_PREALLOCATE, &space) && (errno == ENOSPC || errno == EFBIG || errno == EINVAL))
    return @"E_STORAGE not enough free space";
  CC_SHA256_Init(&download->hash);
  return nil;
}
// Leaves no part of a file and tells everybody who still waits.
- (void)end:(TinyASRDownload *)download error:(NSString *)error {
  if (download->fd >= 0) close(download->fd);
  download->fd = -1;
  unlink(download->archive.fileSystemRepresentation);
  unlink(download->part.fileSystemRepresentation);
  if (_running[download->file] == download) [_running removeObjectForKey:download->file];
  NSString *path = error ? nil : [_folder stringByAppendingPathComponent:download->file];
  NSArray<TinyASRWaiter *> *waiters = [download->waiters copy];
  [download->waiters removeAllObjects];
  for (TinyASRWaiter *waiter in waiters) waiter.done(path, error);
}
- (TinyASRDownload *)downloadOf:(NSURLSessionTask *)task {
  for (TinyASRDownload *download in _running.allValues) if (download->task == task) return download;
  return nil;  // it was cancelled
}

- (BOOL)cancel:(int)job of:(id)owner {
  for (TinyASRDownload *download in _running.allValues)
    for (TinyASRWaiter *waiter in [download->waiters copy]) {
      if (waiter.owner != owner || waiter.job != job) continue;
      [download->waiters removeObject:waiter];
      if (!download->waiters.count) {  // otherwise others still want it
        NSURLSessionTask *task = download->task;
        [self end:download error:@"E_CANCELLED"];
        [task cancel];
      }
      waiter.done(nil, @"E_CANCELLED");
      return YES;
    }
  return NO;
}
- (void)cancel:(int)job of:(id)owner done:(void (^)(BOOL))done {
  dispatch_async(_queue, ^{ done([self cancel:job of:owner]); });
}
- (void)cancelAllOf:(id)owner {
  dispatch_async(_queue, ^{
    NSMutableArray<NSNumber *> *jobs = [NSMutableArray new];
    for (TinyASRDownload *download in self->_running.allValues)
      for (TinyASRWaiter *waiter in download->waiters) if (waiter.owner == owner) [jobs addObject:@(waiter.job)];
    for (NSNumber *job in jobs) [self cancel:job.intValue of:owner];
  });
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task
    didReceiveResponse:(NSURLResponse *)response
     completionHandler:(void (^)(NSURLSessionResponseDisposition))next {
  TinyASRDownload *download = [self downloadOf:task];
  const auto status = [response isKindOfClass:NSHTTPURLResponse.class] ? [(NSHTTPURLResponse *)response statusCode] : 0;
  if (!download) { next(NSURLSessionResponseCancel); return; }
  if (status != 200) download->failure = [NSString stringWithFormat:@"E_NETWORK HTTP %ld", long(status)];
  // The session unpacks it by itself and leaves nothing to check.
  else if (![[(NSHTTPURLResponse *)response valueForHTTPHeaderField:@"Content-Encoding"] ?: @"identity" isEqual:@"identity"])
    download->failure = @"E_NETWORK the server sent Content-Encoding";
  next(download->failure ? NSURLSessionResponseCancel : NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  TinyASRDownload *download = [self downloadOf:task];
  if (!download || download->failure) return;
  download->got += data.length;
  if (download->got > download->size) {
    download->failure = @"E_CHECKSUM";
    [task cancel];
    return;
  }
  [data enumerateByteRangesUsingBlock:^(const void *bytes, NSRange range, BOOL *stop) {
    CC_SHA256_Update(&download->hash, bytes, CC_LONG(range.length));
    if (write(download->fd, bytes, range.length) == ssize_t(range.length)) return;
    download->failure = @"E_STORAGE";
    *stop = YES;
  }];
  if (download->failure) { [task cancel]; return; }
  const double share = double(download->got) / download->size;
  if (share - download->told < 0.01 && (share < 1 || download->told >= 1)) return;
  download->told = share;
  for (TinyASRWaiter *waiter in [download->waiters copy]) waiter.progress(share);
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  TinyASRDownload *download = [self downloadOf:task];
  if (!download) return;
  [self end:download error:download->failure ?: error ? @"E_NETWORK" : [self finish:download]];
}
- (NSString *)finish:(TinyASRDownload *)download {
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256_Final(digest, &download->hash);
  NSMutableString *hash = [NSMutableString new];
  for (unsigned char byte : digest) [hash appendFormat:@"%02x", byte];
  if (download->got != download->size || ![hash isEqual:download->sha256]) return @"E_CHECKSUM";
  // Gives the rest of what open: reserved to the unpacked file. A cut to the present size would change nothing.
  if (ftruncate(download->fd, download->size + 1) || ftruncate(download->fd, download->size)) return @"E_STORAGE";
  if (close(std::exchange(download->fd, -1))) return @"E_STORAGE";
  if (NSString *failure = [self unpack:download]) return failure;
  NSString *path = [_folder stringByAppendingPathComponent:download->file];
  if (rename(download->part.fileSystemRepresentation, path.fileSystemRepresentation)) return @"E_STORAGE";
  [self removeOtherVersionsOf:download->file];
  return nil;
}
- (NSString *)unpack:(TinyASRDownload *)download {
  const int fd = open(download->part.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  gzFile archive = gzopen(download->archive.fileSystemRepresentation, "rb");
  NSString *failure = fd < 0 || !archive ? @"E_STORAGE" : nil;
  NSMutableData *block = [NSMutableData dataWithLength:64 * 1024];
  for (int64_t got = 0; !failure;) {
    const int n = gzread(archive, block.mutableBytes, unsigned(block.length));
    got += n;
    if (n < 0 || gzdirect(archive)) failure = @"E_CHECKSUM";  // not a complete gzip file
    else if (!n) break;
    else if (got > kUnpackedLimit) failure = @"E_CHECKSUM larger than 128 MiB";
    else if (write(fd, block.bytes, n) != n) failure = @"E_STORAGE";
  }
  // Without fsync a phone that loses power could keep the name without the data.
  if (!failure && fsync(fd)) failure = @"E_STORAGE";
  if (archive && gzclose(archive) != Z_OK && !failure) failure = @"E_CHECKSUM";
  if (fd >= 0) close(fd);
  return failure;
}
// "uk-0123456789ab.tzf" of an older release of this library; nothing would ever delete it.
- (void)removeOtherVersionsOf:(NSString *)file {
  NSString *version = @"-[0-9a-f]{12}(?=\\.[a-z]+$)";
  const auto plain = [&](NSString *name) {
    return [name stringByReplacingOccurrencesOfString:version withString:@"" options:NSRegularExpressionSearch
                                                range:NSMakeRange(0, name.length)];
  };
  if ([plain(file) isEqual:file]) return;
  for (NSString *name in [NSFileManager.defaultManager contentsOfDirectoryAtPath:_folder error:nil])
    if (![name isEqual:file] && ![plain(name) isEqual:name] && [plain(name) isEqual:plain(file)])
      unlink([_folder stringByAppendingPathComponent:name].fileSystemRepresentation);
}
@end
