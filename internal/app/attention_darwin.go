//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit
#include <stdlib.h>
#import <AppKit/AppKit.h>

// The request that keeps the Dock icon bouncing; 0 when none.
static NSInteger qiaoAttentionRequest = 0;

// qiaoDockBadge puts label on the Dock icon (NULL takes the badge off). It
// owns label and frees it on the main queue.
static void qiaoDockBadge(char *label) {
	dispatch_async(dispatch_get_main_queue(), ^{
		@autoreleasepool {
			NSString *text = label != NULL ? [NSString stringWithUTF8String:label] : nil;
			[[NSApp dockTile] setBadgeLabel:text];
			free(label);
		}
	});
}

// qiaoDockAttention(1) keeps the Dock icon bouncing until Qiao comes to the
// front (NSCriticalRequest); nothing while Qiao is already in front.
// qiaoDockAttention(0) stops it.
static void qiaoDockAttention(int on) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (qiaoAttentionRequest != 0) {
			[NSApp cancelUserAttentionRequest:qiaoAttentionRequest];
			qiaoAttentionRequest = 0;
		}
		if (on && ![NSApp isActive]) {
			qiaoAttentionRequest = [NSApp requestUserAttention:NSCriticalRequest];
		}
	});
}
*/
import "C"

import "github.com/wailsapp/wails/v3/pkg/application"

func setDockBadge(label string) {
	if label == "" {
		C.qiaoDockBadge(nil)
		return
	}
	C.qiaoDockBadge(C.CString(label))
}

func startAttention(*application.WebviewWindow) { C.qiaoDockAttention(1) }

func stopAttention(*application.WebviewWindow) { C.qiaoDockAttention(0) }
