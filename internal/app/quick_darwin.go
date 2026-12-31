//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework CoreGraphics -framework CoreFoundation -framework Cocoa -framework AVFoundation -framework Carbon -framework CoreAudio
#import <Cocoa/Cocoa.h>
#import <AVFoundation/AVFoundation.h>
#include <Carbon/Carbon.h>
#include <stdatomic.h>

// The shortcut's own key-up: the released event of the hot key the
// shortcut is ('WLgs', the only one Qiao registers). Counted here, read by
// the hold watch: an app coming to the front made the key's state read up
// while it was still held (12-18); this comes when it really goes up.
// Its presses are counted too: they come the same way, so one seen here
// means the releases will come (the press is passed on to the shortcut's
// own handler: not handled here).
static atomic_llong qqReleaseCount = 0;
static atomic_llong qqPressCount = 0;
static OSStatus qqHotKeyEvent(EventHandlerCallRef next, EventRef ev, void *data) {
	EventHotKeyID hk;
	if (GetEventParameter(ev, kEventParamDirectObject, typeEventHotKeyID, NULL, sizeof(hk), NULL, &hk) == noErr && hk.signature == 'WLgs') {
		if (GetEventKind(ev) == kEventHotKeyReleased) atomic_fetch_add(&qqReleaseCount, 1);
		else atomic_fetch_add(&qqPressCount, 1);
	}
	return eventNotHandledErr;
}
// Main thread; once.
static bool qqWatchRelease(void) {
	static EventHandlerRef ref = NULL;
	if (ref != NULL) return true;
	EventTypeSpec spec[2] = { { kEventClassKeyboard, kEventHotKeyPressed }, { kEventClassKeyboard, kEventHotKeyReleased } };
	return InstallApplicationEventHandler(&qqHotKeyEvent, 2, spec, NULL, &ref) == noErr;
}
static long long qqReleases(void) { return atomic_load(&qqReleaseCount); }
static long long qqPresses(void) { return atomic_load(&qqPressCount); }

// Microphone access never asked yet: ask now (macOS shows its prompt) and
// report true. Asked before (allowed, denied, restricted): false.
static bool qqMicAsk(void) {
	if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] != AVAuthorizationStatusNotDetermined) return false;
	[AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {}];
	return true;
}
#include <CoreAudio/CoreAudio.h>

// The microphone may open at a press that may come to nothing (soloDown):
// it is allowed already (no prompt), and it is not a Bluetooth one (opening
// that turns the headphones to call quality, music and all).
static bool qqMicEarly(void) {
	if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] != AVAuthorizationStatusAuthorized) return false;
	AudioObjectPropertyAddress at = { kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyScopeGlobal, 0 };
	AudioDeviceID dev = kAudioObjectUnknown;
	UInt32 size = sizeof dev;
	if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &at, 0, NULL, &size, &dev) != noErr || dev == kAudioObjectUnknown) return false;
	UInt32 how = 0;
	size = sizeof how;
	at.mSelector = kAudioDevicePropertyTransportType;
	if (AudioObjectGetPropertyData(dev, &at, 0, NULL, &size, &how) != noErr) return false;
	return how != kAudioDeviceTransportTypeBluetooth && how != kAudioDeviceTransportTypeBluetoothLE;
}
#include <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>

// The visible frame (no menu bar, no Dock) of the screen that has the point,
// both in global points from the primary screen's top-left. Main thread.
static bool qqWorkArea(double px, double py, double *x, double *y, double *w, double *h) {
	@autoreleasepool {
		NSArray<NSScreen *> *screens = [NSScreen screens];
		if (screens.count == 0) return false;
		CGFloat primaryH = screens[0].frame.size.height;
		NSPoint p = NSMakePoint(px, primaryH - py);
		for (NSScreen *s in screens) {
			NSRect f = s.frame;
			if (p.x >= f.origin.x && p.x <= f.origin.x + f.size.width && p.y >= f.origin.y && p.y <= f.origin.y + f.size.height) {
				NSRect v = s.visibleFrame;
				*x = v.origin.x;
				*y = primaryH - (v.origin.y + v.size.height);
				*w = v.size.width;
				*h = v.size.height;
				return true;
			}
		}
	}
	return false;
}

// Whether a key (virtual key code) is down right now, or with code < 0
// whether all of mask's modifier flags are: by the login session's state and
// by the keyboard's own (HID) state, each into its out parameter. Either one
// down is down: when another app comes to the front while the key is held,
// the session's state reads it as up (12-18: an app opened while the user was
// still talking ended the recording at once).
static bool qqHeld(int code, unsigned long long mask, bool *session, bool *hid) {
	if (code >= 0) {
		*session = CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState, (CGKeyCode)code);
		*hid = CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, (CGKeyCode)code);
	} else {
		*session = mask != 0 && (CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState) & mask) == mask;
		*hid = mask != 0 && (CGEventSourceFlagsState(kCGEventSourceStateHIDSystemState) & mask) == mask;
	}
	return *session || *hid;
}

