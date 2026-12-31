//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c -fblocks
#cgo LDFLAGS: -framework Cocoa -framework CoreGraphics -framework Vision -framework ScreenCaptureKit
#import <Cocoa/Cocoa.h>
#import <Vision/Vision.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

// Wider than this Vision reads small text worse (it shrinks the picture itself): wider ones are read in parts this wide,
// QS_OVERLAP of it in both neighbours (a name on the edge is whole in one of them).
#define QS_MAX_WIDTH 3000
#define QS_OVERLAP 500

// The screen's picture; the caller releases it. NULL: could not be had.
static CGImageRef qsCapture(CGDirectDisplayID display) {
	CGRect r = CGDisplayBounds(display);
	// Quick and synchronous; the SDK marks it gone from macOS 15 on, the library may still have it.
	typedef CGImageRef (*create)(CGRect, uint32_t, uint32_t, uint32_t);
	create make = (create)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
	CGImageRef img = make ? make(r, kCGWindowListOptionOnScreenOnly, kCGNullWindowID, kCGWindowImageBestResolution) : NULL;
	if (img != NULL && CGImageGetWidth(img) > 1) return img;
	if (img != NULL) { CGImageRelease(img); img = NULL; }
	if (@available(macOS 14.0, *)) {
		__block CGImageRef got = NULL;
		dispatch_semaphore_t done = dispatch_semaphore_create(0);
		[SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *content, NSError *error) {
			SCDisplay *mine = nil;
			for (SCDisplay *d in content.displays) if (d.displayID == display) mine = d;
			if (mine == nil) { dispatch_semaphore_signal(done); return; }
			SCContentFilter *filter = [[[SCContentFilter alloc] initWithDisplay:mine excludingWindows:@[]] autorelease];
			SCStreamConfiguration *conf = [[[SCStreamConfiguration alloc] init] autorelease];
			CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
			size_t w = mode ? CGDisplayModeGetPixelWidth(mode) : (size_t)r.size.width;
			if (mode) CGDisplayModeRelease(mode);
			conf.width = w;
			conf.height = (size_t)(w * r.size.height / r.size.width);
			conf.showsCursor = NO;
			[SCScreenshotManager captureImageWithFilter:filter configuration:conf completionHandler:^(CGImageRef image, NSError *e) {
				if (image != NULL) got = CGImageRetain(image);
				dispatch_semaphore_signal(done);
			}];
		}];
		// Too late: the blocks may still run; got is not looked at any more.
		if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 1500 * NSEC_PER_MSEC)) == 0) return got;
	}
	return NULL;
}

