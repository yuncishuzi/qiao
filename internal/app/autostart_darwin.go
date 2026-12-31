//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework ServiceManagement
#include <stdlib.h>
#include <string.h>
#import <AppKit/AppKit.h>
#import <ServiceManagement/ServiceManagement.h>

void qiaoLaunchVerdict(int loginItem, int known);

// Status of SMAppService.mainApp: -1 no SMAppService (before macOS 13),
// 0 not registered, 1 enabled, 2 requires approval, 3 not found.
static int qiaoLoginItemStatus(void) {
	if (@available(macOS 13.0, *)) {
		switch (SMAppService.mainAppService.status) {
		case SMAppServiceStatusNotRegistered: return 0;
		case SMAppServiceStatusEnabled: return 1;
		case SMAppServiceStatusRequiresApproval: return 2;
		case SMAppServiceStatusNotFound: return 3;
		}
		return 3;
	}
	return -1;
}

// 1 on success; otherwise 0 and *err (malloc'd) says why.
static int qiaoLoginItemRegister(int on, char **err) {
	if (@available(macOS 13.0, *)) {
		NSError *e = nil;
		BOOL ok = on ? [SMAppService.mainAppService registerAndReturnError:&e]
		             : [SMAppService.mainAppService unregisterAndReturnError:&e];
		if (!ok && e != nil) {
			*err = strdup(e.localizedDescription.UTF8String ?: "unknown error");
		}
		return ok ? 1 : 0;
	}
	*err = strdup("SMAppService needs macOS 13");
	return 0;
}

static void qiaoOpenLoginItemsSettings(void) {
	if (@available(macOS 13.0, *)) {
		dispatch_async(dispatch_get_main_queue(), ^{
			[SMAppService openSystemSettingsLoginItems];
		});
	}
}

// The open-application Apple event of this launch says whether macOS started
// Qiao as a login item (what LaunchAtLogin's wasLaunchedAtLogin reads). It is
// the current event while NSApplicationDidFinishLaunching is posted; an
// observer with no queue runs right there, on the main thread.
static void qiaoWatchLaunchEvent(void) {
	@autoreleasepool {
	__block id token = nil;
	token = [[[NSNotificationCenter defaultCenter]
		addObserverForName:NSApplicationDidFinishLaunchingNotification
		object:nil
		queue:nil
		usingBlock:^(NSNotification *note) {
			NSAppleEventDescriptor *event = [[NSAppleEventManager sharedAppleEventManager] currentAppleEvent];
			int known = 0, login = 0;
			if (event != nil && event.eventClass == kCoreEventClass && event.eventID == kAEOpenApplication) {
				known = 1;
				NSAppleEventDescriptor *prop = [event paramDescriptorForKeyword:keyAEPropData];
				login = prop != nil && prop.enumCodeValue == keyAELaunchedAsLogInItem;
			}
			qiaoLaunchVerdict(login, known);
			if (token != nil) {
				[[NSNotificationCenter defaultCenter] removeObserver:token];
				[token release];
				token = nil;
			}
		}] retain];
	}
}
*/
import "C"

import (
	"errors"
	"os"
	"sync"
	"unsafe"
)

type darwinAutostart struct{}

func autostartPlatform() autostartBackend { return darwinAutostart{} }

// available: the released app bundle on macOS 13+ (SMAppService). A dev
// build or a binary outside a bundle has no login entry, and the setting
// is hidden.
func (darwinAutostart) available() bool {
	if !selfInstallEnabled {
		return false
	}
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	bundle := appBundlePath(exe)
	if !macLoginItemAllowed(bundle, exeInSourceTree(exe), os.Getenv(skipSelfInstallEnv)) {
		return false
	}
	return int(C.qiaoLoginItemStatus()) >= 0
}

func (darwinAutostart) facts() (autostartFacts, error) {
	switch int(C.qiaoLoginItemStatus()) {
	case 0, 3:
		// Not found is also what an app that never registered may read.
		return autostartFacts{Current: true}, nil
	case 1:
		return autostartFacts{Registered: true, Current: true}, nil
	case 2:
		return autostartFacts{Registered: true, Disabled: true, Current: true}, nil
	}
	return autostartFacts{}, errors.New("login items need macOS 13")
}

func loginItemCall(on bool) error {
	var cerr *C.char
	flag := C.int(0)
	if on {
		flag = 1
	}
	if C.qiaoLoginItemRegister(flag, &cerr) == 1 {
		return nil
	}
	if cerr == nil {
		return errors.New("login item: failed")
	}
	defer C.free(unsafe.Pointer(cerr))
	return errors.New(C.GoString(cerr))
}

func (darwinAutostart) register() error {
	return loginItemCall(true)
}

func (darwinAutostart) unregister() error {
	if s := int(C.qiaoLoginItemStatus()); s == 0 || s == 3 {
		return nil
	}
	return loginItemCall(false)
}

// autostartNeedsApproval opens System Settings → Login Items, where the user
// allows Qiao (macOS holds a registration the user once switched off there).
func (darwinAutostart) needsApproval() { C.qiaoOpenLoginItemsSettings() }

var (
	launchVerdictMu sync.Mutex
	launchVerdictCB func(loginItem, known bool)
)

// watchLaunchVerdict calls cb once, on its own goroutine, when macOS has
// said how this launch came about (qiaoLaunchVerdict). Call before app.Run.
func watchLaunchVerdict(cb func(loginItem, known bool)) bool {
	launchVerdictMu.Lock()
	launchVerdictCB = cb
	launchVerdictMu.Unlock()
	C.qiaoWatchLaunchEvent()
	return true
}

func deliverLaunchVerdict(loginItem, known bool) {
	launchVerdictMu.Lock()
	cb := launchVerdictCB
	launchVerdictCB = nil
	launchVerdictMu.Unlock()
	if cb != nil {
		go cb(loginItem, known)
	}
}