// The mouse in global points from the primary screen's top-left.
// Keep the box's window when AppKit closes it (a panel closes itself on
// Escape): not released, so the shell's handle stays good. Main thread.
static void qqKeepWindow(void *w) {
	[(NSWindow *)w setReleasedWhenClosed:NO];
}

// Place and size in one frame change, in the shell's top-left coordinates
// (the first screen's top is y = 0, as Wails' SetPosition has it): the
// result card grows by 160×200 at once, and a size then a position on two
// main-thread calls can show a frame in between with the box moved.
static void qqSetFrame(void *w, int x, int y, int width, int height) {
	NSWindow *win = (NSWindow *)w;
	NSScreen *first = [[NSScreen screens] firstObject];
	if (first == nil) first = [NSScreen mainScreen];
	CGFloat top = first ? [first frame].size.height : 0;
	[win setFrame:NSMakeRect(x, top - height - y, width, height) display:YES animate:NO];
}

// The window fades in (quickShow): clear before it is ordered front, so the
// last look it was hidden with does not flash before the page draws itself.
static void qqClear(void *w) { [(NSWindow *)w setAlphaValue:0]; [(NSWindow *)w setIgnoresMouseEvents:NO]; }

// On screen but seen by nobody (clear, clicks go through, no keyboard): WebKit opens no microphone for a page whose
// window is off screen (12-22: getUserMedia waits until it shows). quickPeek.
static void qqPeek(void *w) {
	NSWindow *win = (NSWindow *)w;
	if (win.isVisible) return;
	[win setAlphaValue:0];
	[win setIgnoresMouseEvents:YES];
	[win orderFrontRegardless];
}
static void qqUnpeek(void *w) {
	NSWindow *win = (NSWindow *)w;
	if (!win.ignoresMouseEvents) return; // shown for real since
	[win orderOut:nil];
	[win setIgnoresMouseEvents:NO];
}
static void qqFadeIn(void *w) {
	NSWindow *win = (NSWindow *)w;
	[NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
		ctx.duration = 0.16;
		win.animator.alphaValue = 1;
	} completionHandler:nil];
}

// The box gives the keyboard back and stays on screen: out and in again
// in one go (no frame without it), without becoming key. Main thread.
static void qqDropKey(void *w) {
	NSWindow *win = (NSWindow *)w;
	if (!win.isKeyWindow) return;
	[win orderOut:nil];
	[win orderFrontRegardless];
}

// The window's number, as CGWindowList (and so the pointer) names it.
// Main thread.
static long qqWindowNumber(void *w) {
	return (long)[(NSWindow *)w windowNumber];
}

// The left mouse button is down, by the hardware's state or the session's
// (remote control).
static bool qqMouseDown(void) {
	return CGEventSourceButtonState(kCGEventSourceStateHIDSystemState, kCGMouseButtonLeft) ||
		CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft);
}

static bool qqCursor(double *x, double *y) {
	CGEventRef e = CGEventCreate(NULL);
	if (e == NULL) return false;
	CGPoint p = CGEventGetLocation(e);
	CFRelease(e);
	*x = p.x; *y = p.y;
	return true;
}

// A modifier on its own as the box's key (quick_solo.go): every modifier
// change, from other apps (global monitor) and from Qiao's own windows (local
// monitor), goes to qiaoQuickSoloEvent (quick_darwin_export.go). Modifier
// changes only: the keys typed are not seen here. Main thread.
extern void qiaoQuickSoloEvent(int code, unsigned long long flags);
static id qqSoloGlobal = nil;
static id qqSoloLocal = nil;
static bool qqSoloWatch(bool on) {
	if (!on) {
		if (qqSoloGlobal != nil) { [NSEvent removeMonitor:qqSoloGlobal]; [qqSoloGlobal release]; qqSoloGlobal = nil; }
		if (qqSoloLocal != nil) { [NSEvent removeMonitor:qqSoloLocal]; [qqSoloLocal release]; qqSoloLocal = nil; }
		return true;
	}
	if (qqSoloGlobal == nil) {
		qqSoloGlobal = [[NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskFlagsChanged handler:^(NSEvent *e) {
			qiaoQuickSoloEvent((int)e.keyCode, (unsigned long long)e.modifierFlags);
		}] retain];
	}
	if (qqSoloLocal == nil) {
		qqSoloLocal = [[NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskFlagsChanged handler:^NSEvent *(NSEvent *e) {
			qiaoQuickSoloEvent((int)e.keyCode, (unsigned long long)e.modifierFlags);
			return e;
		}] retain];
	}
	return qqSoloGlobal != nil;
}

