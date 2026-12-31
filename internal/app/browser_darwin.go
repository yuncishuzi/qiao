//go:build darwin

package app

import (
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework WebKit -framework CoreGraphics -framework QuartzCore -framework Vision
#include <math.h>
#include <stdlib.h>
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <QuartzCore/QuartzCore.h>
#import <Vision/Vision.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// Defined in browser_darwin_export.go (Go) and immersive_darwin.go.
extern void qiaoBrowserGoReply(long long req, char *json);
void qiaoEvalJS(void *nsWindow, const char *source);

// The shell empties every WKWebView menu for its own UI
// (contextmenu_darwin.go). Pages in a Browser tab keep WebKit's menu: copy,
// open link, look up and, on a dev build, Inspect Element.
@class QiaoBrowser;
@class QiaoAgentPointer;
@class QiaoAgentGlow;
static BOOL qiaoHoldDown(QiaoBrowser *b, NSEvent *event);
static BOOL qiaoHoldRest(QiaoBrowser *b, NSEvent *event, BOOL ends);
static NSArray *qiaoBrowserHoleRects(QiaoBrowser *b);
static NSMutableSet *qiaoCertHosts;

// While the agent works (or a paired device holds the tab), a click or a key
// from the user in the page does not reach it: the page asks the user
// whether to take the tab over (askTakeOver; the take-over itself is the
// toolbar's button or the hand-off card, 2026-12-07). The rest of a held
// press (drag, up) is held too. The agent's own virtual input is marked
// (QiaoBrowser.injecting) and passes, and so does a key of its own that
// WebKit hands back to AppKit after the page left it unhandled (WebViewImpl
// doneWithKeyEvent resends the same NSEvent through [NSApp sendEvent:],
// after injecting is back to zero: an Escape the page ignored used to count
// as the user's).
@interface QiaoBrowserWebView : WKWebView {
@public
	QiaoBrowser *owner; // not retained: the owner holds the view
}
@end

@implementation QiaoBrowserWebView
- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
}
// The cut-outs (applyClip) take no clicks: the layer mask only hides the
// page there, so a click falls through to the harness overlay drawn below.
- (NSView *)hitTest:(NSPoint)point {
	NSPoint p = [self convertPoint:point fromView:self.superview];
	for (NSValue *hole in qiaoBrowserHoleRects(owner)) {
		if (NSPointInRect(p, hole.rectValue)) {
			return nil;
		}
	}
	return [super hitTest:point];
}
- (void)mouseDown:(NSEvent *)event {
	if (!qiaoHoldDown(owner, event)) {
		[super mouseDown:event];
	}
}
- (void)mouseDragged:(NSEvent *)event {
	if (!qiaoHoldRest(owner, event, NO)) {
		[super mouseDragged:event];
	}
}
- (void)mouseUp:(NSEvent *)event {
	if (!qiaoHoldRest(owner, event, YES)) {
		[super mouseUp:event];
	}
}
- (void)rightMouseDown:(NSEvent *)event {
	if (!qiaoHoldDown(owner, event)) {
		[super rightMouseDown:event];
	}
}
- (void)rightMouseUp:(NSEvent *)event {
	if (!qiaoHoldRest(owner, event, YES)) {
		[super rightMouseUp:event];
	}
}
- (void)keyDown:(NSEvent *)event {
	if (!qiaoHoldDown(owner, event)) {
		[super keyDown:event];
	}
}
- (void)keyUp:(NSEvent *)event {
	if (!qiaoHoldRest(owner, event, YES)) {
		[super keyUp:event];
	}
}
@end

// One Browser tab's page: a WKWebView laid over the tab's viewport in the
// harness page. Its state goes back to the page as
// window.__qiaoBrowserEmit({id, url, title, loading, canGoBack, canGoForward,
// error?, open?}). Manual retain/release: cgo builds this without ARC.
@class QiaoAgentPointer;
@class QiaoBrowser;

// Takes the frame script's reports (qiaoFrameScript) for its browser. The user
// content controller keeps its message handlers alive and outlives the browser,
// so this holds the browser unretained and the browser clears it on dealloc.
@interface QiaoFrameSink : NSObject <WKScriptMessageHandler> {
@public
	QiaoBrowser *browser;
}
@end

@interface QiaoBrowser : NSObject <WKNavigationDelegate, WKUIDelegate> {
@public
	NSString *ident;
	QiaoBrowserWebView *view;
	WKWebView *host;
	// Shown over the page while the agent drives it (browser_agent.go turns
	// it on per op and off when the agent goes quiet).
	QiaoAgentPointer *cursor;
	QiaoAgentGlow *glow;
	// The harness dialog's mask colour laid over the page (nil when none):
	// from freeze until the view leaves or is placed again, or while clip
	// asks for it.
	NSView *dim;
	// The harness overlays over the tab (clip): holes are [x, y, w, h, r]
	// in harness CSS pixels, cut out of the page by a layer mask;
	// holeRects are the same in view coordinates, for hitTest. clipDim is
	// the dialog mask's colour laid over the rest; clipSeq the newest clip
	// taken (older ones arriving late are dropped).
	NSArray *holes;
	NSArray *holeRects;
	NSColor *clipDim;
	long long clipSeq;
	BOOL agentActive;
	// The user took the tab over: the agent's actions are refused until the
	// user hands it back from the tab's toolbar.
	BOOL takenOver;
	// A paired phone or computer holds the take-over (Bot spec §27): the
	// device's name, nil otherwise. The page stays visible (parked) while
	// it does, so the remote end can see and work it from afar.
	NSString *remoteBy;
	// The page at the holding device's size (§27, remote op size): remoteWant
	// is that size (view points, as background pages are sized), remoteOwn
	// the view's own when the device first sized it, back when the hold ends.
	// Off its tab only; on its tab the sidebar's size wins.
	BOOL remoteSized;
	NSSize remoteWant;
	NSSize remoteOwn;
	// remoteAway: on its tab, but parked at the holding device's size (user
	// 12-11: once a phone takes over, its size wins even with the sidebar
	// open); the sidebar shows who works it. tabX/Y/W/H: the tab's last place
	// (harness CSS pixels), where the page goes back when the hold ends.
	BOOL remoteAway;
	CGFloat tabX, tabY, tabW, tabH;
	// remoteSizeBy: the device whose size the page has (watching or holding).
	NSString *remoteSizeBy;
	// remoteZoom: the page's zoom at that size (0 = 1; the phone pinched out
	// to see more of a wide page, user 12-11).
	CGFloat remoteZoom;
	// Where the virtual pointer last was, in view coordinates (CSS pixels
	// from the top-left), for the next human-like path.
	NSPoint pointer;
	BOOL hasPointer;
	NSInteger eventNumber;
	// Files upload set up for the page's next file chooser, and how many
	// choosers the page opened during the agent's work with none set up.
	NSArray *pendingFiles;
	NSInteger closedChoosers;
	// A file chooser the page opened while a paired device holds the tab
	// (§27): its answer waits for the device's pick (remote op files);
	// nil when none waits.
	void (^remoteChooser)(NSArray<NSURL *> *);
	BOOL chooserMultiple;
	BOOL chooserDirectories;
	// Above zero while the virtual mouse or keyboard hands an event to the
	// view: not the user taking over.
	NSInteger injecting;
	// The virtual keyboard's last key-downs: WebKit hands a key the page
	// left unhandled back to AppKit as the same event, later; that is still
	// the agent's, not the user's (see QiaoBrowserWebView).
	NSMutableArray *injectedKeys;
	// A press of the user's held back from the page (it asked to take over
	// instead): the rest of it (drag, up) is held back too.
	BOOL heldMouse;
	BOOL heldRight;
	NSMutableIndexSet *heldKeys;
	// When the page last asked the user to take over (systemUptime): one ask
	// per burst of clicks or keys.
	NSTimeInterval askedAt;
	// Typing lends the page the keyboard focus for a step; this is who
	// had it before.
	NSResponder *lentFrom;
	// onTab: the page's Browser tab shows this view right now. parked: it is
	// in the parking window (off screen but, to the page, visible).
	BOOL onTab;
	BOOL parked;
	// The profile (a persistent website data store, by UUID) the page's
	// cookies and storage live in; "" is WebKit's default store.
	NSString *profile;
	// The last navigation's error ({code, description, cert?, url?}), nil
	// once a new one starts.
	NSDictionary *loadError;
	// Cross-origin frames the agent script can run in (browserhub frames.go):
	// {id, url, info: WKFrameInfo}, newest first, as the frame script reported
	// them; cleared when the main frame commits a new page.
	NSMutableArray *agentFrames;
	QiaoFrameSink *frameSink;
	// Which frames' focus scripts (qiaoFocusScript) last said a text field
	// has the focus: frame id → member; cleared when a new page commits.
	NSMutableSet *editingFrames;
}
- (void)takeOverByUser;
- (void)askTakeOver;
- (void)clearHeld;
- (BOOL)isInjectedKey:(NSEvent *)event;
- (void)noteFrame:(WKScriptMessage *)message;
- (void)noteFocus:(WKScriptMessage *)message;
- (void)holdRemote:(NSString *)device;
- (void)remoteSizeW:(CGFloat)w h:(CGFloat)h;
- (void)remoteSizeW:(CGFloat)w h:(CGFloat)h by:(NSString *)device;
- (void)remoteZoom:(CGFloat)zoom;
- (void)resizeOffTab:(NSSize)size;
- (void)fitLayout;
- (void)showGlow;
@end

// The width (CSS px) Bot pages lay out at; the view shows it scaled (fitLayout).
static const CGFloat qiaoBotLayoutWidth = 1280;

static BOOL qiaoChinese(void) {
	NSString *lang = [NSLocale preferredLanguages].firstObject ?: @"";
	return [lang hasPrefix:@"zh"];
}

// The agent's colours: the ends of the rainbow at the page's edge.
static NSColor *qiaoAgentBlue(void) {
	return [NSColor colorWithSRGBRed:0x47 / 255.0 green:0x96 / 255.0 blue:0xE3 / 255.0 alpha:1];
}

static NSColor *qiaoAgentViolet(void) {
	return [NSColor colorWithSRGBRed:0x91 / 255.0 green:0x77 / 255.0 blue:0xC7 / 255.0 alpha:1];
}

// The page's edges glow while the agent works, like AI assistants do: a thin
// bright rainbow line along a rounded edge and a soft glow fading inward,
// the colours slowly turning. Nothing is drawn outside the page. The glow's
// falloff is a mask image drawn with Core Graphics' shadow blur (layer
// filters were not applied over the WKWebView, which left a hard band).
// Drawn over the page, it takes no clicks (a click on the page is the user
// taking over). With Reduce Motion on it holds still.
static const CGFloat qiaoGlowRadius = 10;

@interface QiaoAgentGlow : NSView {
	CALayer *line;
	CALayer *haze;
	CAGradientLayer *lineColors;
	CAGradientLayer *hazeColors;
	CAShapeLayer *lineMask;
	CALayer *hazeMask;
	NSSize maskSize;
}
- (void)setOn:(BOOL)on;
@end

@implementation QiaoAgentGlow
static CAGradientLayer *qiaoRainbow(void) {
	CAGradientLayer *g = [CAGradientLayer layer];
	g.type = kCAGradientLayerConic;
	g.startPoint = CGPointMake(0.5, 0.5);
	g.endPoint = CGPointMake(0.5, 0);
	static const unsigned rgb[] = { 0xFF5F7E, 0xFF9F43, 0xFFD24A, 0x4ADE80, 0x38BDF8, 0x6366F1, 0xC084FC, 0xFF5F7E };
	NSMutableArray *colors = [NSMutableArray array];
	for (size_t i = 0; i < sizeof rgb / sizeof rgb[0]; i++) {
		NSColor *c = [NSColor colorWithSRGBRed:((rgb[i] >> 16) & 0xFF) / 255.0 green:((rgb[i] >> 8) & 0xFF) / 255.0 blue:(rgb[i] & 0xFF) / 255.0 alpha:1];
		[colors addObject:(id)c.CGColor];
	}
	g.colors = colors;
	return g;
}

// The inward falloff: opaque at the edge, fading to clear about 40 pt in.
// Drawn by casting the shadow of everything outside the rounded rect into it.
static CGImageRef qiaoGlowMask(NSSize size, CGFloat scale) {
	size_t w = (size_t)ceil(size.width * scale), hgt = (size_t)ceil(size.height * scale);
	if (w == 0 || hgt == 0) {
		return NULL;
	}
	CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
	CGContextRef cg = CGBitmapContextCreate(NULL, w, hgt, 8, 0, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
	CGColorSpaceRelease(space);
	if (cg == NULL) {
		return NULL;
	}
	CGContextScaleCTM(cg, scale, scale);
	CGRect inside = CGRectMake(0, 0, size.width, size.height);
	CGPathRef rounded = CGPathCreateWithRoundedRect(inside, qiaoGlowRadius, qiaoGlowRadius, NULL);
	CGContextAddPath(cg, rounded);
	CGContextClip(cg);
	// A ring outside the rounded rect; only its shadow lands inside the clip.
	CGMutablePathRef ring = CGPathCreateMutable();
	CGPathAddRect(ring, NULL, CGRectInset(inside, -120, -120));
	CGPathAddPath(ring, NULL, rounded);
	CGColorRef black = CGColorCreateGenericGray(0, 1);
	CGFloat blurs[] = { 6, 34 };
	CGFloat alphas[] = { 0.8, 0.45 };
	for (int k = 0; k < 2; k++) {
		CGContextSaveGState(cg);
		CGColorRef shade = CGColorCreateCopyWithAlpha(black, alphas[k]);
		CGContextSetShadowWithColor(cg, CGSizeZero, blurs[k] * scale, shade);
		CGColorRelease(shade);
		CGContextAddPath(cg, ring);
		CGContextEOFillPath(cg);
		CGContextRestoreGState(cg);
	}
	CGColorRelease(black);
	CGPathRelease(ring);
	CGPathRelease(rounded);
	CGImageRef image = CGBitmapContextCreateImage(cg);
	CGContextRelease(cg);
	return image;
}

- (instancetype)initWithFrame:(NSRect)frame {
	self = [super initWithFrame:frame];
	if (self == nil) {
		return nil;
	}
	self.wantsLayer = YES;
	self.layer.opacity = 0;
	self.layer.masksToBounds = YES;
	self.hidden = YES;

	haze = [[CALayer alloc] init];
	hazeColors = [qiaoRainbow() retain];
	[haze addSublayer:hazeColors];
	hazeMask = [[CALayer alloc] init];
	haze.mask = hazeMask;
	haze.opacity = 0.75;

	line = [[CALayer alloc] init];
	lineColors = [qiaoRainbow() retain];
	[line addSublayer:lineColors];
	lineMask = [[CAShapeLayer alloc] init];
	lineMask.fillColor = nil;
	lineMask.strokeColor = NSColor.blackColor.CGColor;
	lineMask.lineWidth = 1.5;
	line.mask = lineMask;
	line.opacity = 0.95;

	[self.layer addSublayer:haze];
	[self.layer addSublayer:line];
	return self;
}

- (void)dealloc {
	[line release];
	[haze release];
	[lineColors release];
	[hazeColors release];
	[lineMask release];
	[hazeMask release];
	[super dealloc];
}

- (NSView *)hitTest:(NSPoint)point {
	return nil;
}

- (void)setFrameSize:(NSSize)size {
	[super setFrameSize:size];
	self.needsLayout = YES;
}

- (void)layout {
	[super layout];
	[CATransaction begin];
	[CATransaction setDisableActions:YES];
	NSRect b = self.bounds;
	CGRect r = NSRectToCGRect(b);
	// The colours turn: a square big enough to cover the view at any angle.
	CGFloat side = hypot(NSWidth(b), NSHeight(b));
	for (CALayer *l in @[ line, haze ]) {
		l.frame = r;
	}
	for (CAGradientLayer *g in @[ lineColors, hazeColors ]) {
		g.bounds = CGRectMake(0, 0, side, side);
		g.position = CGPointMake(NSMidX(b), NSMidY(b));
	}
	lineMask.frame = r;
	CGPathRef edge = CGPathCreateWithRoundedRect(CGRectInset(r, 0.75, 0.75), qiaoGlowRadius - 0.75, qiaoGlowRadius - 0.75, NULL);
	lineMask.path = edge;
	CGPathRelease(edge);
	hazeMask.frame = r;
	if (!NSEqualSizes(maskSize, b.size) && !self.hidden) {
		maskSize = b.size;
		CGFloat scale = self.window.backingScaleFactor > 0 ? self.window.backingScaleFactor : 2;
		CGImageRef image = qiaoGlowMask(b.size, scale);
		hazeMask.contents = (id)image;
		if (image != NULL) {
			CGImageRelease(image);
		}
	}
	[CATransaction commit];
}

- (void)turn:(BOOL)on {
	for (CAGradientLayer *g in @[ lineColors, hazeColors ]) {
		if (!on) {
			[g removeAnimationForKey:@"turn"];
			continue;
		}
		if ([g animationForKey:@"turn"] != nil) {
			continue;
		}
		CABasicAnimation *spin = [CABasicAnimation animationWithKeyPath:@"transform.rotation.z"];
		spin.fromValue = @0;
		spin.toValue = @(-2 * M_PI);
		spin.duration = 6;
		spin.repeatCount = HUGE_VALF;
		[g addAnimation:spin forKey:@"turn"];
	}
}

- (void)setOn:(BOOL)on {
	BOOL still = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
	if (on) {
		self.hidden = NO;
		self.needsLayout = YES;
		[self layoutSubtreeIfNeeded];
		[self turn:!still];
	}
	[CATransaction begin];
	[CATransaction setCompletionBlock:^{
		if (self.layer.opacity == 0) {
			self.hidden = YES;
			[self turn:NO];
		}
	}];
	CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
	fade.fromValue = @(self.layer.presentationLayer != nil ? self.layer.presentationLayer.opacity : self.layer.opacity);
	fade.toValue = @(on ? 1 : 0);
	fade.duration = 0.5;
	fade.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
	self.layer.opacity = on ? 1 : 0;
	[self.layer addAnimation:fade forKey:@"fade"];
	[CATransaction commit];
}
@end

// The agent's pointer, drawn over the page where the virtual mouse is, so
// the user can follow what it does: an accent arrow with a white edge, and a
// ripple on each click. It never takes events. The arrow's tip is at the
// centre of the view, which leaves room for the ripple.
@interface QiaoAgentPointer : NSView
- (void)pulse;
@end

@implementation QiaoAgentPointer

static const CGFloat qiaoPointerSize = 48;

- (instancetype)initWithFrame:(NSRect)frame {
	self = [super initWithFrame:NSMakeRect(0, 0, qiaoPointerSize, qiaoPointerSize)];
	if (self != nil) {
		self.wantsLayer = YES;
		self.hidden = YES;
	}
	return self;
}

- (BOOL)isFlipped {
	return YES;
}

- (NSView *)hitTest:(NSPoint)point {
	return nil;
}

- (void)drawRect:(NSRect)dirty {
	CGFloat x = qiaoPointerSize / 2;
	CGFloat y = qiaoPointerSize / 2;
	NSBezierPath *arrow = [NSBezierPath bezierPath];
	[arrow moveToPoint:NSMakePoint(x, y)];
	[arrow lineToPoint:NSMakePoint(x, y + 17)];
	[arrow lineToPoint:NSMakePoint(x + 4.2, y + 13)];
	[arrow lineToPoint:NSMakePoint(x + 7.4, y + 19.6)];
	[arrow lineToPoint:NSMakePoint(x + 10.2, y + 18.4)];
	[arrow lineToPoint:NSMakePoint(x + 7, y + 11.8)];
	[arrow lineToPoint:NSMakePoint(x + 12.6, y + 11.8)];
	[arrow closePath];
	arrow.lineJoinStyle = NSLineJoinStyleRound;
	[NSGraphicsContext saveGraphicsState];
	NSShadow *shadow = [[[NSShadow alloc] init] autorelease];
	shadow.shadowColor = [[NSColor blackColor] colorWithAlphaComponent:0.3];
	shadow.shadowBlurRadius = 3;
	shadow.shadowOffset = NSMakeSize(0, -1);
	[shadow set];
	// Blue to violet, from the glowing frame the page draws while the agent works.
	NSGradient *fill = [[[NSGradient alloc] initWithStartingColor:qiaoAgentBlue() endingColor:qiaoAgentViolet()] autorelease];
	[fill drawInBezierPath:arrow angle:-60];
	[NSGraphicsContext restoreGraphicsState];
	[[NSColor whiteColor] setStroke];
	arrow.lineWidth = 1.5;
	[arrow stroke];
}

- (void)viewDidChangeEffectiveAppearance {
	[super viewDidChangeEffectiveAppearance];
	self.needsDisplay = YES;
}

- (void)pulse {
	CALayer *host = self.layer;
	if (host == nil) {
		return;
	}
	CAShapeLayer *ring = [CAShapeLayer layer];
	CGFloat c = qiaoPointerSize / 2;
	ring.frame = host.bounds;
	CGPathRef path = CGPathCreateWithEllipseInRect(CGRectMake(c - 18, c - 18, 36, 36), NULL);
	ring.path = path;
	CGPathRelease(path);
	ring.fillColor = [qiaoAgentViolet() colorWithAlphaComponent:0.3].CGColor;
	ring.strokeColor = qiaoAgentBlue().CGColor;
	ring.lineWidth = 1.5;
	ring.opacity = 0;
	[host insertSublayer:ring atIndex:0];
	CABasicAnimation *grow = [CABasicAnimation animationWithKeyPath:@"transform.scale"];
	grow.fromValue = @0.25;
	grow.toValue = @1.0;
	CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
	fade.fromValue = @0.9;
	fade.toValue = @0.0;
	CAAnimationGroup *group = [CAAnimationGroup animation];
	group.animations = @[ grow, fade ];
	group.duration = 0.45;
	group.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
	[ring addAnimation:group forKey:@"pulse"];
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
		[ring removeFromSuperlayer];
	});
}

