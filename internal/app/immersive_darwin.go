//go:build darwin

package app

import (
	"log"
	"sync"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework WebKit
#include <stdlib.h>
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

static WKWebView *qiaoWebView(NSWindow *window) {
	if (![window respondsToSelector:@selector(webView)]) {
		return nil;
	}
	id view = [window valueForKey:@"webView"];
	return [view isKindOfClass:[WKWebView class]] ? view : nil;
}

// Wails' translucent backdrop leaves the effect view on its default
// material; Harness is designed against the sidebar material, kept active
// so it does not wash out when the window loses focus.
void qiaoUseSidebarMaterial(void *nsWindow) {
	if (nsWindow == NULL) {
		return;
	}
	NSWindow *window = (__bridge NSWindow *)nsWindow;
	dispatch_async(dispatch_get_main_queue(), ^{
		for (NSView *view in window.contentView.subviews) {
			if ([view isKindOfClass:[NSVisualEffectView class]]) {
				NSVisualEffectView *effect = (NSVisualEffectView *)view;
				effect.material = NSVisualEffectMaterialSidebar;
				effect.state = NSVisualEffectStateActive;
			}
		}
	});
}

// Must run on the main thread before the navigation it should apply to.
void qiaoAddDocumentStartScript(void *nsWindow, const char *source) {
	if (nsWindow == NULL || source == NULL) {
		return;
	}
	WKWebView *webView = qiaoWebView((__bridge NSWindow *)nsWindow);
	if (webView == nil) {
		return;
	}
	WKUserScript *script = [[WKUserScript alloc]
		initWithSource:[NSString stringWithUTF8String:source]
		injectionTime:WKUserScriptInjectionTimeAtDocumentStart
		forMainFrameOnly:YES];
	[webView.configuration.userContentController addUserScript:script];
}

// The corner radius AppKit gives this window: macOS 26 rounds a window with a
// unified toolbar much more (about 26pt) than 27 does (16pt), and the floating
// panel inside has to follow it. _cornerRadius is private, so its absence (or
// a throw) gives -1 and the caller falls back on the OS version. Main thread.
double qiaoWindowCornerRadius(void *nsWindow) {
	if (nsWindow == NULL) {
		return -1;
	}
	NSWindow *window = (__bridge NSWindow *)nsWindow;
	if (![window respondsToSelector:NSSelectorFromString(@"_cornerRadius")]) {
		return -1;
	}
	@try {
		id value = [window valueForKey:@"_cornerRadius"];
		return [value isKindOfClass:[NSNumber class]] ? [value doubleValue] : -1;
	} @catch (NSException *e) {
		return -1;
	}
}

// Element full screen (the Fullscreen API: a video player's full-screen button, OpenFilm's preview) is off in
// WKWebView by default; without it document.fullscreenEnabled is false and requestFullscreen() rejects (user
// 12-10: the workbench preview's full-screen button did nothing). macOS 12.3+; older systems keep it off. Main thread.
void qiaoEnableElementFullscreen(void *nsWindow) {
	if (nsWindow == NULL) {
		return;
	}
	WKWebView *webView = qiaoWebView((__bridge NSWindow *)nsWindow);
	if (webView == nil) {
		return;
	}
	WKPreferences *prefs = webView.configuration.preferences;
	if ([prefs respondsToSelector:@selector(setElementFullscreenEnabled:)]) {
		[prefs setElementFullscreenEnabled:YES];
	}
}

int qiaoMacOSMajor(void) {
	return (int)[[NSProcessInfo processInfo] operatingSystemVersion].majorVersion;
}

// Wails' ExecJS waits for its runtime, which the harness page never loads.
void qiaoEvalJS(void *nsWindow, const char *source) {
	if (nsWindow == NULL || source == NULL) {
		return;
	}
	WKWebView *webView = qiaoWebView((__bridge NSWindow *)nsWindow);
	if (webView == nil) {
		return;
	}
	NSString *js = [NSString stringWithUTF8String:source];
	dispatch_async(dispatch_get_main_queue(), ^{
		[webView evaluateJavaScript:js completionHandler:nil];
	});
}
*/
import "C"

// loadHarness navigates the harness window once its init page is up, so
// brandJS, immersiveJS and hostPathsJS are registered as document-start scripts before dsh's page
// loads and the translucent backdrop's effect view exists. The window mirrors full screen into html[data-fullscreen], which
// the web UI uses to drop the clearance it keeps for the traffic lights.
func loadHarness(win *application.WebviewWindow, dshURL string) {
	var once sync.Once
	win.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, func(*application.WindowEvent) {
		once.Do(func() {
			application.InvokeSync(func() {
				radius := float64(C.qiaoWindowCornerRadius(win.NativeWindow()))
				major := int(C.qiaoMacOSMajor())
				corner := panelRadiusJS(macWindowRadius(radius, major))
				log.Printf("window: macOS %d corner radius %.1f (-1 = unreadable) → %s", major, radius, corner)
				C.qiaoEnableElementFullscreen(win.NativeWindow())
				// brandJS 也在文档开始时装上：Wails 的 Options.JS 要等整页加载完（WebViewDidFinishNavigation）才跑，
				// 在那之前 dsh 已经画出自己的鲸鱼标；重载、加载慢时会露出来。它自带 window.__qiaoBrand，Wails 之后再跑一遍不会重复。
				for _, js := range []string{brandJS, immersiveJS, hostPathsJS, corner} {
					src := C.CString(js)
					C.qiaoAddDocumentStartScript(win.NativeWindow(), src)
					C.free(unsafe.Pointer(src))
				}
			})
			C.qiaoUseSidebarMaterial(win.NativeWindow())
			win.SetURL(dshURL)
		})
		setFullscreenFlag(win, win.IsFullscreen())
	})
	win.OnWindowEvent(events.Mac.WindowDidEnterFullScreen, func(*application.WindowEvent) {
		setFullscreenFlag(win, true)
	})
	win.OnWindowEvent(events.Mac.WindowDidExitFullScreen, func(*application.WindowEvent) {
		setFullscreenFlag(win, false)
	})
}

func setFullscreenFlag(win *application.WebviewWindow, on bool) {
	src := C.CString(fullscreenFlagJS(on))
	C.qiaoEvalJS(win.NativeWindow(), src)
	C.free(unsafe.Pointer(src))
}