// Whether Esc is down on the keyboard itself (HID state: physical keys only;
// keys posted by a program, to a process or into the session, leave it).
static bool qqEscHeld(void) {
	return CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, 53);
}

// Key presses, mouse clicks and scrolls so far, any app's: the system's
// counts (no input is seen, so no permission is needed). A sum that moved
// while the solo key was down means something else was pressed with it
// (⌥ and a click, ⌘ and a scroll …).
static long long qqKeyDowns(void) {
	CGEventSourceStateID s = kCGEventSourceStateHIDSystemState;
	return (long long)CGEventSourceCounterForEventType(s, kCGEventKeyDown)
		+ (long long)CGEventSourceCounterForEventType(s, kCGEventLeftMouseDown)
		+ (long long)CGEventSourceCounterForEventType(s, kCGEventRightMouseDown)
		+ (long long)CGEventSourceCounterForEventType(s, kCGEventOtherMouseDown)
		+ (long long)CGEventSourceCounterForEventType(s, kCGEventScrollWheel);
}

// Seconds since the last mouse button went down, any app's (the system's
// own count: no input is seen, so no permission is needed).
static double qqSinceClick(void) {
	CGEventSourceStateID s = kCGEventSourceStateHIDSystemState;
	double a = CGEventSourceSecondsSinceLastEventType(s, kCGEventLeftMouseDown);
	double b = CGEventSourceSecondsSinceLastEventType(s, kCGEventRightMouseDown);
	double c = CGEventSourceSecondsSinceLastEventType(s, kCGEventOtherMouseDown);
	return a < b ? (a < c ? a : c) : (b < c ? b : c);
}

// A key went down in the last second with ⌘ or ⌃ to it (⌘Tab, ⌃→ and the
// like: the user moving to another app or space by keys). The switch comes
// when ⌘ goes up, so a modifier that changed in that second counts too.
static bool qqKeyedAway(void) {
	CGEventSourceStateID s = kCGEventSourceStateHIDSystemState;
	if (CGEventSourceSecondsSinceLastEventType(s, kCGEventKeyDown) >= 1.0) return false;
	if (CGEventSourceFlagsState(s) & (kCGEventFlagMaskCommand | kCGEventFlagMaskControl)) return true;
	return CGEventSourceSecondsSinceLastEventType(s, kCGEventFlagsChanged) < 1.0;
}

// Whether a modifier is down on the keyboard now: its key (code, code2;
// -1 none) or its flag (bit) in the keyboard's own state. Up by both reads
// only: a hold whose key-up never came (lost, secure input) ends.
static bool qqModDown(int code, int code2, unsigned long long bit) {
	CGEventSourceStateID s = kCGEventSourceStateHIDSystemState;
	if (code >= 0 && CGEventSourceKeyState(s, (CGKeyCode)code)) return true;
	if (code2 >= 0 && CGEventSourceKeyState(s, (CGKeyCode)code2)) return true;
	return (CGEventSourceFlagsState(s) & bit) != 0;
}

// What Fn / 🌐 does (System Settings → Keyboard → 按下 🌐 键时): 0 nothing,
// 1 change the input source, 2 emoji, 3 dictation; -1 not set.
static int qqFnUsage(void) {
	int out = -1;
	CFPreferencesAppSynchronize(CFSTR("com.apple.HIToolbox"));
	CFPropertyListRef v = CFPreferencesCopyAppValue(CFSTR("AppleFnUsageType"), CFSTR("com.apple.HIToolbox"));
	if (v != NULL) {
		if (CFGetTypeID(v) == CFNumberGetTypeID()) CFNumberGetValue((CFNumberRef)v, kCFNumberIntType, &out);
		CFRelease(v);
	}
	return out;
}

static unsigned long long qqMask(bool cmd, bool opt, bool ctrl, bool shift) {
	unsigned long long m = 0;
	if (cmd) m |= kCGEventFlagMaskCommand;
	if (opt) m |= kCGEventFlagMaskAlternate;
	if (ctrl) m |= kCGEventFlagMaskControl;
	if (shift) m |= kCGEventFlagMaskShift;
	return m;
}
*/
import "C"

import (
	"log"
	"strings"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	quickSupported        = true
	quickKeyHeldSupported = true
)