@end

static NSMutableDictionary *qiaoBrowsers;
static void qiaoOcclusionDetection(WKWebView *view, BOOL on);

static NSArray *qiaoBrowserKeys(void) {
	return @[ @"URL", @"title", @"loading", @"canGoBack", @"canGoForward" ];
}

static WKWebView *qiaoBrowserHost(NSWindow *window) {
	if (window == nil || ![window respondsToSelector:@selector(webView)]) {
		return nil;
	}
	id view = [window valueForKey:@"webView"];
	return [view isKindOfClass:[WKWebView class]] ? view : nil;
}

// Links the system may open for a page: mail and phone. Anything else
// (file:, app links) would let a web page launch local files or apps.
static BOOL qiaoBrowserHandoffScheme(NSString *scheme) {
	NSString *s = scheme.lowercaseString;
	return [s isEqualToString:@"mailto"] || [s isEqualToString:@"tel"];
}

static NSString *qiaoBrowserKey(NSWindow *window, NSString *ident) {
	return [NSString stringWithFormat:@"%p|%@", window, ident];
}

static BOOL qiaoBrowserInlineScheme(NSString *scheme) {
	NSString *s = scheme.lowercaseString;
	return [s isEqualToString:@"http"] || [s isEqualToString:@"https"] ||
		[s isEqualToString:@"about"] || [s isEqualToString:@"data"] ||
		[s isEqualToString:@"blob"];
}

// A response the server wants saved, not shown (Content-Disposition:
// attachment), even when the view could show its type.
static BOOL qiaoBrowserIsAttachment(NSURLResponse *response) {
	if (![response isKindOfClass:[NSHTTPURLResponse class]]) {
		return NO;
	}
	NSString *cd = [(NSHTTPURLResponse *)response valueForHTTPHeaderField:@"Content-Disposition"];
	return cd != nil && [cd.lowercaseString hasPrefix:@"attachment"];
}

// Where a download lands: ~/Downloads/<name>, made unique the way a
// browser does ("a.zip", "a (1).zip", …). Slashes and leading dots in the
// suggested name are dropped so it cannot leave the folder.
static char qiaoDownloadDestKey;

static NSURL *qiaoBrowserDownloadDestination(NSString *suggested) {
	NSString *name = [suggested ?: @"" stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
	name = [name stringByReplacingOccurrencesOfString:@":" withString:@"_"];
	while ([name hasPrefix:@"."]) {
		name = [name substringFromIndex:1];
	}
	name = [name stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
	if (name.length == 0) {
		name = @"download";
	}
	NSFileManager *fm = [NSFileManager defaultManager];
	NSURL *dir = [[fm URLsForDirectory:NSDownloadsDirectory inDomains:NSUserDomainMask] firstObject];
	if (dir == nil) {
		dir = [NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES];
	}
	[fm createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];
	NSString *base = name.stringByDeletingPathExtension;
	NSString *ext = name.pathExtension;
	NSURL *dest = [dir URLByAppendingPathComponent:name];
	for (int i = 1; [fm fileExistsAtPath:dest.path] && i < 10000; i++) {
		NSString *n = [NSString stringWithFormat:@"%@ (%d)", base, i];
		if (ext.length > 0) {
			n = [n stringByAppendingPathExtension:ext];
		}
		dest = [dir URLByAppendingPathComponent:n];
	}
	return dest;
}

// Where the parking window sits: far off every screen.
static const NSPoint qiaoParkingOrigin = {-20000, -20000};
static void qiaoParkingPin(NSWindow *window);
static void qiaoParkingVacate(void);

// The parking window (see qiaoParking) never becomes key or main: the
// keyboard must not end up in a page nobody can see.
@interface QiaoParkingWindow : NSWindow
@end

@implementation QiaoParkingWindow
- (BOOL)canBecomeKeyWindow {
	return NO;
}
- (BOOL)canBecomeMainWindow {
	return NO;
}
// Titled windows get pulled back onto a screen (when displays change, for
// one); this one stays where it was put, off every screen.
- (NSRect)constrainFrameRect:(NSRect)frameRect toScreen:(NSScreen *)screen {
	return frameRect;
}
// constrainFrameRect is not the only way back: after the Mac wakes from the
// lock screen the window turned up at the top-left of the display as an
// empty white window (2026-11-09). Every frame change keeps the size but not
// the origin; qiaoParkingPin catches moves made around these.
- (void)setFrame:(NSRect)frameRect display:(BOOL)flag {
	frameRect.origin = qiaoParkingOrigin;
	[super setFrame:frameRect display:flag];
}
- (void)setFrame:(NSRect)frameRect display:(BOOL)flag animate:(BOOL)animate {
	frameRect.origin = qiaoParkingOrigin;
	[super setFrame:frameRect display:flag animate:NO];
}
- (void)setFrameOrigin:(NSPoint)point {
	[super setFrameOrigin:qiaoParkingOrigin];
}
- (void)setFrameTopLeftPoint:(NSPoint)point {
	[super setFrameOrigin:qiaoParkingOrigin];
}
@end

// A page's sized window.open (window.open(url, name, "width=…,height=…")):
// the sign-in popups of "Continue with Google / WeChat / Feishu". The page
// talks to it through window.opener and postMessage, and those live only on
// a web view WebKit makes from the configuration it hands the UI delegate
// (createWebViewWithConfiguration). A Browser tab is a fresh web view of its
// own, so a popup opened as a tab loses its opener: Google's GSI page then
// stays blank and the sign-in never reaches the page (2026-11-09, Pixabay).
// So these open in a small window of their own, the way Safari opens them,
// and close when the page calls window.close().
@interface QiaoBrowserPopup : NSObject <WKUIDelegate, WKNavigationDelegate, NSWindowDelegate> {
@public
	NSWindow *window;
	WKWebView *view;
}
+ (WKWebView *)openWithConfiguration:(WKWebViewConfiguration *)configuration features:(WKWindowFeatures *)features over:(NSWindow *)parent;
@end

// The open popups (each keeps itself alive until its window closes).
static NSMutableArray *qiaoBrowserPopups;

// A window.open with a width or a height is a popup (sign-in, payment);
// without, it is a link to read in a new tab.
static BOOL qiaoBrowserIsPopup(WKWindowFeatures *features) {
	return features.width != nil || features.height != nil;
}

@implementation QiaoBrowserPopup

+ (WKWebView *)openWithConfiguration:(WKWebViewConfiguration *)configuration features:(WKWindowFeatures *)features over:(NSWindow *)parent {
	CGFloat w = features.width != nil ? MAX(320, MIN(features.width.doubleValue, 1200)) : 500;
	CGFloat h = features.height != nil ? MAX(320, MIN(features.height.doubleValue, 900)) : 640;
	QiaoBrowserPopup *popup = [[[QiaoBrowserPopup alloc] init] autorelease];
	popup->window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, w, h) styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO];
	popup->window.releasedWhenClosed = NO;
	popup->window.delegate = popup;
	popup->window.title = @"";
	// Must be the configuration WebKit gave: that is what ties the popup to its opener.
	popup->view = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, w, h) configuration:configuration];
	popup->view.UIDelegate = popup;
	popup->view.navigationDelegate = popup;
	popup->view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
	[popup->view addObserver:popup forKeyPath:@"title" options:0 context:NULL];
	popup->window.contentView = popup->view;
	// Centred over the Qiao window it came from (a tab out of sight sits in the
	// off-screen parking window: then over the window in front).
	if (parent == nil || [parent isKindOfClass:[QiaoParkingWindow class]]) {
		parent = NSApp.mainWindow ?: NSApp.keyWindow;
	}
	NSRect over = parent != nil ? parent.frame : NSScreen.mainScreen.visibleFrame;
	[popup->window setFrameTopLeftPoint:NSMakePoint(NSMidX(over) - w / 2, NSMidY(over) + h / 2 + 20)];
	if (qiaoBrowserPopups == nil) {
		qiaoBrowserPopups = [[NSMutableArray alloc] init];
	}
	[qiaoBrowserPopups addObject:popup];
	[popup->window makeKeyAndOrderFront:nil];
	return popup->view;
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
	window.title = view.title.length > 0 ? view.title : (view.URL.host ?: @"");
}

// The page closed itself (window.close(), as sign-in popups do once they have answered).
- (void)webViewDidClose:(WKWebView *)webView {
	[window close];
}

// A popup of the popup: another window, keeping its own opener too.
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
	if (qiaoBrowserIsPopup(features)) {
		return [QiaoBrowserPopup openWithConfiguration:configuration features:features over:window];
	}
	if (action.request.URL != nil) {
		[webView loadRequest:action.request];
	}
	return nil;
}

- (void)windowWillClose:(NSNotification *)notification {
	[view removeObserver:self forKeyPath:@"title"];
	[view stopLoading];
	view.UIDelegate = nil;
	view.navigationDelegate = nil;
	window.delegate = nil;
	[[self retain] autorelease];
	[qiaoBrowserPopups removeObject:self];
}

- (void)dealloc {
	[view release];
	[window release];
	[super dealloc];
}

@end

// Some sites set a cookie whose name is not ASCII (i厦门's WAF sends
// `ixm-网站`). WebKit keeps it but sends the name back re-encoded, and that WAF
// answers every later request with its error page, so the site opens once
// per profile and then only shows "哎呀迷路了". Without the cookie each request
// looks like a first visit, which such sites accept, so these cookies are
// dropped as soon as they are stored. Cookie names are ASCII tokens by RFC
// 6265; no site can rely on WebKit returning such a name intact.
@interface QiaoCookieScrubber : NSObject <WKHTTPCookieStoreObserver>
@end

@implementation QiaoCookieScrubber

+ (void)scrub:(WKHTTPCookieStore *)store {
	[store getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
		for (NSHTTPCookie *cookie in cookies) {
			if ([cookie.name canBeConvertedToEncoding:NSASCIIStringEncoding]) {
				continue;
			}
			[store deleteCookie:cookie completionHandler:nil];
		}
	}];
}

- (void)cookiesDidChangeInCookieStore:(WKHTTPCookieStore *)cookieStore {
	[QiaoCookieScrubber scrub:cookieStore];
}

@end

// Watches each profile's cookie store once, and clears what an earlier run
// already stored. Main thread only, like makeView.
static void qiaoBrowserWatchCookies(NSString *key, WKWebsiteDataStore *store) {
	static QiaoCookieScrubber *scrubber;
	static NSMutableDictionary<NSString *, WKWebsiteDataStore *> *watched;
	if (scrubber == nil) {
		scrubber = [[QiaoCookieScrubber alloc] init];
		watched = [[NSMutableDictionary alloc] init];
	}
	if (watched[key] != nil) {
		return;
	}
	watched[key] = store;
	[store.httpCookieStore addObserver:scrubber];
	[QiaoCookieScrubber scrub:store.httpCookieStore];
}

@implementation QiaoFrameSink
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
	if ([message.name isEqualToString:@"qiaoFocus"]) {
		[browser noteFocus:message];
	} else {
		[browser noteFrame:message];
	}
}
@end

API_AVAILABLE(macos(11.0))
static WKContentWorld *qiaoAgentWorld(void);

// Runs in every frame, in the agent's content world (page scripts cannot reach
// it or post as it): a frame whose document the top page cannot read reports
// itself, and again when it goes away, so the agent script can be run inside it
// (op evalFrame). A sign-in form from another site sits in such a frame: Apple's
// on App Store Connect (browserhub frames.go).
static NSString *const qiaoFrameScript = @"(() => {"
	"if (window === window.top) return;"
	"try { void window.top.document.title; return; } catch (e) {}"
	"const id = Math.random().toString(36).slice(2) + Date.now().toString(36);"
	"const post = (gone) => { try { window.webkit.messageHandlers.qiaoFrame.postMessage({ id, href: location.href, gone }); } catch (e) {} };"
	"post(false);"
	"addEventListener('pagehide', () => post(true));"
	"})();";

// Also in every frame and the agent's world: whether a text field has the focus, said when it
// changes, for a paired device working the tab from afar (§27): its keyboard follows (browserhub
// remote.go pageEditing). Replaced the per-frame scan of every text field (2026-12-07), which never
// saw fields in cross-origin frames. Each frame says {id, on, click}; the shell keeps one word per
// frame (noteFocus). Only the page's own focus moves and clicks count, never the window's: the page
// losing the keyboard (the user switching apps, Qiao lending the focus back after typing) keeps its
// focused field, and the device's keyboard must stay up then. document.hasFocus() is not used: it is
// false whenever the window is not key, which is how Qiao runs while a phone works the tab.
static NSString *const qiaoFocusScript = @"(() => {"
	"const noText = new Set(['button','submit','reset','checkbox','radio','file','image','range','color','hidden']);"
	"const editable = (el) => !!el && !el.disabled && !el.readOnly && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !noText.has((el.type || 'text').toLowerCase())) || !!el.isContentEditable);"
	"const deep = () => { let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement; return el; };"
	"const id = Math.random().toString(36).slice(2);"
	"let last = null;"
	"const say = (on, click) => { last = on; try { window.webkit.messageHandlers.qiaoFocus.postMessage({ id, on, click }); } catch (e) {} };"
	// A field taking the focus is always said (the shell may have cleared this frame since). The focus
	// inside a child frame: that frame speaks. A click here on something that is not a field: the
	// focus is in this document now, not in a field (the shell clears every frame).
	"const post = (why) => {"
	"  const el = deep();"
	"  if (el && (el.tagName === 'IFRAME' || el.tagName === 'FRAME')) { last = null; return; }"
	"  const on = editable(el);"
	"  if (on) { if (why !== 'out') say(true, false); return; }"
	"  if (why === 'click') { say(false, true); return; }"
	"  if (last !== false) say(false, false);"
	"};"
	"addEventListener('focusin', () => post('in'), true);"
	"addEventListener('focusout', () => setTimeout(() => post('out'), 0), true);"
	"addEventListener('pointerdown', () => setTimeout(() => post('click'), 0), true);"
	"addEventListener('pagehide', () => { if (last) say(false, false); });"
	"})();";

@implementation QiaoBrowser

// Profiles: each one is a persistent WKWebsiteDataStore of its own (macOS
// 14+), so its sign-ins survive restarts (the shell clears the default
// store's cookies at launch, cookies.go) and two profiles can be signed in
// to different accounts of the same site side by side. Before macOS 14 every
// tab uses the default store.
// Returns int, not BOOL: BOOL is bool on arm64 but signed char on amd64, and
// cgo needs one Go type for both builds.
int qiaoBrowserProfilesSupported(void) {
	if (@available(macOS 14.0, *)) {
		return 1;
	}
	return 0;
}

// The end of Safari's user agent for this Mac: "Version/<Safari's own
// version> Safari/605.1.15". The engine is this Mac's WebKit, so claiming
// any other version (or Chrome) would contradict what the page can detect
// (features, TLS and HTTP/2 fingerprints of Apple's network stack).
static NSString *qiaoSafariToken(void) {
	static NSString *token;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		NSString *version = nil;
		for (NSString *path in @[ @"/Applications/Safari.app", @"/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app" ]) {
			version = [NSBundle bundleWithPath:path].infoDictionary[@"CFBundleShortVersionString"];
			if (version.length > 0) {
				break;
			}
		}
		if (version.length == 0) {
			version = @"17.0";
		}
		token = [[NSString stringWithFormat:@"Version/%@ Safari/605.1.15", version] retain];
	});
	return token;
}

