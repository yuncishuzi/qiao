//go:build darwin && !production

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework WebKit
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <stdlib.h>
#include <string.h>

static WKWebView *qiaoShotFindWebView(NSView *view) {
	if ([view isKindOfClass:[WKWebView class]]) return (WKWebView *)view;
	for (NSView *child in view.subviews) {
		WKWebView *found = qiaoShotFindWebView(child);
		if (found != nil) return found;
	}
	return nil;
}

// Writes a JPEG of the window's page (Wails' own web view, as in
// devinspector_darwin.go) to path. Runs the snapshot on the main thread and
// waits for it here (never called from the main thread). Returns NULL, or an
// error the caller frees.
char *qiaoDevSnapshot(void *window, const char *path) {
	__block char *failure = NULL;
	dispatch_semaphore_t done = dispatch_semaphore_create(0);
	@autoreleasepool {
		NSString *file = [NSString stringWithUTF8String:path];
		dispatch_async(dispatch_get_main_queue(), ^{
			NSWindow *win = (NSWindow *)window;
			WKWebView *view = nil;
			SEL webViewSel = NSSelectorFromString(@"webView");
			if ([win respondsToSelector:webViewSel]) {
				id candidate = [win performSelector:webViewSel];
				if ([candidate isKindOfClass:[WKWebView class]]) view = candidate;
			}
			if (view == nil) view = qiaoShotFindWebView(win.contentView);
			if (view == nil) {
				failure = strdup("no web view in the main window");
				dispatch_semaphore_signal(done);
				return;
			}
			WKSnapshotConfiguration *config = [[WKSnapshotConfiguration alloc] init];
			[view takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
				if (image == nil) {
					failure = strdup(error != nil ? error.localizedDescription.UTF8String : "snapshot failed");
					dispatch_semaphore_signal(done);
					return;
				}
				CGImageRef cg = [image CGImageForProposedRect:NULL context:nil hints:nil];
				NSBitmapImageRep *rep = cg != NULL ? [[NSBitmapImageRep alloc] initWithCGImage:cg] : nil;
				NSData *data = [rep representationUsingType:NSBitmapImageFileTypeJPEG properties:@{NSImageCompressionFactor: @0.8}];
				if (data == nil || ![data writeToFile:file atomically:YES]) failure = strdup("could not write the JPEG");
				[rep release];
				dispatch_semaphore_signal(done);
			}];
			[config release];
		});
	}
	if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC)) != 0) {
		// The block may still signal later: the semaphore is left to it.
		return strdup("snapshot timed out");
	}
	dispatch_release(done);
	return failure;
}
*/
import "C"

import (
	"errors"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// macOS takes its pictures in the shell (WKWebView has no CDP).
const devCDPWanted = false

// devShotWindow writes a JPEG of win's page to file.
func devShotWindow(win *application.WebviewWindow, file string) error {
	p := win.NativeWindow()
	if p == nil {
		return errors.New("the main window has no native window yet")
	}
	path := C.CString(file)
	defer C.free(unsafe.Pointer(path))
	if failure := C.qiaoDevSnapshot(p, path); failure != nil {
		defer C.free(unsafe.Pointer(failure))
		return errors.New(C.GoString(failure))
	}
	return nil
}