// The shortcut's key the hold watch reads: by its key code where known
// (quickHoldCodes), else by its modifiers (all of them still down = held). Set as
// the key changes in the settings while a hold watch may read them.
var (
	quickHoldCode atomic.Int32
	quickHoldMask atomic.Uint64
)

func init() { quickHoldCode.Store(49) } // kVK_Space, for the default

// quickHoldCodes: key codes of the keys a shortcut may end in that sit in
// the same place on every layout (lower case); letters, digits and marks move
// with the layout, their shortcuts are read by the modifiers.
var quickHoldCodes = map[string]int{
	"return": 36, "tab": 48, "space": 49, "backspace": 51, "delete": 117, "home": 115, "page up": 116, "end": 119,
	"page down": 121, "left": 123, "right": 124, "down": 125, "up": 126,
	"f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109,
	"f11": 103, "f12": 111, "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64, "f18": 79, "f19": 80, "f20": 90,
}

// setQuickHoldKey follows the shortcut in use.
func setQuickHoldKey(accel string) {
	parts := strings.Split(strings.ToLower(accel), "+")
	var cmd, opt, ctrl, shift bool
	for _, p := range parts[:len(parts)-1] {
		switch strings.TrimSpace(p) {
		case "cmd", "command", "cmdorctrl", "super":
			cmd = true
		case "option", "alt", "opt":
			opt = true
		case "ctrl", "control":
			ctrl = true
		case "shift":
			shift = true
		}
	}
	if code, ok := quickHoldCodes[strings.TrimSpace(parts[len(parts)-1])]; ok {
		quickHoldCode.Store(int32(code))
	} else {
		quickHoldCode.Store(-1)
	}
	quickHoldMask.Store(uint64(C.qqMask(C.bool(cmd), C.bool(opt), C.bool(ctrl), C.bool(shift))))
}

// startQuickSolo watches a modifier key on its own for the box. False when
// it cannot be (not one of them, or no monitor).
func startQuickSolo(name string, box *quickPanel) bool {
	spec, ok := quickSoloSpecOf(name)
	if !ok {
		return false
	}
	code, code2 := spec.codes[0], -1
	if len(spec.codes) > 1 {
		code2 = spec.codes[1]
	}
	isDown := func() bool { return bool(C.qqModDown(C.int(code), C.int(code2), C.ulonglong(spec.ownBit))) }
	useQuickSolo(spec, newQuickSolo(box, quickKeyDowns, isDown))
	if !application.InvokeSyncWithResult(func() bool { return bool(C.qqSoloWatch(true)) }) {
		stopQuickSolo()
		return false
	}
	return true
}

func stopQuickSolo() {
	useQuickSolo(quickSoloSpec{}, nil)
	application.InvokeSync(func() { C.qqSoloWatch(false) })
}

func quickKeyDowns() int64 { return int64(C.qqKeyDowns()) }

// quickKeyedAway: a key with ⌘ or ⌃ went down in the last second (⌘Tab …).
func quickKeyedAway() bool { return bool(C.qqKeyedAway()) }

// quickSinceClick: how long ago a mouse button last went down, in any app.
func quickSinceClick() time.Duration {
	return time.Duration(float64(C.qqSinceClick()) * float64(time.Second))
}

// quickEscHeld: Esc is down on the keyboard (quickPanel.watchEsc).
func quickEscHeld() bool { return bool(C.qqEscHeld()) }

// quickFnUsage is what macOS does with Fn besides (quickKeyStatus.Fn).
func quickFnUsage() string {
	switch C.qqFnUsage() {
	case 1:
		return "input"
	case 2:
		return "emoji"
	case 3:
		return "dictation"
	}
	return ""
}

// For the log: whether the keyboard's own state was seen readable (said once
// per launch), and when the session last read the key up while the keyboard
// still had it down (at most once a second).
var (
	quickKeyboardChecked atomic.Bool
	quickKeySplitAt      atomic.Int64
)

func quickKeyHeld() bool {
	var session, hid C.bool
	held := bool(C.qqHeld(C.int(quickHoldCode.Load()), C.ulonglong(quickHoldMask.Load()), &session, &hid))
	if bool(session) && quickKeyboardChecked.CompareAndSwap(false, true) {
		if bool(hid) {
			log.Printf("quick: hold: the keyboard's own key state is readable")
		} else {
			log.Printf("quick: hold: the keyboard's own key state reads up while the session has the key down; an app coming to the front may still end a recording")
		}
	}
	if held && !bool(session) {
		now := time.Now().UnixNano()
		if last := quickKeySplitAt.Load(); now-last > int64(time.Second) && quickKeySplitAt.CompareAndSwap(last, now) {
			log.Printf("quick: hold: the session reads the key as up, the keyboard still has it down: still listening")
		}
	}
	return held
}