// Run at document start in every frame of every view (browser_scrollbar.js),
// handed over once by Go at init.
static NSString *qiaoBrowserPageScript;

void qiaoBrowserSetPageScript(const char *source) {
	NSString *next = [[NSString alloc] initWithUTF8String:source];
	dispatch_async(dispatch_get_main_queue(), ^{
		[qiaoBrowserPageScript release];
		qiaoBrowserPageScript = next;
	});
}

static WKWebsiteDataStore *qiaoBrowserStore(NSString *profile) {
	if (@available(macOS 14.0, *)) {
		NSUUID *uuid = profile.length > 0 ? [[[NSUUID alloc] initWithUUIDString:profile] autorelease] : nil;
		if (uuid != nil) {
			WKWebsiteDataStore *store = [WKWebsiteDataStore dataStoreForIdentifier:uuid];
			qiaoBrowserWatchCookies(uuid.UUIDString, store);
			return store;
		}
	}
	WKWebsiteDataStore *store = [WKWebsiteDataStore defaultDataStore];
	qiaoBrowserWatchCookies(@"", store);
	return store;
}

- (instancetype)initWithID:(NSString *)theID host:(WKWebView *)theHost profile:(NSString *)theProfile {
	self = [super init];
	if (self == nil) {
		return nil;
	}
	ident = [theID copy];
	host = [theHost retain];
	profile = [theProfile copy];
	[self makeView];
	return self;
}

// A fresh web view on this browser's profile, hidden, not yet placed.
- (void)makeView {
	WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
	config.websiteDataStore = qiaoBrowserStore(profile);
	if (qiaoBrowserPageScript != nil) {
		WKUserScript *script = [[[WKUserScript alloc] initWithSource:qiaoBrowserPageScript injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:NO] autorelease];
		[config.userContentController addUserScript:script];
	}
	if (@available(macOS 11.0, *)) {
		WKUserScript *frames = [[[WKUserScript alloc] initWithSource:qiaoFrameScript injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:NO inContentWorld:qiaoAgentWorld()] autorelease];
		[config.userContentController addUserScript:frames];
		if (frameSink == nil) {
			frameSink = [[QiaoFrameSink alloc] init];
			frameSink->browser = self;
		}
		[config.userContentController addScriptMessageHandler:frameSink contentWorld:qiaoAgentWorld() name:@"qiaoFrame"];
		WKUserScript *focus = [[[WKUserScript alloc] initWithSource:qiaoFocusScript injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:NO inContentWorld:qiaoAgentWorld()] autorelease];
		[config.userContentController addUserScript:focus];
		[config.userContentController addScriptMessageHandler:frameSink contentWorld:qiaoAgentWorld() name:@"qiaoFocus"];
	}
	// WKWebView's default user agent has no Safari token, and some sites serve
	// it a reduced page; with it the tab reads as this Mac's own Safari.
	config.applicationNameForUserAgent = qiaoSafariToken();
	view = [[QiaoBrowserWebView alloc] initWithFrame:NSZeroRect configuration:config];
	[config release];
	view.navigationDelegate = self;
	view.UIDelegate = self;
	view.allowsBackForwardNavigationGestures = YES;
	view.allowsMagnification = YES;
	if (@available(macOS 13.3, *)) {
		view.inspectable = YES;
	}
	view.hidden = YES;
	view->owner = self;
	// Rounded corners, matching the glow's edge.
	view.wantsLayer = YES;
	view.layer.cornerRadius = qiaoGlowRadius;
	view.layer.masksToBounds = YES;
	glow = [[QiaoAgentGlow alloc] initWithFrame:view.bounds];
	glow.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
	[view addSubview:glow];
	if (agentActive && !takenOver) {
		[glow setOn:YES];
	}
	cursor = [[QiaoAgentPointer alloc] initWithFrame:NSZeroRect];
	[view addSubview:cursor positioned:NSWindowAbove relativeTo:glow];
	for (NSString *key in qiaoBrowserKeys()) {
		[view addObserver:self forKeyPath:key options:0 context:NULL];
	}
	hasPointer = NO;
}

// Moves the tab to another profile: a new web view on that store, in the
// same place, reopening the page it was on (now with that profile's
// sign-ins).
- (void)useProfile:(NSString *)next {
	if ([next isEqualToString:profile]) {
		return;
	}
	NSString *url = [[view.URL.absoluteString copy] autorelease];
	NSRect frame = view.frame;
	BOOL hidden = view.hidden;
	NSView *parent = view.superview;
	[self teardown];
	[view release];
	[cursor release];
	[glow release];
	[profile release];
	profile = [next copy];
	[self makeView];
	view.frame = frame;
	if (parent != nil) {
		[parent addSubview:view positioned:NSWindowAbove relativeTo:host];
	}
	view.hidden = hidden;
	[self applyClip];
	if (url.length > 0 && ![url isEqualToString:@"about:blank"]) {
		[self load:url];
	}
	[self emit:nil];
}

- (void)dealloc {
	[self answerRemoteChooser:nil];
	if (frameSink != nil) {
		frameSink->browser = nil;
		[frameSink release];
	}
	[agentFrames release];
	[editingFrames release];
	[injectedKeys release];
	[heldKeys release];
	[loadError release];
	[remoteBy release];
	[remoteSizeBy release];
	[dim release];
	[holes release];
	[holeRects release];
	[clipDim release];
	[lentFrom release];
	[pendingFiles release];
	[cursor release];
	[glow release];
	[profile release];
	[ident release];
	[view release];
	[host release];
	[super dealloc];
}

- (void)teardown {
	for (NSString *key in qiaoBrowserKeys()) {
		[view removeObserver:self forKeyPath:key];
	}
	if (@available(macOS 11.0, *)) {
		[view.configuration.userContentController removeScriptMessageHandlerForName:@"qiaoFrame" contentWorld:qiaoAgentWorld()];
		[view.configuration.userContentController removeScriptMessageHandlerForName:@"qiaoFocus" contentWorld:qiaoAgentWorld()];
	}
	[agentFrames removeAllObjects];
	[editingFrames removeAllObjects];
	[view stopLoading];
	view.navigationDelegate = nil;
	view.UIDelegate = nil;
	[view removeFromSuperview];
	if (parked) {
		parked = NO;
		qiaoParkingVacate();
	}
}

// x/y/w/h are CSS pixels from the top-left of the harness page.
- (void)placeX:(CGFloat)x y:(CGFloat)y w:(CGFloat)w h:(CGFloat)h {
	NSView *parent = host.superview;
	if (parent == nil) {
		return;
	}
	tabX = x;
	tabY = y;
	tabW = w;
	tabH = h;
	onTab = YES;
	if (remoteAway) {
		// A device holds it at its own size: the tab only notes where it is.
		return;
	}
	if (parked) {
		qiaoOcclusionDetection(view, YES);
		qiaoParkingVacate();
	}
	parked = NO;
	if (view.superview != parent) {
		[view removeFromSuperview];
		[parent addSubview:view positioned:NSWindowAbove relativeTo:host];
	}
	view.frame = [host convertRect:[self hostRectX:x y:y w:w h:h] toView:parent];
	view.hidden = NO;
	[self showGlow];
	[self fitLayout];
	[self applyClip];
}

// A rectangle in harness CSS pixels from the top-left, in the host web
// view's own coordinates.
- (NSRect)hostRectX:(CGFloat)x y:(CGFloat)y w:(CGFloat)w h:(CGFloat)h {
	CGFloat scale = host.magnification;
	if (@available(macOS 11.0, *)) {
		scale *= host.pageZoom;
	}
	x *= scale;
	y *= scale;
	w *= scale;
	h *= scale;
	return NSMakeRect(x, host.isFlipped ? y : NSHeight(host.bounds) - y - h, w, h);
}

- (void)undim {
	[dim removeFromSuperview];
}

// Lays the dialog mask's colour over the page (under the glow and the
// virtual pointer would be nicer, but they are off while a dialog is up).
- (void)dimWith:(NSColor *)mask {
	if (dim == nil) {
		dim = [[NSView alloc] initWithFrame:view.bounds];
		dim.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
		dim.wantsLayer = YES;
	}
	dim.frame = view.bounds;
	dim.layer.backgroundColor = mask.CGColor;
	if (dim.superview != view) {
		[view addSubview:dim positioned:NSWindowAbove relativeTo:nil];
	}
}

// The harness overlays over the tab now (seq orders clips that may arrive
// out of order).
- (void)clipHoles:(NSArray *)next dim:(NSColor *)mask seq:(long long)seq {
	if (seq < clipSeq) {
		return;
	}
	clipSeq = seq;
	[holes release];
	holes = [next copy];
	[clipDim release];
	clipDim = [mask retain];
	[self applyClip];
}

// Cuts the overlays out of the page with a layer mask (the dim, the glow and
// the pointer are subviews, so they are cut too) and lays the mask colour
// over the rest. Off the tab (parked, put away) nothing is cut.
- (void)applyClip {
	// rects: the cut-outs clipped to the view, for hitTest; whole: each one
	// unclipped with its corner radius, for the mask (an overlay that runs
	// past the view's edge keeps square edges there, not a rounded notch).
	NSMutableArray *rects = [NSMutableArray array];
	NSMutableArray *whole = [NSMutableArray array];
	if (onTab && view.superview != nil) {
		NSRect bounds = view.bounds;
		for (NSArray *hole in holes) {
			NSRect inHost = [self hostRectX:[hole[0] doubleValue] y:[hole[1] doubleValue] w:[hole[2] doubleValue] h:[hole[3] doubleValue]];
			NSRect full = [view convertRect:inHost fromView:host];
			NSRect r = NSIntersectionRect(full, bounds);
			if (NSIsEmptyRect(r)) {
				continue;
			}
			[rects addObject:[NSValue valueWithRect:r]];
			[whole addObject:@[ [NSValue valueWithRect:full], hole[4] ]];
		}
	}
	[CATransaction begin];
	[CATransaction setDisableActions:YES];
	if (rects.count == 0) {
		view.layer.mask = nil;
	} else {
		CGFloat scale = host.magnification;
		if (@available(macOS 11.0, *)) {
			scale *= host.pageZoom;
		}
		CGMutablePathRef path = CGPathCreateMutable();
		NSRect all = [view convertRectToLayer:view.bounds];
		CGPathAddRect(path, NULL, NSRectToCGRect(all));
		// Even-odd: inside the view a cut-out is filled twice (hidden); the
		// part of it past the view's edge once, but nothing shows there.
		for (NSArray *cut in whole) {
			NSRect r = [view convertRectToLayer:[cut[0] rectValue]];
			CGFloat radius = MIN([cut[1] doubleValue] * scale, MIN(NSWidth(r), NSHeight(r)) / 2);
			CGPathAddRoundedRect(path, NULL, NSRectToCGRect(r), radius, radius);
		}
		CAShapeLayer *mask = [CAShapeLayer layer];
		mask.frame = view.layer.bounds;
		mask.fillRule = kCAFillRuleEvenOdd;
		mask.path = path;
		CGPathRelease(path);
		view.layer.mask = mask;
	}
	[CATransaction commit];
	[holeRects release];
	holeRects = [rects copy];
	if (onTab && clipDim != nil) {
		[self dimWith:clipDim];
	} else {
		[self undim];
	}
}

- (void)load:(NSString *)url {
	NSURL *u = [NSURL URLWithString:url];
	if (u != nil) {
		[view loadRequest:[NSURLRequest requestWithURL:u]];
	}
}

// A JPEG of the visible page with marks drawn on it: each {ref, x, y, w, h}
// (viewport CSS pixels) boxed and labelled with its ref, so a model looking
// at the picture can act by ref. done gets the JPEG (base64), its pixel
// size, the view's width in CSS pixels and how many marks were drawn.
- (void)snapshotMarked:(NSArray *)marks done:(void (^)(NSString *base64, NSInteger width, NSInteger height, CGFloat viewWidth, NSInteger marked))done {
	[self snapshotMarked:marks sharp:NO done:done];
}

// sharp: at least 2× pixels (a device watching from afar, §27; user 12-11
// 「很糊」): a page parked in the 1× parking window would come out at 1×.
- (void)snapshotMarked:(NSArray *)marks sharp:(BOOL)sharp done:(void (^)(NSString *base64, NSInteger width, NSInteger height, CGFloat viewWidth, NSInteger marked))done {
	NSSize size = [self cssSize];
	void (^finish)(NSString *, NSInteger, NSInteger, CGFloat, NSInteger) = [done copy];
	WKSnapshotConfiguration *config = [[[WKSnapshotConfiguration alloc] init] autorelease];
	CGFloat backing = view.window.backingScaleFactor > 0 ? view.window.backingScaleFactor : 1;
	if (sharp && backing < 2 && NSWidth(view.bounds) >= 1) {
		config.snapshotWidth = @(NSWidth(view.bounds) * 2 / backing);
	}
	[view takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
		CGImageRef cg = image == nil ? NULL : [image CGImageForProposedRect:NULL context:nil hints:nil];
		if (cg == NULL || size.width < 1) {
			finish(nil, 0, 0, 0, 0);
			[finish release];
			return;
		}
		size_t w = CGImageGetWidth(cg);
		size_t h = CGImageGetHeight(cg);
		CGFloat k = (CGFloat)w / size.width;
		CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
		CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, 0, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
		CGColorSpaceRelease(space);
		if (ctx == NULL) {
			finish(nil, 0, 0, 0, 0);
			[finish release];
			return;
		}
		CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), cg);
		NSGraphicsContext *gc = [NSGraphicsContext graphicsContextWithCGContext:ctx flipped:NO];
		[NSGraphicsContext saveGraphicsState];
		[NSGraphicsContext setCurrentContext:gc];
		// Draw in CSS pixels from the top-left.
		CGContextTranslateCTM(ctx, 0, h);
		CGContextScaleCTM(ctx, k, -k);
		NSColor *ink = [NSColor colorWithSRGBRed:0.93 green:0.16 blue:0.36 alpha:1];
		NSDictionary *font = @{ NSFontAttributeName: [NSFont boldSystemFontOfSize:11], NSForegroundColorAttributeName: [NSColor whiteColor] };
		NSInteger marked = 0;
		for (NSDictionary *m in marks) {
			if (![m isKindOfClass:[NSDictionary class]] || ![m[@"ref"] isKindOfClass:[NSString class]]) {
				continue;
			}
			NSRect box = NSMakeRect([m[@"x"] doubleValue], [m[@"y"] doubleValue], [m[@"w"] doubleValue], [m[@"h"] doubleValue]);
			[[ink colorWithAlphaComponent:0.9] setStroke];
			NSBezierPath *frame = [NSBezierPath bezierPathWithRect:NSInsetRect(box, 0.5, 0.5)];
			frame.lineWidth = 1.5;
			[frame stroke];
			NSString *label = m[@"ref"];
			NSSize ts = [label sizeWithAttributes:font];
			NSRect tag = NSMakeRect(NSMinX(box), MAX(0, NSMinY(box) - ts.height - 2), ts.width + 6, ts.height + 2);
			[ink setFill];
			NSRectFill(tag);
			// Text draws upright only in an unflipped space: undo the flip
			// around the label.
			CGContextSaveGState(ctx);
			CGContextTranslateCTM(ctx, NSMinX(tag) + 3, NSMaxY(tag) - 1);
			CGContextScaleCTM(ctx, 1, -1);
			[label drawAtPoint:NSMakePoint(0, 0) withAttributes:font];
			CGContextRestoreGState(ctx);
			marked++;
		}
		[NSGraphicsContext restoreGraphicsState];
		CGImageRef out = CGBitmapContextCreateImage(ctx);
		CGContextRelease(ctx);
		NSBitmapImageRep *rep = [[[NSBitmapImageRep alloc] initWithCGImage:out] autorelease];
		CGImageRelease(out);
		NSData *jpeg = [rep representationUsingType:NSBitmapImageFileTypeJPEG properties:@{ NSImageCompressionFactor: @0.8 }];
		finish(jpeg == nil ? nil : [jpeg base64EncodedStringWithOptions:0], (NSInteger)w, (NSInteger)h, size.width, marked);
		[finish release];
	}];
}

// A JPEG of the visible page, base64, with its pixel size; nil on failure.
- (void)snapshot:(void (^)(NSString *base64, NSInteger width, NSInteger height))done {
	WKSnapshotConfiguration *config = [[[WKSnapshotConfiguration alloc] init] autorelease];
	if (@available(macOS 10.15, *)) {
		config.afterScreenUpdates = NO;
	}
	void (^finish)(NSString *, NSInteger, NSInteger) = [done copy];
	[view takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
		CGImageRef cg = image == nil ? NULL : [image CGImageForProposedRect:NULL context:nil hints:nil];
		if (cg == NULL) {
			finish(nil, 0, 0);
			[finish release];
			return;
		}
		NSBitmapImageRep *rep = [[[NSBitmapImageRep alloc] initWithCGImage:cg] autorelease];
		NSData *jpeg = [rep representationUsingType:NSBitmapImageFileTypeJPEG properties:@{ NSImageCompressionFactor: @0.85 }];
		finish(jpeg == nil ? nil : [jpeg base64EncodedStringWithOptions:0], (NSInteger)CGImageGetWidth(cg), (NSInteger)CGImageGetHeight(cg));
		[finish release];
	}];
}

// Reads the text on the visible page off a screenshot (Vision, on the Mac,
// Chinese and English): [{text, x, y, w, h, confidence}] in CSS pixels from
// the view's top-left, for the parts the DOM cannot read (canvas,
// cross-origin frames, drawn interfaces). done runs on a background queue.
- (void)recognize:(void (^)(NSArray *boxes, NSString *failure))done {
	NSSize size = [self cssSize];
	void (^finish)(NSArray *, NSString *) = [done copy];
	WKSnapshotConfiguration *config = [[[WKSnapshotConfiguration alloc] init] autorelease];
	[view takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
		CGImageRef cg = image == nil ? NULL : [image CGImageForProposedRect:NULL context:nil hints:nil];
		if (cg == NULL || size.width < 1 || size.height < 1) {
			finish(nil, @"截图失败（标签可能不在屏幕上）");
			[finish release];
			return;
		}
		CGImageRetain(cg);
		dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
			@autoreleasepool {
				VNRecognizeTextRequest *request = [[[VNRecognizeTextRequest alloc] init] autorelease];
				request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
				request.usesLanguageCorrection = YES;
				NSError *err = nil;
				NSArray *supported = [request supportedRecognitionLanguagesAndReturnError:&err] ?: @[];
				NSMutableArray *langs = [NSMutableArray array];
				for (NSString *lang in @[ @"zh-Hans", @"en-US" ]) {
					if ([supported containsObject:lang]) {
						[langs addObject:lang];
					}
				}
				if (langs.count > 0) {
					request.recognitionLanguages = langs;
				}
				VNImageRequestHandler *handler = [[[VNImageRequestHandler alloc] initWithCGImage:cg options:@{}] autorelease];
				BOOL ran = [handler performRequests:@[ request ] error:&err];
				NSMutableArray *boxes = [NSMutableArray array];
				if (ran) {
					for (VNRecognizedTextObservation *o in request.results) {
						VNRecognizedText *top = [o topCandidates:1].firstObject;
						if (top == nil || top.string.length == 0) {
							continue;
						}
						CGRect bb = o.boundingBox;
						[boxes addObject:@{
							@"text": top.string,
							@"x": @(bb.origin.x * size.width),
							@"y": @((1 - bb.origin.y - bb.size.height) * size.height),
							@"w": @(bb.size.width * size.width),
							@"h": @(bb.size.height * size.height),
							@"confidence": @(top.confidence),
						}];
					}
				}
				CGImageRelease(cg);
				finish(ran ? boxes : nil, ran ? nil : (err.localizedDescription ?: @"文字识别失败"));
				[finish release];
			}
		});
	}];
}

