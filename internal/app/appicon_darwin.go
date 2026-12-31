//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit
#include <stdlib.h>
#import <AppKit/AppKit.h>

// qiaoSetDockIcon puts the PNG on the Dock tile (a copy of the bytes is
// taken); length 0 goes back to the bundle's icon. The bundle itself is never
// touched (its signature covers icons.icns), so the Dock shows the bundle's
// icon again once Qiao quits.
void qiaoSetDockIcon(const void *bytes, int length) {
	NSData *data = length > 0 ? [[NSData alloc] initWithBytes:bytes length:(NSUInteger)length] : nil;
	dispatch_async(dispatch_get_main_queue(), ^{
		@autoreleasepool {
			NSImage *image = data != nil ? [[NSImage alloc] initWithData:data] : nil;
			if (data == nil || image != nil) {
				[[NSApplication sharedApplication] setApplicationIconImage:image];
			}
			[image release];
			[data release];
		}
	});
}
*/
import "C"

import (
	"fmt"
	"os"
	"path/filepath"
	"unsafe"
)

// macOS: the Dock icon while Qiao runs (NSApp setApplicationIconImage).
const (
	appIconSupported = true
	appIconFileExt   = ".png"
)

func setPlatformAppIcon(spec appIconSpec, file string) error {
	if spec.Default {
		C.qiaoSetDockIcon(nil, 0)
		pruneAppIconFiles("")
		return nil
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	if len(data) == 0 {
		return fmt.Errorf("%s is empty", file)
	}
	C.qiaoSetDockIcon(unsafe.Pointer(&data[0]), C.int(len(data)))
	pruneAppIconFiles(filepath.Base(file))
	return nil
}

// startAppIcon puts the stored icon on at launch; the block runs on the main
// queue once AppKit's run loop is up, before the first window shows.
func startAppIcon() {
	go refreshAppIcon("launch")
}
