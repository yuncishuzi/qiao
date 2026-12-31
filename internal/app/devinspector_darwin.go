//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework WebKit
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

static WKWebView *qiaoFindWebView(NSView *view) {
	if ([view isKindOfClass:[WKWebView class]]) return (WKWebView *)view;
	for (NSView *child in view.subviews) {
		WKWebView *found = qiaoFindWebView(child);
		if (found != nil) return found;
	}
	return nil;
}

// Turns on WebKit's developer extras for the window's page and shows its
// Web Inspector. The page's view is Wails' own (the window's webView); the
// first WKWebView under the content view only as a fallback, since the
// in-app browser adds its own WKWebViews to the same window.
void qiaoShowInspector(void *window) {
	dispatch_async(dispatch_get_main_queue(), ^{
		NSWindow *win = (NSWindow *)window;
		WKWebView *view = nil;
		SEL webViewSel = NSSelectorFromString(@"webView");
		if ([win respondsToSelector:webViewSel]) {
			id candidate = [win performSelector:webViewSel];
			if ([candidate isKindOfClass:[WKWebView class]]) view = candidate;
		}
		if (view == nil) view = qiaoFindWebView(win.contentView);
		if (view == nil) {
			NSLog(@"Qiao: no web view to inspect");
			return;
		}
		@try {
			[view.configuration.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
		} @catch (NSException *e) {
			NSLog(@"Qiao: developer extras: %@", e.reason);
		}
		if (@available(macOS 13.3, *)) view.inspectable = YES;
		SEL inspectorSel = NSSelectorFromString(@"_inspector");
		if (![view respondsToSelector:inspectorSel]) {
			NSLog(@"Qiao: this WebKit has no _inspector; use Safari's Develop menu");
			return;
		}
		id inspector = [view performSelector:inspectorSel];
		SEL showSel = NSSelectorFromString(@"show");
		if ([inspector respondsToSelector:showSel]) [inspector performSelector:showSel];
	});
}
*/
import "C"

import "github.com/wailsapp/wails/v3/pkg/application"

// openInspector shows the Web Inspector for w's page. Wails' OpenDevTools
// does nothing on macOS 13.3+: it marks the view inspectable but never turns
// on developer extras, and `_inspector show` needs them.
func openInspector(w application.Window) {
	if p := w.NativeWindow(); p != nil {
		C.qiaoShowInspector(p)
	}
}
