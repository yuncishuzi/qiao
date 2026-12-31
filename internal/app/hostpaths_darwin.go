//go:build darwin

package app

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework WebKit
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static IMP qiaoWebKitDraggingEntered;
static IMP qiaoWebKitDraggingExited;
static IMP qiaoWebKitPaste;

// Hands the page the file paths on pb through hostPathsJS. settled marks a
// drop or paste that is about to happen, rather than a drag still in flight.
// evaluateJavaScript reaches the page before the event the caller forwards
// to WebKit next, since both travel to the web process in order.
static void qiaoSendHostPaths(WKWebView *webView, NSPasteboard *pb, BOOL settled) {
	NSArray<NSURL *> *urls = [pb readObjectsForClasses:@[[NSURL class]]
		options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
	NSMutableArray<NSString *> *paths = [NSMutableArray array];
	for (NSURL *url in urls) {
		if (url.path != nil) {
			NSNumber *directory = nil;
			[url getResourceValue:&directory forKey:NSURLIsDirectoryKey error:NULL];
			[paths addObject:directory.boolValue ? [url.path stringByAppendingString:@"/"] : url.path];
		}
	}
	if (settled && paths.count == 0) {
		return;
	}
	NSData *json = [NSJSONSerialization dataWithJSONObject:paths options:0 error:nil];
	if (json == nil) {
		return;
	}
	NSString *list = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
	NSString *js = [NSString stringWithFormat:
		@"window.__qiaoHostPaths && window.__qiaoHostPaths(%@, %@)", list, settled ? @"true" : @"false"];
	[list release];
	[webView evaluateJavaScript:js completionHandler:nil];
}

static NSDragOperation qiaoDraggingEntered(id self, SEL cmd, id<NSDraggingInfo> info) {
	qiaoSendHostPaths(self, [info draggingPasteboard], NO);
	return ((NSDragOperation (*)(id, SEL, id))qiaoWebKitDraggingEntered)(self, cmd, info);
}

static void qiaoDraggingExited(id self, SEL cmd, id<NSDraggingInfo> info) {
	[self evaluateJavaScript:@"window.__qiaoHostPaths && window.__qiaoHostPaths([], false)" completionHandler:nil];
	((void (*)(id, SEL, id))qiaoWebKitDraggingExited)(self, cmd, info);
}

static void qiaoPaste(id self, SEL cmd, id sender) {
	qiaoSendHostPaths(self, [NSPasteboard generalPasteboard], YES);
	((void (*)(id, SEL, id))qiaoWebKitPaste)(self, cmd, sender);
}

// Puts repl in front of WKWebView's implementation of sel and returns that
// implementation, or NULL, leaving sel alone, when WKWebView has none. As in
// qiaoDisableWebViewMenus, an inherited method is wrapped by adding one to
// WKWebView, so other views keep theirs.
static IMP qiaoWrapWebViewMethod(SEL sel, IMP repl) {
	Class cls = [WKWebView class];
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
		return method_setImplementation(own, repl);
	}
	Method inherited = class_getInstanceMethod(cls, sel);
	if (inherited == NULL) {
		return NULL;
	}
	class_addMethod(cls, sel, repl, method_getTypeEncoding(inherited));
	return method_getImplementation(inherited);
}

void qiaoInstallHostPaths(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		qiaoWebKitDraggingEntered = qiaoWrapWebViewMethod(@selector(draggingEntered:), (IMP)qiaoDraggingEntered);
		qiaoWebKitDraggingExited = qiaoWrapWebViewMethod(@selector(draggingExited:), (IMP)qiaoDraggingExited);
		qiaoWebKitPaste = qiaoWrapWebViewMethod(@selector(paste:), (IMP)qiaoPaste);
	});
}
*/
import "C"

// installHostPaths has every WKWebView pass the file paths of a drag or
// paste to hostPathsJS, so dropped or pasted folders and files reach the
// composer as @path references, as they do in the Electron desktop app.
func installHostPaths() {
	C.qiaoInstallHostPaths()
}