// Sends a JPEG of the visible page as {snapshot: "data:image/jpeg;base64,…"}
// ("" when it fails); with mask, first lays that colour over the page (the
// snapshot is of the web content alone, so it stays undimmed). The tab draws it in the viewport while a menu or
// dialog of the harness page covers the view, then asks to hide the view.
- (void)freeze:(NSColor *)mask {
	if (mask != nil) {
		// The dialog's mask is already on screen; darken the live page with
		// it now rather than when the picture takes over.
		[self dimWith:mask];
	}
	[self snapshot:^(NSString *base64, NSInteger width, NSInteger height) {
		NSString *url = base64 == nil ? @"" : [@"data:image/jpeg;base64," stringByAppendingString:base64];
		[self emit:@{ @"snapshot": url }];
	}];
}

#pragma mark Virtual input
//
// The agent's mouse and keyboard: NSEvents handed straight to this web view
// (mouseDown:, keyDown:, insertText:…), not posted to the system or sent
// through the window. WebKit turns them into the same trusted DOM events a
// real user makes (isTrusted, pointer and key sequences), while the user's
// cursor, keyboard focus and frontmost window stay untouched, also when Qiao
// is in the background or the tab is off screen. Careful steps add a curved,
// jittered pointer path and per-key typing with uneven delays, for sites
// that score how input looks.

static double qiaoRand(double lo, double hi) {
	return lo + (hi - lo) * ((double)arc4random_uniform(1000001) / 1000000.0);
}

static void qiaoAfter(double seconds, dispatch_block_t block) {
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), dispatch_get_main_queue(), block);
}

// Why input cannot be delivered now, or nil.
- (NSString *)inputBlocked {
	if (view.window == nil) {
		return @"no-window";
	}
	if (view.magnification != 1.0) {
		return @"zoomed";
	}
	return nil;
}

// Bot pages (bot-…, bg-…) lay out at a fixed desktop width and are scaled
// down to the view (pageZoom, as the browser's zoom out; Bot spec §27), so a
// wide site is whole in the Bot's popover and on the phone. Agent coordinates
// are the page's CSS pixels; view points are CSS × zoom.
- (CGFloat)zoomFactor {
	if (@available(macOS 11.0, *)) {
		CGFloat z = view.pageZoom;
		return z > 0 ? z : 1;
	}
	return 1;
}

- (NSRect)cssBounds {
	CGFloat z = [self zoomFactor];
	NSRect b = view.bounds;
	return NSMakeRect(0, 0, NSWidth(b) / z, NSHeight(b) / z);
}

- (NSSize)cssSize {
	return [self cssBounds].size;
}

- (void)fitLayout {
	if (remoteSized) {
		// At a device's size: its own zoom (1 unless it pinched out).
		if (@available(macOS 11.0, *)) {
			CGFloat z = remoteZoom > 0 ? remoteZoom : 1.0;
			if (fabs(view.pageZoom - z) > 0.002) {
				view.pageZoom = z;
			}
		}
		return;
	}
	if (![ident hasPrefix:@"bot-"] && ![ident hasPrefix:@"bg-"]) {
		if (@available(macOS 11.0, *)) {
			// Back from a device's zoom: a sidebar page is at 1.
			if (fabs(view.pageZoom - 1.0) > 0.002) {
				view.pageZoom = 1.0;
			}
		}
		return;
	}
	if (@available(macOS 11.0, *)) {
		CGFloat w = NSWidth(view.frame);
		if (w < 1) {
			return;
		}
		// At a device's size the page lays out at that size itself (user 12-11:
		// the phone's layout, not a shrunk desktop one).
		CGFloat z = MIN(1.0, w / qiaoBotLayoutWidth);
		if (fabs(view.pageZoom - z) > 0.002) {
			view.pageZoom = z;
		}
	}
}

- (NSPoint)windowPoint:(NSPoint)p {
	NSPoint inView = NSMakePoint(p.x * [self zoomFactor], view.isFlipped ? p.y * [self zoomFactor] : NSHeight(view.bounds) - p.y * [self zoomFactor]);
	return [view convertPoint:inView toView:nil];
}

// Puts the drawn pointer's tip at p (CSS pixels from the view's top-left).
- (void)showPointerAt:(NSPoint)p animated:(BOOL)animated {
	NSPoint inView = NSMakePoint(p.x * [self zoomFactor], view.isFlipped ? p.y * [self zoomFactor] : NSHeight(view.bounds) - p.y * [self zoomFactor]);
	NSPoint origin = NSMakePoint(round(inView.x - qiaoPointerSize / 2), round(inView.y - qiaoPointerSize / 2));
	cursor.hidden = takenOver;
	if (animated) {
		[NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
			ctx.duration = 0.22;
			ctx.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
			[[cursor animator] setFrameOrigin:origin];
		} completionHandler:nil];
	} else {
		[cursor setFrameOrigin:origin];
	}
}

// A mouse event at p (view coordinates), stamped now, or nil once the view
// has left its window.
- (NSEvent *)mouse:(NSEventType)type at:(NSPoint)p clicks:(NSInteger)clicks pressure:(float)pressure {
	NSWindow *window = view.window;
	if (window == nil) {
		return nil;
	}
	return [NSEvent mouseEventWithType:type location:[self windowPoint:p] modifierFlags:0 timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:window.windowNumber context:nil eventNumber:++eventNumber clickCount:clicks pressure:pressure];
}

// A path for the virtual mouse from one point to another, the way a hand
// moves one: a cubic curve bowed to one side, fast in the middle and slow
// at both ends (minimum-jerk timing), a duration that grows with distance
// (Fitts's law), a slight tremor that dies out at the ends, samples about
// every 10 ms, and now and then an overshoot past the target with a short
// correction back. Careful steps are slower, shakier, overshoot more often.
// Fills pts/times (seconds from the start) and returns how many.
static int qiaoSegment(NSPoint a, NSPoint b, double duration, double tremor, double t0, NSPoint *pts, double *times, int at, int cap) {
	double dx = b.x - a.x;
	double dy = b.y - a.y;
	double d = sqrt(dx * dx + dy * dy);
	if (d < 1) {
		return at;
	}
	double ux = dx / d, uy = dy / d;
	double px = -uy, py = ux;
	NSPoint c1 = NSMakePoint(a.x + ux * d * qiaoRand(0.2, 0.4) + px * d * qiaoRand(-0.22, 0.22), a.y + uy * d * qiaoRand(0.2, 0.4) + py * d * qiaoRand(-0.22, 0.22));
	NSPoint c2 = NSMakePoint(a.x + ux * d * qiaoRand(0.6, 0.85) + px * d * qiaoRand(-0.15, 0.15), a.y + uy * d * qiaoRand(0.6, 0.85) + py * d * qiaoRand(-0.15, 0.15));
	double f1 = qiaoRand(6, 9), f2 = qiaoRand(12, 17);
	double p1 = qiaoRand(0, 6.28), p2 = qiaoRand(0, 6.28);
	double t = 0;
	while (at < cap) {
		t += qiaoRand(0.007, 0.013);
		double tau = MIN(1.0, t / duration);
		double s = tau * tau * tau * (10 - 15 * tau + 6 * tau * tau);
		double m = 1 - s;
		double x = m * m * m * a.x + 3 * m * m * s * c1.x + 3 * m * s * s * c2.x + s * s * s * b.x;
		double y = m * m * m * a.y + 3 * m * m * s * c1.y + 3 * m * s * s * c2.y + s * s * s * b.y;
		double shake = tremor * sin(M_PI * tau) * (sin(2 * M_PI * f1 * t + p1) + 0.5 * sin(2 * M_PI * f2 * t + p2));
		pts[at] = NSMakePoint(x + px * shake, y + py * shake);
		times[at] = t0 + t;
		at++;
		if (tau >= 1) {
			pts[at - 1] = b;
			break;
		}
	}
	return at;
}

static int qiaoMousePath(NSPoint from, NSPoint to, BOOL human, NSPoint *pts, double *times, int cap) {
	double dx = to.x - from.x;
	double dy = to.y - from.y;
	double d = sqrt(dx * dx + dy * dy);
	if (d < 2) {
		pts[0] = to;
		times[0] = 0;
		return 1;
	}
	double a = human ? 0.12 : 0.08;
	double b = human ? 0.16 : 0.11;
	double duration = MIN(1.4, MAX(0.12, (a + b * log2(d / 24 + 1)) * qiaoRand(0.85, 1.2)));
	double tremor = human ? qiaoRand(0.8, 1.6) : qiaoRand(0.4, 0.9);
	BOOL overshoot = d > 120 && qiaoRand(0, 1) < (human ? 0.45 : 0.25);
	if (!overshoot) {
		return qiaoSegment(from, to, duration, tremor, 0, pts, times, 0, cap);
	}
	double ux = dx / d, uy = dy / d;
	double past = d * qiaoRand(0.04, 0.1);
	double side = d * qiaoRand(-0.03, 0.03);
	NSPoint over = NSMakePoint(to.x + ux * past - uy * side, to.y + uy * past + ux * side);
	int n = qiaoSegment(from, over, duration * 0.85, tremor, 0, pts, times, 0, cap);
	double t0 = n > 0 ? times[n - 1] + qiaoRand(0.03, 0.08) : 0;
	return qiaoSegment(over, to, qiaoRand(0.1, 0.18), tremor * 0.5, t0, pts, times, n, cap);
}

// A left click at target (CSS pixels from the view's top-left); done runs on
// the main thread once the button is up. The virtual mouse always travels
// there along a hand-like path (qiaoMousePath), drawn as the agent's
// pointer; a careful click moves slower, shakier and pauses longer.
- (NSString *)clickAt:(NSPoint)target human:(BOOL)human done:(void (^)(void))done {
	NSString *blocked = [self inputBlocked];
	if (blocked != nil) {
		return blocked;
	}
	NSRect bounds = [self cssBounds];
	if (target.x < 0 || target.y < 0 || target.x >= NSWidth(bounds) || target.y >= NSHeight(bounds)) {
		return @"outside";
	}
	void (^finish)(void) = [done copy];
	NSPoint from = hasPointer ? pointer : NSMakePoint(qiaoRand(0.3, 0.7) * NSWidth(bounds), qiaoRand(0.6, 0.95) * NSHeight(bounds));
	enum { cap = 400 };
	NSPoint pts[cap];
	double times[cap];
	int n = qiaoMousePath(from, target, human, pts, times, cap);
	for (int i = 0; i < n; i++) {
		NSPoint p = pts[i];
		qiaoAfter(times[i], ^{
			[self showPointerAt:p animated:NO];
			NSEvent *move = [self mouse:NSEventTypeMouseMoved at:p clicks:0 pressure:0];
			if (move != nil) {
				[view mouseMoved:move];
			}
		});
	}
	double t = (n > 0 ? times[n - 1] : 0) + (human ? qiaoRand(0.08, 0.22) : qiaoRand(0.04, 0.1));
	qiaoAfter(t, ^{
		[cursor pulse];
		NSEvent *down = [self mouse:NSEventTypeLeftMouseDown at:target clicks:1 pressure:1];
		if (down != nil) {
			injecting++;
			[view mouseDown:down];
			injecting--;
		}
	});
	t += human ? qiaoRand(0.07, 0.14) : qiaoRand(0.05, 0.1);
	qiaoAfter(t, ^{
		NSEvent *up = [self mouse:NSEventTypeLeftMouseUp at:target clicks:1 pressure:0];
		if (up != nil) {
			injecting++;
			[view mouseUp:up];
			injecting--;
		}
	});
	qiaoAfter(t + 0.03, ^{
		finish();
		[finish release];
	});
	pointer = target;
	hasPointer = YES;
	return nil;
}

// A point about 60 CSS pixels from p, inside bounds (up, else down, left,
// right): where a hover starts when the pointer already rests on its target.
static NSPoint qiaoAwayFrom(NSPoint p, NSRect bounds) {
	const double d = 60;
	if (p.y - d >= 0) {
		return NSMakePoint(p.x, p.y - d);
	}
	if (p.y + d < NSHeight(bounds)) {
		return NSMakePoint(p.x, p.y + d);
	}
	if (p.x - d >= 0) {
		return NSMakePoint(p.x - d, p.y);
	}
	return NSMakePoint(MIN(p.x + d, NSWidth(bounds) - 1), p.y);
}

// Moves the virtual mouse to target (CSS pixels from the view's top-left)
// along the same hand-like path as a click and leaves it there, no button:
// what shows only under the pointer (row actions, menus) opens. done runs
// on the main thread once the pointer is there.
- (NSString *)hoverAt:(NSPoint)target human:(BOOL)human done:(void (^)(void))done {
	NSString *blocked = [self inputBlocked];
	if (blocked != nil) {
		return blocked;
	}
	NSRect bounds = [self cssBounds];
	if (target.x < 0 || target.y < 0 || target.x >= NSWidth(bounds) || target.y >= NSHeight(bounds)) {
		return @"outside";
	}
	void (^finish)(void) = [done copy];
	NSPoint from = hasPointer ? pointer : NSMakePoint(qiaoRand(0.3, 0.7) * NSWidth(bounds), qiaoRand(0.6, 0.95) * NSHeight(bounds));
	// The pointer already rests on (or right next to) the target: the page
	// saw no move, so no mouseenter and no menu. Start from a point a little
	// away, so the pointer comes in again.
	if (hasPointer && hypot(from.x - target.x, from.y - target.y) < 24) {
		from = qiaoAwayFrom(target, bounds);
	}
	enum { cap = 400 };
	NSPoint pts[cap];
	double times[cap];
	int n = qiaoMousePath(from, target, human, pts, times, cap);
	NSEvent *away = [self mouse:NSEventTypeMouseMoved at:from clicks:0 pressure:0];
	if (away != nil) {
		[view mouseMoved:away];
	}
	for (int i = 0; i < n; i++) {
		NSPoint p = pts[i];
		qiaoAfter(times[i], ^{
			[self showPointerAt:p animated:NO];
			NSEvent *move = [self mouse:NSEventTypeMouseMoved at:p clicks:0 pressure:0];
			if (move != nil) {
				[view mouseMoved:move];
			}
		});
	}
	qiaoAfter((n > 0 ? times[n - 1] : 0) + 0.03, ^{
		finish();
		[finish release];
	});
	pointer = target;
	hasPointer = YES;
	return nil;
}

// A left-button drag from one point to another (CSS pixels from the view's
// top-left); done runs on the main thread once the button is up. The
// pointer first travels to from like a click's, presses there, then follows
// a hand-like path (qiaoMousePath) to to with the button held: the path is
// thinned to steps dragged events and stretched over duration seconds,
// keeping its slow start and end. Then the button comes up at to.
- (NSString *)dragFrom:(NSPoint)from to:(NSPoint)to steps:(int)steps duration:(double)duration human:(BOOL)human done:(void (^)(void))done {
	NSString *blocked = [self inputBlocked];
	if (blocked != nil) {
		return blocked;
	}
	NSRect bounds = [self cssBounds];
	if (from.x < 0 || from.y < 0 || from.x >= NSWidth(bounds) || from.y >= NSHeight(bounds) ||
		to.x < 0 || to.y < 0 || to.x >= NSWidth(bounds) || to.y >= NSHeight(bounds)) {
		return @"outside";
	}
	steps = MAX(1, MIN(steps, 100));
	void (^finish)(void) = [done copy];
	NSPoint start = hasPointer ? pointer : NSMakePoint(qiaoRand(0.3, 0.7) * NSWidth(bounds), qiaoRand(0.6, 0.95) * NSHeight(bounds));
	enum { cap = 400 };
	NSPoint pts[cap];
	double times[cap];
	int n = qiaoMousePath(start, from, human, pts, times, cap);
	for (int i = 0; i < n; i++) {
		NSPoint p = pts[i];
		qiaoAfter(times[i], ^{
			[self showPointerAt:p animated:NO];
			NSEvent *move = [self mouse:NSEventTypeMouseMoved at:p clicks:0 pressure:0];
			if (move != nil) {
				[view mouseMoved:move];
			}
		});
	}
	double t = (n > 0 ? times[n - 1] : 0) + (human ? qiaoRand(0.08, 0.22) : qiaoRand(0.04, 0.1));
	qiaoAfter(t, ^{
		[cursor pulse];
		NSEvent *down = [self mouse:NSEventTypeLeftMouseDown at:from clicks:1 pressure:1];
		if (down != nil) {
			injecting++;
			[view mouseDown:down];
			injecting--;
		}
	});
	// Hold a moment before moving, as a hand does (and as pages that wait
	// for a press-and-hold expect).
	t += human ? qiaoRand(0.1, 0.18) : qiaoRand(0.06, 0.1);
	int m = qiaoMousePath(from, to, human, pts, times, cap);
	double span = m > 0 && times[m - 1] > 0 ? times[m - 1] : 1;
	for (int k = 1; k <= steps; k++) {
		int i = m > 1 ? (int)lround((double)k * (m - 1) / steps) : 0;
		NSPoint p = k == steps ? to : pts[i];
		double at = t + (m > 1 ? times[i] / span : (double)k / steps) * duration;
		qiaoAfter(at, ^{
			[self showPointerAt:p animated:NO];
			NSEvent *drag = [self mouse:NSEventTypeLeftMouseDragged at:p clicks:1 pressure:1];
			if (drag != nil) {
				injecting++;
				[view mouseDragged:drag];
				injecting--;
			}
		});
	}
	t += duration + (human ? qiaoRand(0.08, 0.16) : qiaoRand(0.04, 0.08));
	qiaoAfter(t, ^{
		NSEvent *up = [self mouse:NSEventTypeLeftMouseUp at:to clicks:1 pressure:0];
		if (up != nil) {
			injecting++;
			[view mouseUp:up];
			injecting--;
		}
	});
	qiaoAfter(t + 0.03, ^{
		finish();
		[finish release];
	});
	pointer = to;
	hasPointer = YES;
	return nil;
}