func quickCursor() (float64, float64, bool) {
	var x, y C.double
	if !C.qqCursor(&x, &y) {
		return 0, 0, false
	}
	return float64(x), float64(y), true
}

func quickMouseDown() bool { return bool(C.qqMouseDown()) }

// quickWorkArea is the visible part (no menu bar, no Dock) of the screen that
// has the point, in the global points SetPosition takes.
func quickWorkArea(gx, gy float64) (pointerRect, bool) {
	type area struct {
		r  pointerRect
		ok bool
	}
	got := application.InvokeSyncWithResult(func() area {
		var x, y, w, h C.double
		if !C.qqWorkArea(C.double(gx), C.double(gy), &x, &y, &w, &h) || w <= 0 || h <= 0 {
			return area{}
		}
		return area{pointerRect{X: float64(x), Y: float64(y), W: float64(w), H: float64(h)}, true}
	})
	return got.r, got.ok
}

var quickReleaseOn atomic.Bool

// watchQuickRelease starts counting the shortcut's releases. Once the app
// runs, not on the main thread.
func watchQuickRelease() {
	ok := application.InvokeSyncWithResult(func() bool { return bool(C.qqWatchRelease()) })
	quickReleaseOn.Store(ok)
	if !ok {
		log.Printf("quick: hold: the shortcut's release cannot be watched; the key's state ends a recording")
	}
}

// quickReleasesCome: the shortcut's presses or releases have been seen
// here, so its releases come (the first recording after launch included).
func quickReleasesCome() bool {
	return quickReleaseOn.Load() && (int64(C.qqPresses()) > 0 || int64(C.qqReleases()) > 0)
}

// quickReleases counts the shortcut's releases so far; -1 when they are not
// watched.
func quickReleases() int64 {
	if !quickReleaseOn.Load() {
		return -1
	}
	return int64(C.qqReleases())
}

// quickMicAsk asks macOS for the microphone if it never asked (true), else
// leaves it to the settings page (false).
func quickMicAsk() bool { return bool(C.qqMicAsk()) }

// quickMicEarly: the microphone may open before a press is known to be a hold.
func quickMicEarly() bool { return bool(C.qqMicEarly()) }

// quickShow puts the box on screen, fading in. Not on the main thread.
func quickShow(win *application.WebviewWindow) {
	p := win.NativeWindow()
	if p == nil {
		win.Show()
		return
	}
	application.InvokeSync(func() { C.qqClear(p) })
	win.Show()
	application.InvokeSync(func() { C.qqFadeIn(p) })
}

// quickPeek puts the hidden box on screen unseen, so that its page can open
// the microphone while it is not known yet whether the press is a hold;
// quickUnpeek takes it off again unless it was shown since. Any thread, in
// the order they are called (quickShow and Hide too).
func quickPeek(win *application.WebviewWindow) {
	if p := win.NativeWindow(); p != nil {
		application.InvokeAsync(func() { C.qqPeek(p) })
	}
}

func quickUnpeek(win *application.WebviewWindow) {
	if p := win.NativeWindow(); p != nil {
		application.InvokeAsync(func() { C.qqUnpeek(p) })
	}
}

// quickDropKey gives the keyboard back from the box, which stays on
// screen. Not on the main thread.
func quickDropKey(win *application.WebviewWindow) {
	p := win.NativeWindow()
	if p == nil {
		return
	}
	application.InvokeSync(func() { C.qqDropKey(p) })
}

// quickWindowNumber is the box's window number (0 without a native
// window). Not on the main thread.
func quickWindowNumber(win *application.WebviewWindow) int {
	p := win.NativeWindow()
	if p == nil {
		return 0
	}
	return application.InvokeSyncWithResult(func() int { return int(C.qqWindowNumber(p)) })
}

// quickKeepWindow makes the box's native window outlive a close (see
// quickPanel.keep). False while there is no native window yet. Not on the
// main thread.
func quickKeepWindow(win *application.WebviewWindow) bool {
	p := win.NativeWindow()
	if p == nil {
		return false
	}
	application.InvokeSync(func() { C.qqKeepWindow(p) })
	return true
}

// quickSetBounds places and sizes the box in one step (qqSetFrame).
func quickSetBounds(win *application.WebviewWindow, x, y, width, height int) {
	p := win.NativeWindow()
	if p == nil {
		win.SetSize(width, height)
		win.SetPosition(x, y)
		return
	}
	application.InvokeSync(func() { C.qqSetFrame(p, C.int(x), C.int(y), C.int(width), C.int(height)) })
}
