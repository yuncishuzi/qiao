//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework WebKit
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static IMP qiaoWebKitWillOpenMenu;

static void qiaoWillOpenMenu(id self, SEL cmd, NSMenu *menu, NSEvent *event) {
	if (qiaoWebKitWillOpenMenu != NULL) {
		((void (*)(id, SEL, NSMenu *, NSEvent *))qiaoWebKitWillOpenMenu)(self, cmd, menu, event);
	}
	[menu removeAllItems];
}

// Empties every menu a WKWebView is about to open, so none appears. Only
// WKWebView's own method is replaced: when it merely inherits NSView's, one
// is added to WKWebView that calls through to it, leaving other views alone.
void qiaoDisableWebViewMenus(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		Class cls = [WKWebView class];
		SEL sel = @selector(willOpenMenu:withEvent:);
		Method own = NULL;
		unsigned int count = 0;
		Method *methods = class_copyMethodList(cls, &count);
		for (unsigned int i = 0; i < count; i++) {
			if (method_getName(methods[i]) == sel) {
				own = methods[i];
				break;
			}
		}
		free(methods);
		if (own != NULL) {
			qiaoWebKitWillOpenMenu = method_setImplementation(own, (IMP)qiaoWillOpenMenu);
			return;
		}
		Method inherited = class_getInstanceMethod(cls, sel);
		qiaoWebKitWillOpenMenu = inherited != NULL ? method_getImplementation(inherited) : NULL;
		class_addMethod(cls, sel, (IMP)qiaoWillOpenMenu, "v@:@@");
	});
}
*/
import "C"

// disableNativeContextMenus keeps WKWebView's right-click menu (Reload, Look
// Up, Copy, Inspect Element) from opening anywhere in Qiao's windows. The
// page-level contextMenuJS cannot do it alone: a web UI handler that stops
// the event's propagation without preventing its default lets the native
// menu through, and Wails' DefaultContextMenuDisabled is handled only by its
// runtime script, which the harness page never loads. Menus the web UI
// draws itself are DOM, not this menu, and still open. To inspect a dev
// build, use Safari's Develop menu.
func disableNativeContextMenus() {
	C.qiaoDisableWebViewMenus()
}
