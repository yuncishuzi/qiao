//go:build darwin

package app

/*
#cgo LDFLAGS: -framework CoreGraphics -framework CoreFoundation
#include <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>

// The window's frame in global points from the primary screen's top-left:
// dsh-cua's window ids are CGWindowIDs.
static bool qpWindowBounds(unsigned int wid, double *x, double *y, double *w, double *h) {
	CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, (CGWindowID)wid);
	if (list == NULL) return false;
	bool ok = false;
	if (CFArrayGetCount(list) > 0) {
		CFDictionaryRef info = (CFDictionaryRef)CFArrayGetValueAtIndex(list, 0);
		CFDictionaryRef bounds = (CFDictionaryRef)CFDictionaryGetValue(info, kCGWindowBounds);
		CGRect r;
		if (bounds != NULL && CGRectMakeWithDictionaryRepresentation(bounds, &r)) {
			*x = r.origin.x; *y = r.origin.y; *w = r.size.width; *h = r.size.height;
			ok = true;
		}
	}
	CFRelease(list);
	return ok;
}

// The display that has the point, in the same global space.
static bool qpScreenAt(double px, double py, double *x, double *y, double *w, double *h) {
	CGDirectDisplayID ids[16];
	uint32_t n = 0;
	if (CGGetDisplaysWithPoint(CGPointMake(px, py), 16, ids, &n) != kCGErrorSuccess || n == 0) return false;
	CGRect r = CGDisplayBounds(ids[0]);
	*x = r.origin.x; *y = r.origin.y; *w = r.size.width; *h = r.size.height;
	return true;
}
*/
import "C"

import "strconv"

const pointerSupported = true

func pointerWindowRect(id string) (pointerRect, bool) {
	n, err := strconv.ParseUint(id, 10, 32)
	if err != nil || n == 0 {
		return pointerRect{}, false
	}
	var x, y, w, h C.double
	if !C.qpWindowBounds(C.uint(n), &x, &y, &w, &h) || w <= 0 || h <= 0 {
		return pointerRect{}, false
	}
	return pointerRect{X: float64(x), Y: float64(y), W: float64(w), H: float64(h)}, true
}

func pointerScreenAt(gx, gy float64) (pointerRect, bool) {
	var x, y, w, h C.double
	if !C.qpScreenAt(C.double(gx), C.double(gy), &x, &y, &w, &h) || w <= 0 || h <= 0 {
		return pointerRect{}, false
	}
	return pointerRect{X: float64(x), Y: float64(y), W: float64(w), H: float64(h)}, true
}