// One step of a press-and-drag done by a remote hand (§27): the phone sends
// down, the moves as the finger goes and up, so the page (a slider captcha)
// follows live instead of all at once. p is CSS pixels.
- (NSString *)pointer:(NSString *)phase at:(NSPoint)p {
	NSString *blocked = [self inputBlocked];
	if (blocked != nil) {
		return blocked;
	}
	NSRect bounds = [self cssBounds];
	p = NSMakePoint(MIN(MAX(p.x, 0), NSWidth(bounds) - 1), MIN(MAX(p.y, 0), NSHeight(bounds) - 1));
	BOOL down = [phase isEqualToString:@"down"];
	BOOL up = [phase isEqualToString:@"up"];
	NSEventType type = down ? NSEventTypeLeftMouseDown : up ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDragged;
	NSEvent *event = [self mouse:type at:p clicks:1 pressure:up ? 0 : 1];
	if (event == nil) {
		return @"no-window";
	}
	[self showPointerAt:p animated:NO];
	injecting++;
	if (down) {
		[view mouseDown:event];
	} else if (up) {
		[view mouseUp:event];
	} else {
		[view mouseDragged:event];
	}
	injecting--;
	pointer = p;
	hasPointer = YES;
	return nil;
}

// Scrolls with wheel events where the virtual pointer is (the view's
// middle before it has moved): dy CSS pixels down (up when up is set; 0 is
// most of a screen), spread over a burst of events that slow down at the
// end like a flick on a trackpad.
- (NSString *)wheelBy:(CGFloat)dy up:(BOOL)up done:(void (^)(void))done {
	NSString *blocked = [self inputBlocked];
	if (blocked != nil) {
		return blocked;
	}
	NSWindow *window = view.window;
	CGFloat amount = (fabs(dy) > 0 ? fabs(dy) : NSHeight([self cssBounds]) * qiaoRand(0.7, 0.9)) * [self zoomFactor];
	double sign = up ? 1 : -1;
	NSPoint at = hasPointer ? pointer : NSMakePoint(NSWidth([self cssBounds]) / 2, NSHeight([self cssBounds]) / 2);
	NSPoint inWindow = [self windowPoint:at];
	NSPoint onScreen = [window convertPointToScreen:inWindow];
	CGFloat top = NSMaxY(NSScreen.screens.firstObject.frame);
	CGPoint global = CGPointMake(onScreen.x, top - onScreen.y);
	int steps = (int)MIN(30, MAX(6, amount / 40));
	double weights[30];
	double sum = 0;
	for (int i = 0; i < steps; i++) {
		weights[i] = pow(1 - (double)i / steps, 1.6) * qiaoRand(0.85, 1.15);
		sum += weights[i];
	}
	void (^finish)(void) = [done copy];
	double t = 0;
	double sent = 0;
	for (int i = 0; i < steps; i++) {
		double part = i == steps - 1 ? amount - sent : round(amount * weights[i] / sum);
		sent += part;
		int32_t delta = (int32_t)(sign * part);
		qiaoAfter(t, ^{
			CGEventRef ev = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, delta);
			if (ev == NULL) {
				return;
			}
			CGEventSetLocation(ev, global);
			CGEventSetIntegerValueField(ev, kCGScrollWheelEventIsContinuous, 1);
			NSEvent *wheel = [NSEvent eventWithCGEvent:ev];
			CFRelease(ev);
			if (wheel != nil && view.window != nil) {
				[view scrollWheel:wheel];
			}
		});
		t += qiaoRand(0.012, 0.02);
	}
	qiaoAfter(t + 0.25, ^{
		finish();
		[finish release];
	});
	return nil;
}

// US-layout key codes for printable ASCII; shifted characters set *shift.
static BOOL qiaoKeyFor(unichar c, unsigned short *code, BOOL *shift, unichar *base) {
	static const char *plain = "asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.\0\0`";
	static const char *shifted = "!@#$%^&*()_+{}|:\"<>?~";
	static const char *unshifted = "1234567890-=[]\\;',./`";
	*shift = NO;
	unichar lower = c;
	if (c >= 'A' && c <= 'Z') {
		lower = c - 'A' + 'a';
		*shift = YES;
	} else {
		const char *hit = c < 128 ? strchr(shifted, (char)c) : NULL;
		if (hit != NULL && c != 0) {
			lower = (unichar)unshifted[hit - shifted];
			*shift = YES;
		}
	}
	if (lower == ' ') {
		*code = 49;
		*base = ' ';
		return YES;
	}
	for (int i = 0; i < 51; i++) {
		if (plain[i] != 0 && (unichar)plain[i] == lower) {
			*code = (unsigned short)i;
			*base = lower;
			return YES;
		}
	}
	return NO;
}

- (NSEvent *)key:(NSEventType)type chars:(NSString *)chars base:(NSString *)base code:(unsigned short)code flags:(NSEventModifierFlags)flags {
	NSWindow *window = view.window;
	if (window == nil) {
		return nil;
	}
	return [NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:flags timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:window.windowNumber context:nil characters:chars charactersIgnoringModifiers:base isARepeat:NO keyCode:code];
}

// Shift going down or up, as the flagsChanged event a real keyboard sends.
- (void)shift:(BOOL)down {
	CGEventRef cg = CGEventCreateKeyboardEvent(NULL, 56, down);
	if (cg == NULL) {
		return;
	}
	CGEventSetType(cg, kCGEventFlagsChanged);
	CGEventSetFlags(cg, down ? kCGEventFlagMaskShift : 0);
	NSEvent *event = [NSEvent eventWithCGEvent:cg];
	CFRelease(cg);
	if (event != nil && view.window != nil) {
		[view flagsChanged:event];
	}
}

- (void)strokeChar:(unichar)c code:(unsigned short)code shift:(BOOL)shift base:(unichar)base hold:(double)hold {
	NSString *chars = [NSString stringWithCharacters:&c length:1];
	NSString *plain = [NSString stringWithCharacters:&base length:1];
	NSEventModifierFlags flags = shift ? NSEventModifierFlagShift : 0;
	if (shift) {
		[self shift:YES];
	}
	NSEvent *down = [self key:NSEventTypeKeyDown chars:chars base:plain code:code flags:flags];
	if (down != nil) {
		[self noteInjectedKey:down];
		injecting++;
		[view keyDown:down];
		injecting--;
	}
	qiaoAfter(hold, ^{
		NSEvent *up = [self key:NSEventTypeKeyUp chars:chars base:plain code:code flags:flags];
		if (up != nil) {
			injecting++;
			[view keyUp:up];
			injecting--;
		}
		if (shift) {
			[self shift:NO];
		}
	});
}

// Types text into whatever the page has focused. ASCII goes key by key;
// other text (Chinese and the like) is committed a few characters at a time,
// as an input method does. done runs once the last key is up.
- (NSString *)typeText:(NSString *)text human:(BOOL)human done:(void (^)(void))done {
	NSString *blocked = [self inputBlocked];
	if (blocked != nil) {
		return blocked;
	}
	NSMutableArray *units = [NSMutableArray array];
	NSMutableString *run = [NSMutableString string];
	__block NSUInteger runChars = 0;
	NSUInteger chunk = human ? 2 + arc4random_uniform(3) : 3 + arc4random_uniform(4);
	void (^flush)(void) = ^{
		if (run.length > 0) {
			[units addObject:@{ @"commit": [[run copy] autorelease] }];
			[run setString:@""];
			runChars = 0;
		}
	};
	[text enumerateSubstringsInRange:NSMakeRange(0, text.length) options:NSStringEnumerationByComposedCharacterSequences usingBlock:^(NSString *unit, NSRange r, NSRange er, BOOL *stop) {
		unichar c = unit.length == 1 ? [unit characterAtIndex:0] : 0;
		unsigned short code = 0;
		BOOL shift = NO;
		unichar base = 0;
		if (c != 0 && qiaoKeyFor(c, &code, &shift, &base)) {
			flush();
			[units addObject:@{ @"c": @(c), @"code": @(code), @"shift": @(shift), @"base": @(base) }];
			return;
		}
		[run appendString:unit];
		if (++runChars >= chunk) {
			flush();
		}
	}];
	flush();
	void (^finish)(void) = [done copy];
	double t = 0;
	for (NSDictionary *unit in units) {
		NSString *commit = unit[@"commit"];
		if (commit != nil) {
			qiaoAfter(t, ^{
				if (view.window != nil) {
					[(id<NSTextInputClient>)view insertText:commit replacementRange:NSMakeRange(NSNotFound, 0)];
				}
			});
			t += human ? qiaoRand(0.25, 0.6) : qiaoRand(0.12, 0.3);
		} else {
			unichar c = (unichar)[unit[@"c"] unsignedShortValue];
			unsigned short code = [unit[@"code"] unsignedShortValue];
			BOOL shift = [unit[@"shift"] boolValue];
			unichar base = (unichar)[unit[@"base"] unsignedShortValue];
			double hold = human ? qiaoRand(0.04, 0.1) : qiaoRand(0.03, 0.07);
			qiaoAfter(t, ^{
				[self strokeChar:c code:code shift:shift base:base hold:hold];
			});
			t += human ? qiaoRand(0.07, 0.19) + (arc4random_uniform(100) < 6 ? qiaoRand(0.25, 0.6) : 0) : qiaoRand(0.04, 0.1);
		}
	}
	qiaoAfter(t + 0.12, ^{
		finish();
		[finish release];
	});
	return nil;
}

// One named key press (names as in KeyboardEvent.key).
- (NSString *)pressKey:(NSString *)key {
	NSString *blocked = [self inputBlocked];
	if (blocked != nil) {
		return blocked;
	}
	unichar ch = 0;
	unsigned short code = 0;
	if ([key isEqualToString:@"Enter"]) { ch = '\r'; code = 36; }
	else if ([key isEqualToString:@"Tab"]) { ch = '\t'; code = 48; }
	else if ([key isEqualToString:@"Space"]) { ch = ' '; code = 49; }
	else if ([key isEqualToString:@"Backspace"]) { ch = 0x7f; code = 51; }
	else if ([key isEqualToString:@"Escape"]) { ch = 0x1b; code = 53; }
	else if ([key isEqualToString:@"Delete"]) { ch = NSDeleteFunctionKey; code = 117; }
	else if ([key isEqualToString:@"ArrowLeft"]) { ch = NSLeftArrowFunctionKey; code = 123; }
	else if ([key isEqualToString:@"ArrowRight"]) { ch = NSRightArrowFunctionKey; code = 124; }
	else if ([key isEqualToString:@"ArrowDown"]) { ch = NSDownArrowFunctionKey; code = 125; }
	else if ([key isEqualToString:@"ArrowUp"]) { ch = NSUpArrowFunctionKey; code = 126; }
	else if ([key isEqualToString:@"Home"]) { ch = NSHomeFunctionKey; code = 115; }
	else if ([key isEqualToString:@"End"]) { ch = NSEndFunctionKey; code = 119; }
	else if ([key isEqualToString:@"PageUp"]) { ch = NSPageUpFunctionKey; code = 116; }
	else if ([key isEqualToString:@"PageDown"]) { ch = NSPageDownFunctionKey; code = 121; }
	else { return @"unknown-key"; }
	[self strokeChar:ch code:code shift:NO base:ch hold:0.03];
	return nil;
}

- (void)setAgentActive:(BOOL)active {
	agentActive = active;
	if (!active) {
		[self clearHeld];
	}
	cursor.hidden = !(active && !takenOver && hasPointer);
	// Off its tab, the page stays visible while the agent works on it and is
	// put away (hidden, throttled by WebKit) once the agent is quiet.
	if (!onTab) {
		if ((active && !takenOver) || remoteBy != nil) {
			[self park];
		} else {
			[self putAway];
		}
	}
	[self showGlow];
	[self emit:nil];
}

// The glow shows while the agent works on a page someone can see: not in
// the parking window, where nobody does and its turning colours would only
// keep the compositor busy.
- (void)showGlow {
	[glow setOn:agentActive && !takenOver && !parked];
}