static void qsReadPart(CGImageRef img, NSMutableArray *into) {
	@autoreleasepool {
		VNRecognizeTextRequest *req = [[[VNRecognizeTextRequest alloc] init] autorelease];
		req.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
		req.usesLanguageCorrection = NO; // names are no dictionary words
		req.recognitionLanguages = @[ @"zh-Hans", @"en-US" ];
		VNImageRequestHandler *h = [[[VNImageRequestHandler alloc] initWithCGImage:img options:@{}] autorelease];
		if (![h performRequests:@[ req ] error:nil]) return;
		for (VNRecognizedTextObservation *o in req.results) {
			VNRecognizedText *top = [o topCandidates:1].firstObject;
			if (top == nil || top.string.length == 0) continue;
			NSString *t = [top.string stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
			// Not sure of it, or one character: marked (\x01), good only for telling 「密 码」 is there (screen-words.js).
			[into addObject:top.confidence < 0.4 || t.length < 2 ? [@"\x01" stringByAppendingString:t] : t];
		}
	}
}

// img (released here) drawn into memory of our own: its parts are read at the same time, and a picture still backed by
// the window server or a file is not safe for that (SIGBUS, 12-22).
static CGImageRef qsOwn(CGImageRef img) {
	size_t w = CGImageGetWidth(img), h = CGImageGetHeight(img);
	CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
	CGContextRef c = CGBitmapContextCreate(NULL, w, h, 8, 0, cs, (uint32_t)kCGImageAlphaPremultipliedFirst | (uint32_t)kCGBitmapByteOrder32Little);
	CGColorSpaceRelease(cs);
	CGImageRef own = NULL;
	if (c != NULL) {
		CGContextDrawImage(c, CGRectMake(0, 0, w, h), img);
		own = CGBitmapContextCreateImage(c);
		CGContextRelease(c);
	}
	CGImageRelease(img);
	return own;
}

// The lines read off img (released here), one a line; free() it. NULL: none.
static char *qsRead(CGImageRef img) {
	@autoreleasepool {
		img = qsOwn(img);
		if (img == NULL) return NULL;
		size_t w = CGImageGetWidth(img), h = CGImageGetHeight(img);
		size_t n = w <= QS_MAX_WIDTH ? 1 : (w - QS_OVERLAP + QS_MAX_WIDTH - QS_OVERLAP - 1) / (QS_MAX_WIDTH - QS_OVERLAP);
		// A part's lines stay together, in its order (a line after 「密码」 is told by the one before it).
		NSMutableArray *parts = [NSMutableArray array], *lines = [NSMutableArray array];
		for (size_t i = 0; i < n; i++) [parts addObject:[NSMutableArray array]];
		if (n == 1) {
			qsReadPart(img, parts[0]);
		} else {
			size_t part = (w + (n - 1) * QS_OVERLAP) / n;
			dispatch_apply(n, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^(size_t i) {
				CGImageRef c = CGImageCreateWithImageInRect(img, CGRectMake(i * (part - QS_OVERLAP), 0, part, h));
				if (c != NULL) { qsReadPart(c, parts[i]); CGImageRelease(c); }
			});
		}
		for (NSArray *p in parts) [lines addObjectsFromArray:p];
		CGImageRelease(img);
		return lines.count ? strdup([lines componentsJoinedByString:@"\n"].UTF8String) : NULL;
	}
}

// Vision gets its models ready at the first reading in a run (19 s for a new build, half a second later on): made of a
// small picture drawn here, before anyone speaks.
static void qsWarm(void) {
	@autoreleasepool {
		CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
		CGContextRef c = CGBitmapContextCreate(NULL, 600, 120, 8, 0, cs, (uint32_t)kCGImageAlphaPremultipliedFirst | (uint32_t)kCGBitmapByteOrder32Little);
		CGColorSpaceRelease(cs);
		if (c == NULL) return;
		CGContextSetRGBFillColor(c, 1, 1, 1, 1);
		CGContextFillRect(c, CGRectMake(0, 0, 600, 120));
		[NSGraphicsContext saveGraphicsState];
		[NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithCGContext:c flipped:NO]];
		[@"文字 text" drawAtPoint:NSMakePoint(20, 40) withAttributes:@{ NSFontAttributeName: [NSFont systemFontOfSize:36], NSForegroundColorAttributeName: [NSColor blackColor] }];
		[NSGraphicsContext restoreGraphicsState];
		CGImageRef img = CGBitmapContextCreateImage(c);
		CGContextRelease(c);
		if (img != NULL) free(qsRead(img));
	}
}

static bool qsAllowed(void) { return CGPreflightScreenCaptureAccess(); }

// The words on the screen that has the point (global, from the top-left). NULL without the permission: nothing asks.
static char *qsScreen(double x, double y) {
	@autoreleasepool {
		if (!CGPreflightScreenCaptureAccess()) return NULL;
		CGDirectDisplayID d = CGMainDisplayID();
		uint32_t n = 0;
		CGDirectDisplayID at = 0;
		if (CGGetDisplaysWithPoint(CGPointMake(x, y), 1, &at, &n) == kCGErrorSuccess && n > 0) d = at;
		CGImageRef img = qsCapture(d);
		return img == NULL ? NULL : qsRead(img);
	}
}

static char *qsFile(const char *path) {
	@autoreleasepool {
		CGDataProviderRef p = CGDataProviderCreateWithFilename(path);
		if (p == NULL) return NULL;
		CGImageRef img = CGImageCreateWithPNGDataProvider(p, NULL, false, kCGRenderingIntentDefault);
		CGDataProviderRelease(p);
		return img == NULL ? NULL : qsRead(img);
	}
}
*/
import "C"

import (
	"strings"
	"unsafe"
)

// quickScreenText is the text on the screen the pointer is on, a line each
// (nil: no permission, or nothing read). A few hundred ms; not on the main
// thread.
func quickScreenText() []string {
	x, y, ok := quickCursor()
	if !ok {
		return nil
	}
	return quickLines(C.qsScreen(C.double(x), C.double(y)))
}

// quickScreenWarm gets the reader ready (seconds, for a new build).
func quickScreenWarm() {
	if C.qsAllowed() {
		quickScreenWarmNow()
	}
}

func quickScreenWarmNow() { C.qsWarm() }

// quickReadPNG reads a picture's text the same way (checked by hand).
func quickReadPNG(path string) []string {
	p := C.CString(path)
	defer C.free(unsafe.Pointer(p))
	return quickLines(C.qsFile(p))
}

func quickLines(s *C.char) []string {
	if s == nil {
		return nil
	}
	defer C.free(unsafe.Pointer(s))
	return strings.Split(strings.TrimSpace(C.GoString(s)), "\n")
}