// The parking window: off screen, never shown to the user, ordered in so
// WebKit treats the pages in it as visible. A page in a hidden view or an
// ordered-out window is "hidden" to the page (no animation frames, timers
// slowed to once a second), which gives away work done while nobody looks.
// probe-visibility.swift (2026-11-02, macOS 27.2) settled the details:
// - an off-screen titled window is visible like any window (and hidden
//   like one on another Space, behind full screen, while locked);
// - an off-screen *borderless* window is hidden from the start, whatever
//   the collection behaviour or ordering;
// - with occlusion detection off (qiaoOcclusionDetection), both stay
//   visible through all of it.
// So it is titled, for when the private switch is gone. A titled window
// can become key: the subclass refuses, or the keyboard could end up in a
// page nobody can see (the probe's titled window got focus events).
static NSWindow *qiaoParking(void) {
	static NSWindow *window;
	if (window == nil) {
		window = [[QiaoParkingWindow alloc] initWithContentRect:NSMakeRect(-20000, -20000, 1280, 900) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
		window.releasedWhenClosed = NO;
		window.excludedFromWindowsMenu = YES;
		window.hasShadow = NO;
		// On every Space, out of Mission Control and Cmd-`, not hidden with the
		// app by Cmd-H, no mouse.
		window.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorTransient | NSWindowCollectionBehaviorIgnoresCycle;
		window.canHide = NO;
		window.ignoresMouseEvents = YES;
		[window setFrameOrigin:qiaoParkingOrigin];
		qiaoParkingPin(window);
	}
	return window;
}

// Puts the parking window back off screen whenever something moved it there
// behind the frame setters' back (the window server after a display change,
// wake, unlock), or the screens changed under it.
static void qiaoParkingPin(NSWindow *window) {
	void (^back)(NSNotification *) = ^(NSNotification *note) {
		NSRect frame = window.frame;
		if (NSEqualPoints(frame.origin, qiaoParkingOrigin)) {
			return;
		}
		frame.origin = qiaoParkingOrigin;
		[window setFrame:frame display:NO];
	};
	NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
	[center addObserverForName:NSWindowDidMoveNotification object:window queue:[NSOperationQueue mainQueue] usingBlock:back];
	[center addObserverForName:NSWindowDidChangeScreenNotification object:window queue:[NSOperationQueue mainQueue] usingBlock:back];
	[center addObserverForName:NSApplicationDidChangeScreenParametersNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:back];
	NSNotificationCenter *workspace = [[NSWorkspace sharedWorkspace] notificationCenter];
	[workspace addObserverForName:NSWorkspaceScreensDidWakeNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:back];
	[workspace addObserverForName:NSWorkspaceSessionDidBecomeActiveNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:back];
	[workspace addObserverForName:NSWorkspaceDidWakeNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:back];
	[[NSDistributedNotificationCenter defaultCenter] addObserverForName:@"com.apple.screenIsUnlocked" object:nil queue:[NSOperationQueue mainQueue] usingBlock:back];
}

// Takes the parking window off screen once no page is parked in it: an empty
// window left ordered in has nothing to keep visible and is one more thing
// that can show up. Async, so a page leaving and another arriving in the
// same pass do not flicker it.
static void qiaoParkingVacate(void) {
	dispatch_async(dispatch_get_main_queue(), ^{
		NSWindow *lot = qiaoParking();
		if (lot.isVisible && lot.contentView.subviews.count == 0) {
			[lot orderOut:nil];
		}
	});
}

// WebKit marks a page hidden when its window is occluded: on another Space,
// behind a full-screen app, while the screen is locked. probe-visibility.swift
// (2026-11-02, macOS 27.2) found an off-screen window goes hidden then like
// any other, and only a view with occlusion detection turned off stayed
// visible through all of it. The switch is private API: used only when the
// view answers to it, and only for parked pages (tabs on screen keep it, so
// a page nobody can see still sleeps).
static void qiaoOcclusionDetection(WKWebView *view, BOOL on) {
	if ([view respondsToSelector:NSSelectorFromString(@"_setWindowOcclusionDetectionEnabled:")]) {
		[view setValue:@(on) forKey:@"windowOcclusionDetectionEnabled"];
	}
}

// Moves the view into the parking window at its last size (the page keeps
// its layout), visible to the page.
- (void)park {
	NSWindow *lot = qiaoParking();
	if (!parked) {
		NSSize size = view.frame.size;
		if (remoteSized) {
			size = remoteWant;
		} else if (size.width < 320 || size.height < 320) {
			size = NSMakeSize(1000, 800);
		}
		[view removeFromSuperview];
		NSSize room = lot.contentView.bounds.size;
		if (room.width < size.width || room.height < size.height) {
			[lot setContentSize:NSMakeSize(MAX(room.width, size.width), MAX(room.height, size.height))];
			[lot setFrameOrigin:qiaoParkingOrigin];
		}
		view.frame = NSMakeRect(0, 0, size.width, size.height);
		[lot.contentView addSubview:view];
		parked = YES;
		[glow setOn:NO];
	}
	[self fitLayout];
	qiaoOcclusionDetection(view, NO);
	view.hidden = NO;
	if (!lot.isVisible) {
		[lot orderFront:nil];
	}
}

// Back beside the harness page, hidden.
- (void)putAway {
	qiaoOcclusionDetection(view, YES);
	if (parked) {
		NSRect frame = view.frame;
		[view removeFromSuperview];
		parked = NO;
		NSView *parent = host.superview;
		if (parent != nil) {
			[parent addSubview:view positioned:NSWindowAbove relativeTo:host];
		}
		view.frame = frame;
		qiaoParkingVacate();
	}
	view.hidden = YES;
}

// The tab went off screen (another tab, the sidebar closed, another session).
- (void)leaveTab {
	onTab = NO;
	if (remoteAway) {
		remoteAway = NO;
		[self emit:nil];
	}
	if ((agentActive && !takenOver) || remoteBy != nil) {
		[self park];
	} else {
		[self putAway];
	}
	[self applyClip];
}

// The agent's key-down, kept a short while (see injectedKeys).
- (void)noteInjectedKey:(NSEvent *)event {
	if (injectedKeys == nil) {
		injectedKeys = [[NSMutableArray alloc] init];
	}
	[injectedKeys addObject:event];
	if (injectedKeys.count > 16) {
		[injectedKeys removeObjectAtIndex:0];
	}
}

- (BOOL)isInjectedKey:(NSEvent *)event {
	if (injectedKeys == nil || event.type != NSEventTypeKeyDown) {
		return NO;
	}
	if ([injectedKeys indexOfObjectIdenticalTo:event] != NSNotFound) {
		return YES;
	}
	for (NSEvent *e in injectedKeys) {
		if (e.timestamp == event.timestamp && e.keyCode == event.keyCode) {
			return YES;
		}
	}
	return NO;
}

// Forgets the presses held back from the page: when the agent stops, the
// tab is taken over or handed back, the rest of a held press may never come
// back to this view (focus moved, view parked), and a stale mark would eat
// the user's next ordinary release.
- (void)clearHeld {
	heldMouse = NO;
	heldRight = NO;
	[heldKeys removeAllIndexes];
}

// The user clicked or typed in the page while the agent works on it (or a
// paired device holds it): the page asks whether to take over (the toolbar
// card, TakeoverAsk in dsh-qiao-browser). At most one ask per 0.3 s (a
// click's down and a quick second click are one ask; after 「让 AI 继续」 the
// next click asks again).
- (void)askTakeOver {
	if (heldKeys == nil) {
		heldKeys = [[NSMutableIndexSet alloc] init];
	}
	NSTimeInterval now = [NSProcessInfo processInfo].systemUptime;
	if (now - askedAt < 0.3) {
		return;
	}
	askedAt = now;
	[self emit:@{ @"askTakeover": @YES }];
}

- (void)takeOverByUser {
	takenOver = YES;
	[self clearHeld];
	// Taken here: a remote hold, if any, ends (the user at the computer wins),
	// and a chooser that waited for it is cancelled.
	[remoteBy release];
	remoteBy = nil;
	[self answerRemoteChooser:nil];
	[self remoteSizeW:0 h:0];
	cursor.hidden = YES;
	[glow setOn:NO];
	[view.window makeFirstResponder:view];
	[self emit:nil];
}

- (void)handBack {
	takenOver = NO;
	[self clearHeld];
	BOOL wasRemote = remoteBy != nil;
	[remoteBy release];
	remoteBy = nil;
	[self answerRemoteChooser:nil];
	[self remoteSizeW:0 h:0];
	if (wasRemote && !onTab && !agentActive) {
		[self putAway];
	}
	[self showGlow];
	[self emit:nil];
}

// A paired device takes the tab over from afar (§27): the agent's actions
// are refused as under the user's own hand, but the keyboard focus stays
// where it is here; off its tab the page parks so it keeps rendering for the
// device's snapshots and takes its virtual input.
- (void)holdRemote:(NSString *)device {
	takenOver = YES;
	NSString *name = device.length > 0 ? device : @"?";
	if (![remoteBy isEqualToString:name]) {
		[remoteBy release];
		remoteBy = [name copy];
	}
	cursor.hidden = YES;
	[glow setOn:NO];
	if (!onTab) {
		[self park];
	}
	[self emit:nil];
}

// The holding device's page size (§27): off its tab the page lays out at w×h
// (view points; fitLayout zooms a Bot page narrower than qiaoBotLayoutWidth
// as everywhere), on its tab the sidebar's size wins until it parks. 0×0
// puts the view's own size back (the hold ended).
- (void)remoteSizeW:(CGFloat)w h:(CGFloat)h {
	[self remoteSizeW:w h:h by:nil];
}

- (void)remoteSizeW:(CGFloat)w h:(CGFloat)h by:(NSString *)device {
	if (device.length > 0 && ![remoteSizeBy isEqualToString:device]) {
		[remoteSizeBy release];
		remoteSizeBy = [device copy];
	}
	if (w < 1 || h < 1) {
		if (!remoteSized) {
			return;
		}
		remoteSized = NO;
		remoteZoom = 0;
		[self fitLayout];
		if (remoteAway) {
			// Back on its tab where the sidebar has it now.
			remoteAway = NO;
			[self placeX:tabX y:tabY w:tabW h:tabH];
			[self emit:nil];
		} else if (!onTab) {
			[self resizeOffTab:remoteOwn];
		}
		return;
	}
	if (!remoteSized) {
		remoteOwn = view.frame.size;
		remoteSized = YES;
	}
	remoteWant = NSMakeSize(w, h);
	if (onTab && !remoteAway) {
		// The device's size wins as soon as it is open, watching or holding
		// (user 12-11): off the sidebar into the parking window at that size,
		// rendering there. The sidebar first gets the page's last picture
		// (awayPicture), which it shows blurred and still meanwhile.
		remoteAway = YES;
		[self snapshot:^(NSString *base64, NSInteger width, NSInteger height) {
			NSString *url = base64 == nil ? @"" : [@"data:image/jpeg;base64," stringByAppendingString:base64];
			[self emit:@{ @"awayPicture": url }];
			if (remoteAway && remoteSized) {
				[self park];
				[self emit:nil];
			}
		}];
		return;
	}
	if (!onTab || (remoteAway && parked)) {
		[self resizeOffTab:remoteWant];
	}
}

// The page's zoom while at a device's size (pinched out on the phone).
- (void)remoteZoom:(CGFloat)zoom {
	if (!remoteSized) {
		return;
	}
	remoteZoom = MAX(0.4, MIN(1.0, zoom));
	[self fitLayout];
}

// Resizes a view that is off its tab (parked, or hidden beside the harness
// page), growing the parking window to hold it.
- (void)resizeOffTab:(NSSize)size {
	if (size.width < 1 || size.height < 1) {
		return;
	}
	if (parked) {
		NSWindow *lot = qiaoParking();
		NSSize room = lot.contentView.bounds.size;
		if (room.width < size.width || room.height < size.height) {
			[lot setContentSize:NSMakeSize(MAX(room.width, size.width), MAX(room.height, size.height))];
			[lot setFrameOrigin:qiaoParkingOrigin];
		}
	}
	NSRect frame = view.frame;
	frame.size = size;
	view.frame = frame;
	[self fitLayout];
}

// While the virtual keyboard types, the page holds the keyboard focus, the way it
// does under a user's hand (focus and blur events, document.hasFocus()),
// and gives it back to whoever had it shortly after (the chat box).
- (NSString *)lendFocus:(BOOL)on delay:(double)delay {
	NSWindow *window = view.window;
	if (window == nil) {
		return @"no-window";
	}
	if (parked) {
		// Nobody is typing next to a parked page; there is no focus to lend.
		return nil;
	}
	if (on) {
		NSResponder *now = window.firstResponder;
		BOOL ours = now == view || ([now isKindOfClass:[NSView class]] && [(NSView *)now isDescendantOf:view]);
		if (!ours && lentFrom == nil) {
			lentFrom = [now retain];
		}
		[window makeFirstResponder:view];
		return nil;
	}
	NSResponder *back = lentFrom;
	lentFrom = nil;
	if (back == nil) {
		return nil;
	}
	qiaoAfter(delay, ^{
		NSResponder *now = window.firstResponder;
		BOOL ours = now == view || ([now isKindOfClass:[NSView class]] && [(NSView *)now isDescendantOf:view]);
		// The user may have clicked somewhere else meanwhile: leave that be.
		if (ours && lentFrom == nil && view.window == window) {
			[window makeFirstResponder:back];
		}
		[back release];
	});
	return nil;
}

- (NSDictionary *)state {
	NSWindow *window = view.window;
	BOOL visible = window != nil && !view.hidden && window.isVisible;
	return @{
		@"url": view.URL.absoluteString ?: @"",
		@"title": view.title ?: @"",
		@"loading": @(view.loading),
		@"canGoBack": @(view.canGoBack),
		@"canGoForward": @(view.canGoForward),
		@"visible": @(visible),
		@"takenOver": @(takenOver),
		@"remote": remoteBy ?: @"",
		@"profile": profile ?: @"",
		@"pendingFiles": @(pendingFiles.count),
		@"closedChoosers": @(closedChoosers),
		@"chooser": remoteChooser != nil ? @{ @"multiple": @(chooserMultiple), @"directories": @(chooserDirectories) } : [NSNull null],
		@"loadError": loadError ?: [NSNull null],
		// A real boolean: @(count > 0) boxes the int a C comparison gives, JSON 1, and the hub's
		// state then fails to parse for every op (2026-12-07, every browser action broke).
		@"editing": editingFrames.count > 0 ? @YES : @NO,
	};
}

// Answers the chooser that waits for the remote device: its files, or nil
// (cancelled, as a dialog closed without a pick). NO when none waits.
- (BOOL)answerRemoteChooser:(NSArray<NSURL *> *)urls {
	if (remoteChooser == nil) {
		return NO;
	}
	void (^done)(NSArray<NSURL *> *) = remoteChooser;
	remoteChooser = nil;
	NSArray *files = urls.count == 0 ? nil : chooserMultiple ? urls : @[ urls.firstObject ];
	done(files);
	[done release];
	[self emit:nil];
	return YES;
}

- (void)emit:(NSDictionary *)extra {
	NSMutableDictionary *state = [NSMutableDictionary dictionary];
	state[@"id"] = ident;
	state[@"url"] = view.URL.absoluteString ?: @"";
	state[@"title"] = view.title ?: @"";
	state[@"loading"] = @(view.loading);
	state[@"canGoBack"] = @(view.canGoBack);
	state[@"canGoForward"] = @(view.canGoForward);
	state[@"agentActive"] = (agentActive && !takenOver) ? @YES : @NO;
	state[@"takenOver"] = @(takenOver);
	state[@"remote"] = remoteBy ?: @"";
	// Who has the page at their size while it is off the sidebar ("" when it is not).
	state[@"remoteAway"] = remoteAway ? (remoteSizeBy ?: @"?") : @"";
	state[@"profile"] = profile ?: @"";
	if (extra != nil) {
		[state addEntriesFromDictionary:extra];
	}
	NSData *data = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
	if (data == nil) {
		return;
	}
	NSString *json = [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] autorelease];
	NSString *js = [NSString stringWithFormat:@"window.__qiaoBrowserEmit&&window.__qiaoBrowserEmit(%@)", json];
	[host evaluateJavaScript:js completionHandler:nil];
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
	[self emit:nil];
}

- (void)failed:(NSError *)error {
	// Cancelled loads (a new navigation replaced this one) and policy
	// interruptions (a download handed to the system) are not failures.
	if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled) {
		return;
	}
	if ([error.domain isEqualToString:@"WebKitErrorDomain"] && error.code == 102) {
		return;
	}
	NSMutableDictionary *e = [NSMutableDictionary dictionaryWithDictionary:@{ @"code": @(error.code), @"description": error.localizedDescription ?: @"" }];
	// A server certificate the page can be opened past (certallow): the
	// tab's "仍要访问", or the agent's allowCertError.
	NSString *failing = error.userInfo[NSURLErrorFailingURLStringErrorKey];
	if (failing == nil) {
		failing = [error.userInfo[NSURLErrorFailingURLErrorKey] absoluteString];
	}
	if ([error.domain isEqualToString:NSURLErrorDomain] && error.code <= NSURLErrorServerCertificateHasBadDate && error.code >= NSURLErrorServerCertificateNotYetValid && failing.length > 0) {
		e[@"cert"] = @YES;
		e[@"url"] = failing;
	}
	[loadError release];
	loadError = [e copy];
	[self emit:@{ @"error": loadError }];
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)navigation {
	[loadError release];
	loadError = nil;
}

// A new page in the main frame: the frames the old one reported are gone.
- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
	[agentFrames removeAllObjects];
	[editingFrames removeAllObjects];
}

// A focus script's word (qiaoFocusScript): {id, on, click}. Only one element has the focus at a
// time: a field taking it in one frame clears the others (the frame it left may still keep its field
// as its activeElement, and says nothing); a click in a frame on something that is not a field clears
// them all; a frame's field losing the focus otherwise clears only that frame. The order the words
// arrive in does not matter (review 2026-12-07: a leaving frame's late NO used to win).
- (void)noteFocus:(WKScriptMessage *)message {
	NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
	NSString *fid = [body[@"id"] isKindOfClass:[NSString class]] ? body[@"id"] : nil;
	if (message.webView != view || fid == nil) {
		return;
	}
	if (editingFrames == nil) {
		editingFrames = [[NSMutableSet alloc] init];
	}
	if ([body[@"on"] boolValue]) {
		[editingFrames removeAllObjects];
		[editingFrames addObject:fid];
	} else if ([body[@"click"] boolValue]) {
		[editingFrames removeAllObjects];
	} else {
		[editingFrames removeObject:fid];
	}
}

// A frame script's report (qiaoFrameScript): {id, href, gone}.
- (void)noteFrame:(WKScriptMessage *)message {
	NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
	NSString *fid = [body[@"id"] isKindOfClass:[NSString class]] ? body[@"id"] : nil;
	// A popup shares the opener's configuration (and so this handler): only this tab's frames.
	if (fid == nil || message.webView != view || message.frameInfo == nil || message.frameInfo.isMainFrame) {
		return;
	}
	if (agentFrames == nil) {
		agentFrames = [[NSMutableArray alloc] init];
	}
	NSUInteger at = [agentFrames indexOfObjectPassingTest:^BOOL(NSDictionary *entry, NSUInteger i, BOOL *stop) {
		return [entry[@"id"] isEqualToString:fid];
	}];
	if (at != NSNotFound) {
		[agentFrames removeObjectAtIndex:at];
	}
	if ([body[@"gone"] boolValue]) {
		return;
	}
	NSString *href = [body[@"href"] isKindOfClass:[NSString class]] ? body[@"href"] : @"";
	[agentFrames insertObject:@{ @"id": fid, @"url": href, @"info": message.frameInfo } atIndex:0];
	while (agentFrames.count > 16) {
		[agentFrames removeLastObject];
	}
}

// The reported frames for op frames: [{id, url}], newest first.
- (NSArray *)frameList {
	NSMutableArray *out = [NSMutableArray array];
	for (NSDictionary *entry in agentFrames) {
		[out addObject:@{ @"id": entry[@"id"], @"url": entry[@"url"] }];
	}
	return out;
}

// The WKFrameInfo a frame reported itself with, nil when it is gone.
- (WKFrameInfo *)frameInfo:(NSString *)fid {
	for (NSDictionary *entry in agentFrames) {
		if ([entry[@"id"] isEqualToString:fid]) {
			return entry[@"info"];
		}
	}
	return nil;
}

- (void)dropFrame:(NSString *)fid {
	NSUInteger at = [agentFrames indexOfObjectPassingTest:^BOOL(NSDictionary *entry, NSUInteger i, BOOL *stop) {
		return [entry[@"id"] isEqualToString:fid];
	}];
	if (at != NSNotFound) {
		[agentFrames removeObjectAtIndex:at];
	}
}

// Sites whose certificate the user (or the agent) chose to open the page
// past, for this run of Qiao; everything else is checked as usual.
- (void)webView:(WKWebView *)webView didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))completionHandler {
	NSURLProtectionSpace *space = challenge.protectionSpace;
	if ([space.authenticationMethod isEqualToString:NSURLAuthenticationMethodServerTrust] && space.serverTrust != NULL && [qiaoCertHosts containsObject:space.host.lowercaseString]) {
		completionHandler(NSURLSessionAuthChallengeUseCredential, [NSURLCredential credentialForTrust:space.serverTrust]);
		return;
	}
	completionHandler(NSURLSessionAuthChallengePerformDefaultHandling, nil);
}

#pragma mark WKNavigationDelegate

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
	NSURL *url = action.request.URL;
	// <a download> (blob: links from a page's "导出"/"下载" buttons most of
	// all): save it, instead of opening the blob: URL as a page.
	if (@available(macOS 11.3, *)) {
		if (action.shouldPerformDownload && url != nil && qiaoBrowserInlineScheme(url.scheme)) {
			decisionHandler(WKNavigationActionPolicyDownload);
			return;
		}
	}
	if (url == nil || qiaoBrowserInlineScheme(url.scheme)) {
		decisionHandler(WKNavigationActionPolicyAllow);
		return;
	}
	if (qiaoBrowserHandoffScheme(url.scheme) && (action.targetFrame == nil || action.targetFrame.isMainFrame)) {
		[[NSWorkspace sharedWorkspace] openURL:url];
	}
	decisionHandler(WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response decisionHandler:(void (^)(WKNavigationResponsePolicy))decisionHandler {
	// A file the view cannot show, or one the server sends as an
	// attachment, is saved into Downloads (WKDownload keeps the tab's
	// cookies and works for blob: too). Before macOS 11.3 the system
	// browser downloads http(s) files instead.
	if (@available(macOS 11.3, *)) {
		if (response.isForMainFrame && (!response.canShowMIMEType || qiaoBrowserIsAttachment(response.response))) {
			decisionHandler(WKNavigationResponsePolicyDownload);
			return;
		}
	}
	NSString *scheme = response.response.URL.scheme.lowercaseString;
	if (response.isForMainFrame && !response.canShowMIMEType && ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"])) {
		[[NSWorkspace sharedWorkspace] openURL:response.response.URL];
		decisionHandler(WKNavigationResponsePolicyCancel);
		return;
	}
	decisionHandler(WKNavigationResponsePolicyAllow);
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
	[self failed:error];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
	[self failed:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
	[self emit:@{ @"error": @{ @"code": @(-1), @"description": @"页面进程意外退出" } }];
}

#pragma mark WKUIDelegate

// target=_blank and window.open become a new Browser tab; a sized window.open
// (a sign-in popup) a window of its own (QiaoBrowserPopup).
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
	NSURL *url = action.request.URL;
	// A blob: URL belongs to this page; a new tab could not read it. Save it
	// from here (<a download target=_blank>, window.open(blobURL)).
	if (@available(macOS 11.3, *)) {
		if (url != nil && (action.shouldPerformDownload || [url.scheme.lowercaseString isEqualToString:@"blob"])) {
			[webView startDownloadUsingRequest:action.request completionHandler:^(WKDownload *download) {
				download.delegate = (id<WKDownloadDelegate>)self;
			}];
			return nil;
		}
	}
	// A sign-in popup keeps its opener only in a web view made from this configuration.
	// window.open("", name, features) comes with no URL yet: the page navigates it after.
	if (qiaoBrowserIsPopup(features) && (url == nil || url.absoluteString.length == 0 || qiaoBrowserInlineScheme(url.scheme))) {
		return [QiaoBrowserPopup openWithConfiguration:configuration features:features over:view.window];
	}
	if (url != nil && qiaoBrowserInlineScheme(url.scheme)) {
		[self emit:@{ @"open": url.absoluteString }];
	} else if (url != nil && qiaoBrowserHandoffScheme(url.scheme)) {
		[[NSWorkspace sharedWorkspace] openURL:url];
	}
	return nil;
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
	NSAlert *alert = [[[NSAlert alloc] init] autorelease];
	alert.messageText = frame.request.URL.host ?: @"";
	alert.informativeText = message ?: @"";
	[alert addButtonWithTitle:@"好"];
	void (^done)(void) = [completionHandler copy];
	[alert beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse r) {
		done();
		[done release];
	}];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completionHandler {
	NSAlert *alert = [[[NSAlert alloc] init] autorelease];
	alert.messageText = frame.request.URL.host ?: @"";
	alert.informativeText = message ?: @"";
	[alert addButtonWithTitle:@"好"];
	[alert addButtonWithTitle:@"取消"];
	void (^done)(BOOL) = [completionHandler copy];
	[alert beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse r) {
		done(r == NSAlertFirstButtonReturn);
		[done release];
	}];
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))completionHandler {
	// The agent's upload: answer with the files it set up, no dialog.
	if (pendingFiles.count > 0) {
		NSArray *files = parameters.allowsMultipleSelection ? pendingFiles : @[ pendingFiles.firstObject ];
		completionHandler(files);
		[pendingFiles release];
		pendingFiles = nil;
		[self emit:nil];
		return;
	}
	// A paired device holds the tab (§27): nobody is at this screen, so the
	// chooser waits for the device to pick files on this computer (state
	// chooser; remote op files answers it).
	if (remoteBy != nil) {
		[self answerRemoteChooser:nil];
		remoteChooser = [completionHandler copy];
		chooserMultiple = parameters.allowsMultipleSelection;
		chooserDirectories = parameters.allowsDirectories;
		[self emit:nil];
		return;
	}
	// The agent clicked something that opens a chooser without setting files
	// up: a dialog nobody is there to answer would hang the page; close it
	// and let the agent know (state.closedChoosers).
	if (agentActive && !takenOver) {
		completionHandler(nil);
		closedChoosers++;
		[self emit:nil];
		return;
	}
	NSOpenPanel *panel = [NSOpenPanel openPanel];
	panel.canChooseFiles = YES;
	panel.canChooseDirectories = parameters.allowsDirectories;
	panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
	void (^done)(NSArray<NSURL *> *) = [completionHandler copy];
	[panel beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse r) {
		done(r == NSModalResponseOK ? panel.URLs : nil);
		[done release];
	}];
}


#pragma mark WKDownloadDelegate

- (void)webView:(WKWebView *)webView navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
	download.delegate = (id<WKDownloadDelegate>)self;
}

- (void)webView:(WKWebView *)webView navigationResponse:(WKNavigationResponse *)response didBecomeDownload:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
	download.delegate = (id<WKDownloadDelegate>)self;
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response suggestedFilename:(NSString *)suggestedFilename completionHandler:(void (^)(NSURL *))completionHandler API_AVAILABLE(macos(11.3)) {
	NSURL *dest = qiaoBrowserDownloadDestination(suggestedFilename);
	objc_setAssociatedObject(download, &qiaoDownloadDestKey, dest, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	completionHandler(dest);
}

- (void)downloadDidFinish:(WKDownload *)download API_AVAILABLE(macos(11.3)) {
	NSURL *dest = objc_getAssociatedObject(download, &qiaoDownloadDestKey);
	if (dest != nil) {
		[[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[ dest ]];
	}
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData API_AVAILABLE(macos(11.3)) {
	NSURL *dest = objc_getAssociatedObject(download, &qiaoDownloadDestKey);
	if (dest != nil) {
		[[NSFileManager defaultManager] removeItemAtURL:dest error:nil];
	}
	NSLog(@"browser download failed: %@", error.localizedDescription);
}
@end

static NSArray *qiaoBrowserHoleRects(QiaoBrowser *b) {
	return b == nil ? nil : b->holeRects;
}

// A click or key-down of the user's in the page while the agent has it, or
// a remote device holds it (§27): held back from the page, which asks
// whether to take over. YES when held back.
static BOOL qiaoHoldDown(QiaoBrowser *b, NSEvent *event) {
	if (b == nil || b->injecting != 0 || [b isInjectedKey:event]) {
		return NO;
	}
	if (!((b->agentActive && !b->takenOver) || b->remoteBy != nil)) {
		// An ordinary press reaches the page: a mark left from an earlier held
		// one must not eat its release (or, for a key, its key-up).
		switch (event.type) {
		case NSEventTypeLeftMouseDown:
			b->heldMouse = NO;
			break;
		case NSEventTypeRightMouseDown:
			b->heldRight = NO;
			break;
		case NSEventTypeKeyDown:
			[b->heldKeys removeIndex:event.keyCode];
			break;
		default:
			break;
		}
		return NO;
	}
	[b askTakeOver];
	switch (event.type) {
	case NSEventTypeLeftMouseDown:
		b->heldMouse = YES;
		break;
	case NSEventTypeRightMouseDown:
		b->heldRight = YES;
		break;
	case NSEventTypeKeyDown:
		[b->heldKeys addIndex:event.keyCode];
		break;
	default:
		break;
	}
	return YES;
}

// The rest of a held press (drag, up): held back too. ends: the press is over.
static BOOL qiaoHoldRest(QiaoBrowser *b, NSEvent *event, BOOL ends) {
	if (b == nil || b->injecting != 0) {
		return NO;
	}
	switch (event.type) {
	case NSEventTypeLeftMouseDragged:
	case NSEventTypeLeftMouseUp:
		if (!b->heldMouse) {
			return NO;
		}
		if (ends) {
			b->heldMouse = NO;
		}
		return YES;
	case NSEventTypeRightMouseUp:
		if (!b->heldRight) {
			return NO;
		}
		b->heldRight = NO;
		return YES;
	case NSEventTypeKeyUp:
		if (b->heldKeys == nil || ![b->heldKeys containsIndex:event.keyCode]) {
			return NO;
		}
		[b->heldKeys removeIndex:event.keyCode];
		return YES;
	default:
		return NO;
	}
}

static QiaoBrowser *qiaoBrowserFind(NSWindow *window, NSString *ident) {
	return qiaoBrowsers[qiaoBrowserKey(window, ident)];
}

static void qiaoBrowserRemove(NSString *key) {
	QiaoBrowser *b = qiaoBrowsers[key];
	if (b == nil) {
		return;
	}
	[b teardown];
	[qiaoBrowsers removeObjectForKey:key];
}

// Every entry point copies its arguments and runs on the main thread.

void qiaoBrowserShow(void *nsWindow, const char *cid, const char *curl, const char *cprofile, double x, double y, double w, double h) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSString *url = [NSString stringWithUTF8String:curl];
		NSString *profile = [NSString stringWithUTF8String:cprofile];
		dispatch_async(dispatch_get_main_queue(), ^{
			WKWebView *host = qiaoBrowserHost(window);
			if (host == nil) {
				return;
			}
			if (qiaoBrowsers == nil) {
				qiaoBrowsers = [[NSMutableDictionary alloc] init];
			}
			QiaoBrowser *b = qiaoBrowserFind(window, ident);
			BOOL fresh = b == nil;
			if (fresh) {
				b = [[[QiaoBrowser alloc] initWithID:ident host:host profile:profile] autorelease];
				qiaoBrowsers[qiaoBrowserKey(window, ident)] = b;
			}
			[b placeX:x y:y w:w h:h];
			if (fresh && url.length > 0) {
				[b load:url];
			}
			if (fresh) {
				[b emit:nil];
			}
		});
	}
}

void qiaoBrowserHide(void *nsWindow, const char *cid) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		dispatch_async(dispatch_get_main_queue(), ^{
			[qiaoBrowserFind(window, ident) leaveTab];
		});
	}
}

// The page's "仍要访问" (or the agent's allowCertError): trust url's host
// despite its certificate for this run, and load url.
void qiaoBrowserAllowCert(void *nsWindow, const char *cid, const char *curl) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSString *url = [NSString stringWithUTF8String:curl];
		dispatch_async(dispatch_get_main_queue(), ^{
			NSString *host = [NSURL URLWithString:url].host.lowercaseString;
			if (host.length == 0) {
				return;
			}
			if (qiaoCertHosts == nil) {
				qiaoCertHosts = [[NSMutableSet alloc] init];
			}
			[qiaoCertHosts addObject:host];
			[qiaoBrowserFind(window, ident) load:url];
		});
	}
}

void qiaoBrowserLoad(void *nsWindow, const char *cid, const char *curl) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSString *url = [NSString stringWithUTF8String:curl];
		dispatch_async(dispatch_get_main_queue(), ^{
			[qiaoBrowserFind(window, ident) load:url];
		});
	}
}

// cmd: 0 back, 1 forward, 2 reload, 3 stop, 4 freeze, 5 agent on, 6 agent
// off, 7 the user takes over, 8 the user hands back.
void qiaoBrowserCommand(void *nsWindow, const char *cid, int cmd) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		dispatch_async(dispatch_get_main_queue(), ^{
			QiaoBrowser *b = qiaoBrowserFind(window, ident);
			if (b == nil) {
				return;
			}
			switch (cmd) {
			case 0: [b->view goBack]; break;
			case 1: [b->view goForward]; break;
			case 2: [b->view reload]; break;
			case 3: [b->view stopLoading]; break;
			case 4: [b freeze:nil]; break;
			case 5: [b setAgentActive:YES]; break;
			case 6: [b setAgentActive:NO]; break;
			case 7: [b takeOverByUser]; break;
			case 8: [b handBack]; break;
			}
		});
	}
}

// A paired device (named device) takes the tab over from afar (§27).
void qiaoBrowserRemoteHold(void *nsWindow, const char *cid, const char *cdevice) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSString *device = [NSString stringWithUTF8String:cdevice];
		dispatch_async(dispatch_get_main_queue(), ^{
			[qiaoBrowserFind(window, ident) holdRemote:device];
		});
	}
}

// The holding device's page size for the tab (§27); 0×0 puts its own back.
void qiaoBrowserRemoteSize(void *nsWindow, const char *cid, double w, double h, const char *cdevice) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSString *device = [NSString stringWithUTF8String:cdevice];
		dispatch_async(dispatch_get_main_queue(), ^{
			[qiaoBrowserFind(window, ident) remoteSizeW:w h:h by:device];
		});
	}
}

// The page's zoom at the device's size (user 12-11).
void qiaoBrowserRemoteZoom(void *nsWindow, const char *cid, double zoom) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		dispatch_async(dispatch_get_main_queue(), ^{
			[qiaoBrowserFind(window, ident) remoteZoom:zoom];
		});
	}
}

// freeze with the harness dialog's mask colour (sRGB 0-255, alpha 0-1)
// laid over the page at once.
void qiaoBrowserFreeze(void *nsWindow, const char *cid, double r, double g, double b, double a) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		dispatch_async(dispatch_get_main_queue(), ^{
			NSColor *mask = a > 0 ? [NSColor colorWithSRGBRed:r / 255.0 green:g / 255.0 blue:b / 255.0 alpha:a] : nil;
			[qiaoBrowserFind(window, ident) freeze:mask];
		});
	}
}

// holes: count × [x, y, w, h, r] doubles (copied before returning).
void qiaoBrowserClip(void *nsWindow, const char *cid, const double *choles, int count, double r, double g, double b, double a, long long seq) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSMutableArray *list = [NSMutableArray arrayWithCapacity:count];
		for (int i = 0; i < count; i++) {
			const double *h = choles + i * 5;
			[list addObject:@[ @(h[0]), @(h[1]), @(h[2]), @(h[3]), @(h[4]) ]];
		}
		NSArray *next = [list copy];
		dispatch_async(dispatch_get_main_queue(), ^{
			NSColor *mask = a > 0 ? [NSColor colorWithSRGBRed:r / 255.0 green:g / 255.0 blue:b / 255.0 alpha:a] : nil;
			[qiaoBrowserFind(window, ident) clipHoles:next dim:mask seq:seq];
			[next release];
		});
	}
}

void qiaoBrowserClose(void *nsWindow, const char *cid) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		dispatch_async(dispatch_get_main_queue(), ^{
			qiaoBrowserRemove(qiaoBrowserKey(window, ident));
		});
	}
}

void qiaoBrowserSetProfile(void *nsWindow, const char *cid, const char *cprofile) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSString *profile = [NSString stringWithUTF8String:cprofile];
		dispatch_async(dispatch_get_main_queue(), ^{
			[qiaoBrowserFind(window, ident) useProfile:profile];
		});
	}
}

// A profile is deleted: its tabs move to fallback, then its store (cookies,
// storage, cache) is removed from disk once WebKit has let go of it.
void qiaoBrowserDropProfile(const char *cprofile, const char *cfallback) {
	@autoreleasepool {
		NSString *profile = [NSString stringWithUTF8String:cprofile];
		NSString *fallback = [NSString stringWithUTF8String:cfallback];
		dispatch_async(dispatch_get_main_queue(), ^{
			for (QiaoBrowser *b in [qiaoBrowsers allValues]) {
				if ([b->profile isEqualToString:profile]) {
					[b useProfile:fallback];
				}
			}
			if (@available(macOS 14.0, *)) {
				NSUUID *uuid = [[[NSUUID alloc] initWithUUIDString:profile] autorelease];
				if (uuid == nil) {
					return;
				}
				dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
					[WKWebsiteDataStore removeDataStoreForIdentifier:uuid completionHandler:^(NSError *error) {
						if (error != nil) {
							NSLog(@"qiao browser: remove profile %@: %@", uuid, error);
						}
					}];
				});
			}
		});
	}
}

// The content world browser_agent.js runs in, kept for the life of the app.
// WebKit tears a world down, globals and all, as soon as its WKContentWorld
// is deallocated; taking a fresh autoreleased one per call gave every call an
// empty world, so the ref table observe filled was gone by the next call
// (Qiao's report 2026-11-02, round two).
API_AVAILABLE(macos(11.0))
static WKContentWorld *qiaoAgentWorld(void) {
	static WKContentWorld *world;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		world = [[WKContentWorld worldWithName:@"qiao-agent"] retain];
	});
	return world;
}

// A copy of a value from the page that JSON can carry: strings with a lone
// surrogate (half an emoji, cut by the page or by a script) get U+FFFD in its
// place, numbers / null / arrays / objects are kept, anything else becomes
// its description. Page text is the web's, not ours: one bad character must
// not fail the whole reply.
static id qiaoJSONSafe(id value) {
	if (value == nil || value == [NSNull null] || [value isKindOfClass:[NSNumber class]]) {
		return value ?: [NSNull null];
	}
	if ([value isKindOfClass:[NSString class]]) {
		NSString *s = value;
		NSUInteger n = s.length;
		BOOL bad = NO;
		for (NSUInteger i = 0; i < n && !bad; i++) {
			unichar c = [s characterAtIndex:i];
			if (CFStringIsSurrogateHighCharacter(c)) {
				if (i + 1 < n && CFStringIsSurrogateLowCharacter([s characterAtIndex:i + 1])) {
					i++;
				} else {
					bad = YES;
				}
			} else if (CFStringIsSurrogateLowCharacter(c)) {
				bad = YES;
			}
		}
		if (!bad) {
			return s;
		}
		NSMutableString *out = [NSMutableString stringWithCapacity:n];
		for (NSUInteger i = 0; i < n; i++) {
			unichar c = [s characterAtIndex:i];
			if (CFStringIsSurrogateHighCharacter(c) && i + 1 < n && CFStringIsSurrogateLowCharacter([s characterAtIndex:i + 1])) {
				unichar pair[2] = { c, [s characterAtIndex:i + 1] };
				[out appendString:[NSString stringWithCharacters:pair length:2]];
				i++;
			} else if (CFStringIsSurrogateHighCharacter(c) || CFStringIsSurrogateLowCharacter(c)) {
				[out appendString:@"\uFFFD"];
			} else {
				[out appendString:[NSString stringWithCharacters:&c length:1]];
			}
		}
		return out;
	}
	if ([value isKindOfClass:[NSArray class]]) {
		NSMutableArray *out = [NSMutableArray arrayWithCapacity:[value count]];
		for (id item in value) {
			[out addObject:qiaoJSONSafe(item)];
		}
		return out;
	}
	if ([value isKindOfClass:[NSDictionary class]]) {
		NSMutableDictionary *out = [NSMutableDictionary dictionaryWithCapacity:[value count]];
		for (id key in value) {
			out[[key description]] = qiaoJSONSafe(value[key]);
		}
		return out;
	}
	return [value description] ?: [NSNull null];
}

static void qiaoBrowserReply(long long req, NSDictionary *answer) {
	id safe = qiaoJSONSafe(answer);
	NSString *json = nil;
	if (![NSJSONSerialization isValidJSONObject:safe]) {
		json = @"{\"ok\":false,\"error\":\"reply_not_json：页面返回的结果不是能转成 JSON 的对象\"}";
	} else {
		NSError *err = nil;
		NSData *data = [NSJSONSerialization dataWithJSONObject:safe options:0 error:&err];
		if (data == nil) {
			NSDictionary *fail = @{ @"ok": @NO, @"error": [NSString stringWithFormat:@"reply_encode_failed：页面返回的结果编码失败（%@）", err.localizedDescription ?: @"unknown"] };
			data = [NSJSONSerialization dataWithJSONObject:fail options:0 error:nil];
		}
		json = data == nil ? @"{\"ok\":false,\"error\":\"reply_encode_failed\"}" : [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] autorelease];
	}
	qiaoBrowserGoReply(req, (char *)json.UTF8String);
}

static NSDictionary *qiaoBrowserFail(NSString *message) {
	return @{ @"ok": @NO, @"error": message ?: @"" };
}

// One agent op on a view, answered through qiaoBrowserGoReply(req, json):
//   eval     payload is an async function body, run in the "qiao-agent"
//            content world so page scripts cannot reach it
//   frames   the cross-origin frames the frame script reported: [{id, url}]
//   evalFrame payload {frame, body}: eval inside that frame
//   state    url, title, loading, history, visible
//   click    payload {x, y, human}: virtual mouse click (answers when done)
//   type     payload {text, human}: virtual typing into the focused field
//   ocr      text read off a screenshot of the visible page, with positions
//   key      payload {key}: virtual key press
//   snapshot JPEG of the visible page {data, width, height}
void qiaoBrowserAgent(void *nsWindow, const char *cview, long long req, const char *cop, const char *cpayload) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cview];
		NSString *op = [NSString stringWithUTF8String:cop];
		NSString *payload = [NSString stringWithUTF8String:cpayload];
		dispatch_async(dispatch_get_main_queue(), ^{
			QiaoBrowser *b = qiaoBrowserFind(window, ident);
			if (b == nil) {
				qiaoBrowserReply(req, qiaoBrowserFail(@"no-view"));
				return;
			}
			if ([op isEqualToString:@"state"]) {
				qiaoBrowserReply(req, @{ @"ok": @YES, @"value": [b state] });
				return;
			}
			if ([op isEqualToString:@"eval"]) {
				if (@available(macOS 11.0, *)) {
					WKContentWorld *world = qiaoAgentWorld();
					[b->view callAsyncJavaScript:payload arguments:nil inFrame:nil inContentWorld:world completionHandler:^(id result, NSError *error) {
						if (error != nil) {
							NSString *message = error.userInfo[@"WKJavaScriptExceptionMessage"] ?: error.localizedDescription;
							qiaoBrowserReply(req, qiaoBrowserFail(message));
							return;
						}
						qiaoBrowserReply(req, @{ @"ok": @YES, @"value": result ?: [NSNull null] });
					}];
				} else {
					qiaoBrowserReply(req, qiaoBrowserFail(@"需要 macOS 11 或更新"));
				}
				return;
			}
			if ([op isEqualToString:@"frames"]) {
				qiaoBrowserReply(req, @{ @"ok": @YES, @"value": [b frameList] });
				return;
			}
			if ([op isEqualToString:@"evalFrame"]) {
				NSDictionary *args = [NSJSONSerialization JSONObjectWithData:[payload dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
				NSString *fid = [args isKindOfClass:[NSDictionary class]] && [args[@"frame"] isKindOfClass:[NSString class]] ? args[@"frame"] : @"";
				NSString *body = [args isKindOfClass:[NSDictionary class]] && [args[@"body"] isKindOfClass:[NSString class]] ? args[@"body"] : nil;
				WKFrameInfo *info = [b frameInfo:fid];
				if (body == nil || info == nil) {
					qiaoBrowserReply(req, qiaoBrowserFail(@"frame/gone：这个内嵌页已经不在了"));
					return;
				}
				if (@available(macOS 11.0, *)) {
					[b->view callAsyncJavaScript:body arguments:nil inFrame:info inContentWorld:qiaoAgentWorld() completionHandler:^(id result, NSError *error) {
						if (error != nil) {
							// The frame went away without saying so (WKErrorJavaScriptInvalidFrameTarget): drop it.
							if ([error.domain isEqualToString:WKErrorDomain] && error.code == WKErrorJavaScriptInvalidFrameTarget) {
								[b dropFrame:fid];
							}
							NSString *message = error.userInfo[@"WKJavaScriptExceptionMessage"] ?: error.localizedDescription;
							qiaoBrowserReply(req, qiaoBrowserFail(message));
							return;
						}
						qiaoBrowserReply(req, @{ @"ok": @YES, @"value": result ?: [NSNull null] });
					}];
				} else {
					qiaoBrowserReply(req, qiaoBrowserFail(@"需要 macOS 11 或更新"));
				}
				return;
			}
			if ([op isEqualToString:@"ocr"]) {
				[b recognize:^(NSArray *boxes, NSString *failure) {
					qiaoBrowserReply(req, boxes != nil ? @{ @"ok": @YES, @"value": boxes } : qiaoBrowserFail(failure));
				}];
				return;
			}
			if ([op isEqualToString:@"snapshot"]) {
				NSDictionary *opts = payload.length > 0 ? [NSJSONSerialization JSONObjectWithData:[payload dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil] : nil;
				NSArray *marks = [opts isKindOfClass:[NSDictionary class]] && [opts[@"marks"] isKindOfClass:[NSArray class]] ? opts[@"marks"] : @[];
				BOOL sharp = [opts isKindOfClass:[NSDictionary class]] && [opts[@"sharp"] isEqual:@YES];
				[b snapshotMarked:marks sharp:sharp done:^(NSString *base64, NSInteger width, NSInteger height, CGFloat viewWidth, NSInteger marked) {
					if (base64 == nil) {
						qiaoBrowserReply(req, qiaoBrowserFail(@"截图失败（标签可能不在屏幕上）"));
						return;
					}
					qiaoBrowserReply(req, @{ @"ok": @YES, @"value": @{ @"data": base64, @"width": @(width), @"height": @(height), @"viewWidth": @(viewWidth), @"marked": @(marked) } });
				}];
				return;
			}
			NSDictionary *args = [NSJSONSerialization JSONObjectWithData:[payload dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
			if (![args isKindOfClass:[NSDictionary class]]) {
				qiaoBrowserReply(req, qiaoBrowserFail(@"bad payload"));
				return;
			}
			BOOL human = [args[@"human"] boolValue];
			NSDictionary *sent = @{ @"ok": @YES, @"value": @{ @"method": human ? @"human" : @"native" } };
			NSString *blocked = nil;
			if ([op isEqualToString:@"click"]) {
				NSPoint at = NSMakePoint([args[@"x"] doubleValue], [args[@"y"] doubleValue]);
				blocked = [b clickAt:at human:human done:^{
					qiaoBrowserReply(req, sent);
				}];
			} else if ([op isEqualToString:@"hover"]) {
				NSPoint at = NSMakePoint([args[@"x"] doubleValue], [args[@"y"] doubleValue]);
				blocked = [b hoverAt:at human:human done:^{
					qiaoBrowserReply(req, sent);
				}];
			} else if ([op isEqualToString:@"drag"]) {
				NSDictionary *fp = [args[@"from"] isKindOfClass:[NSDictionary class]] ? args[@"from"] : @{};
				NSDictionary *tp = [args[@"to"] isKindOfClass:[NSDictionary class]] ? args[@"to"] : @{};
				NSPoint from = NSMakePoint([fp[@"x"] doubleValue], [fp[@"y"] doubleValue]);
				NSPoint to = NSMakePoint([tp[@"x"] doubleValue], [tp[@"y"] doubleValue]);
				blocked = [b dragFrom:from to:to steps:[args[@"steps"] intValue] duration:[args[@"durationMs"] doubleValue] / 1000 human:human done:^{
					qiaoBrowserReply(req, sent);
				}];
			} else if ([op isEqualToString:@"type"]) {
				NSString *text = [args[@"text"] isKindOfClass:[NSString class]] ? args[@"text"] : @"";
				if ([args[@"whole"] boolValue]) {
					// Long or machine text the page did not take as a paste:
					// committed in one go, as an input method commits.
					blocked = [b inputBlocked];
					if (blocked == nil) {
						[(id<NSTextInputClient>)b->view insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
						qiaoBrowserReply(req, @{ @"ok": @YES, @"value": @{ @"method": @"insert" } });
					}
				} else {
					blocked = [b typeText:text human:human done:^{
						qiaoBrowserReply(req, sent);
					}];
				}
			} else if ([op isEqualToString:@"key"]) {
				blocked = [b pressKey:[args[@"key"] description]];
				if (blocked == nil) {
					qiaoBrowserReply(req, sent);
				}
			} else if ([op isEqualToString:@"files"]) {
				NSMutableArray *urls = [NSMutableArray array];
				for (id path in [args[@"paths"] isKindOfClass:[NSArray class]] ? args[@"paths"] : @[]) {
					if ([path isKindOfClass:[NSString class]]) {
						[urls addObject:[NSURL fileURLWithPath:path]];
					}
				}
				[b->pendingFiles release];
				b->pendingFiles = urls.count > 0 ? [urls copy] : nil;
				qiaoBrowserReply(req, @{ @"ok": @YES, @"value": @{ @"pending": @(urls.count) } });
			} else if ([op isEqualToString:@"chooser"]) {
				NSMutableArray *urls = [NSMutableArray array];
				for (id path in [args[@"paths"] isKindOfClass:[NSArray class]] ? args[@"paths"] : @[]) {
					if ([path isKindOfClass:[NSString class]]) {
						[urls addObject:[NSURL fileURLWithPath:path]];
					}
				}
				if ([b answerRemoteChooser:urls]) {
					qiaoBrowserReply(req, @{ @"ok": @YES, @"value": @{ @"files": @(urls.count) } });
				} else {
					qiaoBrowserReply(req, @{ @"ok": @NO, @"error": @"remote/no-chooser：网页现在没有在要文件" });
				}
			} else if ([op isEqualToString:@"focus"]) {
				blocked = [b lendFocus:[args[@"on"] boolValue] delay:[args[@"delay"] doubleValue]];
				if (blocked == nil) {
					qiaoBrowserReply(req, @{ @"ok": @YES, @"value": @{} });
				}
			} else if ([op isEqualToString:@"pointer"]) {
				NSString *phase = [args[@"phase"] isKindOfClass:[NSString class]] ? args[@"phase"] : @"move";
				blocked = [b pointer:phase at:NSMakePoint([args[@"x"] doubleValue], [args[@"y"] doubleValue])];
				if (blocked == nil) {
					qiaoBrowserReply(req, sent);
				}
			} else if ([op isEqualToString:@"wheel"]) {
				blocked = [b wheelBy:[args[@"dy"] doubleValue] up:[args[@"up"] boolValue] done:^{
					qiaoBrowserReply(req, sent);
				}];
			} else {
				blocked = @"unknown-op";
			}
			if (blocked != nil) {
				qiaoBrowserReply(req, qiaoBrowserFail(blocked));
			}
		});
	}
}

// A page for an agent whose session is not on screen (a scheduled run, a
// session the user is not looking at): no tab, straight into the parking
// window at w×h. When the session's tab appears later, qiaoBrowserRekey
// hands the page to it.
void qiaoBrowserShowBackground(void *nsWindow, const char *cid, const char *curl, const char *cprofile, double w, double h) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *ident = [NSString stringWithUTF8String:cid];
		NSString *url = [NSString stringWithUTF8String:curl];
		NSString *profile = [NSString stringWithUTF8String:cprofile];
		dispatch_async(dispatch_get_main_queue(), ^{
			WKWebView *host = qiaoBrowserHost(window);
			if (host == nil) {
				return;
			}
			if (qiaoBrowsers == nil) {
				qiaoBrowsers = [[NSMutableDictionary alloc] init];
			}
			QiaoBrowser *b = qiaoBrowserFind(window, ident);
			BOOL fresh = b == nil;
			if (fresh) {
				b = [[[QiaoBrowser alloc] initWithID:ident host:host profile:profile] autorelease];
				qiaoBrowsers[qiaoBrowserKey(window, ident)] = b;
				b->view.frame = NSMakeRect(0, 0, w, h);
			}
			[b park];
			if (fresh && url.length > 0) {
				[b load:url];
			}
			[b emit:nil];
		});
	}
}

// Gives the page known as from to the tab to: a background page the user
// can now see in the session's sidebar (or, in Bot mode, the Bot page's
// browser column).
void qiaoBrowserRekey(void *nsWindow, const char *cfrom, const char *cto) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		NSString *from = [NSString stringWithUTF8String:cfrom];
		NSString *to = [NSString stringWithUTF8String:cto];
		dispatch_async(dispatch_get_main_queue(), ^{
			QiaoBrowser *b = qiaoBrowserFind(window, from);
			if (b == nil) {
				return;
			}
			// The tab's own show can get here first (Wails handles each page
			// message on its own goroutine): the tab then has an empty view of
			// its own. The background page wins and takes that view's place.
			QiaoBrowser *made = qiaoBrowserFind(window, to);
			BOOL shown = NO;
			NSRect frame = NSZeroRect;
			if (made != nil) {
				shown = made->onTab && !made->view.hidden;
				frame = made->view.frame;
				qiaoBrowserRemove(qiaoBrowserKey(window, to));
			}
			[[b retain] autorelease];
			[qiaoBrowsers removeObjectForKey:qiaoBrowserKey(window, from)];
			[b->ident release];
			b->ident = [to copy];
			qiaoBrowsers[qiaoBrowserKey(window, to)] = b;
			NSView *parent = b->host.superview;
			if (shown && parent != nil) {
				// Where the tab's view was: the page only sends its place again
				// when it changes.
				b->onTab = YES;
				if (b->parked) {
					qiaoOcclusionDetection(b->view, YES);
					qiaoParkingVacate();
				}
				b->parked = NO;
				[b->view removeFromSuperview];
				[parent addSubview:b->view positioned:NSWindowAbove relativeTo:b->host];
				b->view.frame = frame;
				b->view.hidden = NO;
				[b showGlow];
			}
			// bg-… became bot-…: still a Bot page, laid out the same.
			[b fitLayout];
			[b emit:nil];
		});
	}
}


void qiaoBrowserReset(void *nsWindow) {
	@autoreleasepool {
		NSWindow *window = (__bridge NSWindow *)nsWindow;
		dispatch_async(dispatch_get_main_queue(), ^{
			NSString *prefix = [NSString stringWithFormat:@"%p|", window];
			for (NSString *key in [qiaoBrowsers allKeys]) {
				if ([key hasPrefix:prefix]) {
					qiaoBrowserRemove(key);
				}
			}
		});
	}
}
*/
import "C"

const (
	browserCmdBack = iota
	browserCmdForward
	browserCmdReload
	browserCmdStop
	browserCmdFreeze
	browserCmdAgentOn
	browserCmdAgentOff
	browserCmdTakeOver
	browserCmdHandBack
)

func init() {
	browserNativeImpl = darwinBrowserNative{}
	src := C.CString(browserScrollbarJS)
	defer C.free(unsafe.Pointer(src))
	C.qiaoBrowserSetPageScript(src)
}

type darwinBrowserNative struct{}

func (darwinBrowserNative) evalHost(win application.Window, js string) {
	ns := win.NativeWindow()
	if ns == nil {
		return
	}
	src := C.CString(js)
	defer C.free(unsafe.Pointer(src))
	C.qiaoEvalJS(ns, src)
}

func (darwinBrowserNative) agent(win application.Window, view string, req int64, op, payload string) {
	ns := win.NativeWindow()
	if ns == nil {
		browserAgents.Reply(req, `{"ok":false,"error":"no-view"}`)
		return
	}
	cview := C.CString(view)
	cop := C.CString(op)
	cpayload := C.CString(payload)
	defer C.free(unsafe.Pointer(cview))
	defer C.free(unsafe.Pointer(cop))
	defer C.free(unsafe.Pointer(cpayload))
	C.qiaoBrowserAgent(ns, cview, C.longlong(req), cop, cpayload)
}

func (darwinBrowserNative) profilesSupported() bool {
	return C.qiaoBrowserProfilesSupported() != 0
}

func (darwinBrowserNative) dropProfile(profile, fallback string) {
	p := C.CString(profile)
	f := C.CString(fallback)
	defer C.free(unsafe.Pointer(p))
	defer C.free(unsafe.Pointer(f))
	C.qiaoBrowserDropProfile(p, f)
}

func (darwinBrowserNative) command(win application.Window, req browserRequest) {
	if win != nil {
		nativeBrowser(win, req)
	}
}

// darwinClip hands a clip (or show) request's cut-outs and mask colour to
// the tab's view.
func darwinClip(ns unsafe.Pointer, id *C.char, req browserRequest) {
	holes, ok := browserHoles(req.Holes)
	if !ok {
		return
	}
	r, g, b, a, dimmed := browserDim(req.Dim)
	if !dimmed {
		a = 0
	}
	flat := make([]C.double, 0, len(holes)*5+1)
	for _, h := range holes {
		flat = append(flat, C.double(h.X), C.double(h.Y), C.double(h.W), C.double(h.H), C.double(h.R))
	}
	// cgo may not take a pointer to an empty slice's element.
	flat = append(flat, 0)
	C.qiaoBrowserClip(ns, id, &flat[0], C.int(len(holes)), C.double(r), C.double(g), C.double(b), C.double(a), C.longlong(req.Seq))
}

// nativeBrowser runs one Browser tab request on the window's native views.
// The C side hops to the main thread itself.
func nativeBrowser(win application.Window, req browserRequest) {
	ns := win.NativeWindow()
	if ns == nil {
		return
	}
	if req.Op == browserOpReset {
		C.qiaoBrowserReset(ns)
		return
	}
	id := C.CString(req.ID)
	defer C.free(unsafe.Pointer(id))
	switch req.Op {
	case browserOpShow:
		u := C.CString(req.URL)
		defer C.free(unsafe.Pointer(u))
		p := C.CString(browserProfileStore.storeFor(req.Profile))
		defer C.free(unsafe.Pointer(p))
		C.qiaoBrowserShow(ns, id, u, p, C.double(req.X), C.double(req.Y), C.double(req.W), C.double(req.H))
		// After the show on the same queue: a fresh view takes the cut-outs.
		darwinClip(ns, id, req)
	case browserOpClip:
		darwinClip(ns, id, req)
	case browserOpHide:
		C.qiaoBrowserHide(ns, id)
	case browserOpLoad:
		u := C.CString(req.URL)
		defer C.free(unsafe.Pointer(u))
		C.qiaoBrowserLoad(ns, id, u)
	case browserOpCertAllow:
		u := C.CString(req.URL)
		defer C.free(unsafe.Pointer(u))
		C.qiaoBrowserAllowCert(ns, id, u)
	case browserOpBack:
		C.qiaoBrowserCommand(ns, id, browserCmdBack)
	case browserOpForward:
		C.qiaoBrowserCommand(ns, id, browserCmdForward)
	case browserOpReload:
		C.qiaoBrowserCommand(ns, id, browserCmdReload)
	case browserOpStop:
		C.qiaoBrowserCommand(ns, id, browserCmdStop)
	case browserOpFreeze:
		r, g, b, a, ok := browserDim(req.Dim)
		if !ok {
			a = 0
		}
		C.qiaoBrowserFreeze(ns, id, C.double(r), C.double(g), C.double(b), C.double(a))
	case browserOpAgentOn:
		C.qiaoBrowserCommand(ns, id, browserCmdAgentOn)
	case browserOpAgentOff:
		C.qiaoBrowserCommand(ns, id, browserCmdAgentOff)
	case browserOpTakeOver:
		C.qiaoBrowserCommand(ns, id, browserCmdTakeOver)
	case browserOpBackground:
		u := C.CString(req.URL)
		defer C.free(unsafe.Pointer(u))
		p := C.CString(browserProfileStore.storeFor(req.Profile))
		defer C.free(unsafe.Pointer(p))
		C.qiaoBrowserShowBackground(ns, id, u, p, C.double(req.W), C.double(req.H))
	case browserOpRekey:
		to := C.CString(req.Name)
		defer C.free(unsafe.Pointer(to))
		C.qiaoBrowserRekey(ns, id, to)
	case browserOpProfileSwitch:
		p := C.CString(browserProfileStore.storeFor(req.Profile))
		defer C.free(unsafe.Pointer(p))
		C.qiaoBrowserSetProfile(ns, id, p)
	case browserOpHandBack:
		C.qiaoBrowserCommand(ns, id, browserCmdHandBack)
	case browserOpRemoteHold:
		d := C.CString(req.Name)
		defer C.free(unsafe.Pointer(d))
		C.qiaoBrowserRemoteHold(ns, id, d)
	case browserOpRemoteSize:
		d := C.CString(req.Name)
		defer C.free(unsafe.Pointer(d))
		C.qiaoBrowserRemoteSize(ns, id, C.double(req.W), C.double(req.H), d)
	case browserOpRemoteZoom:
		C.qiaoBrowserRemoteZoom(ns, id, C.double(req.W))
	case browserOpClose:
		C.qiaoBrowserClose(ns, id)
	}
}
