//go:build darwin

package main

import (
	"math"
	"runtime"
	"sync"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

// Mac 上截窗口里的一块（纯 Go，系统库按名字动态加载，和 ort_unix.go 一样）。
//
// 首选 CoreGraphics 的 CGWindowListCreateImage：按窗口号只截那个窗口（别的窗口挡着也截得到它自己），
// 范围用屏幕上的点（窗口位置 + 窗口里的点）。SDK 从 macOS 15 起把它标成不可用，但运行库里还有这个符号时照样用；
// 没有这个符号、拿回空图（null、宽高 0、整张全透明）时退到 ScreenCaptureKit 的 SCScreenshotManager（macOS 14 起有），
// 和 dsh-cua 截窗口的做法一样（只截这个窗口、不带阴影和子窗口、不画指针），只是用 sourceRect 只要这一块。
//
// 窗口号是 CGWindowID（dsh-cua 的 windowId：kCGWindowNumber 的十进制字符串，它截图时也按这个号找 SCWindow）。
// 窗口位置读 CGWindowListCopyWindowInfo 的 kCGWindowBounds：和 dsh-cua 给宿主的窗口 bounds 是同一个来源，
// 所以「窗口里的点」两边一致。
//
// 只在宿主发 op "region" 时才加载、才截；测试里不截（region_test.go 注入程序画的帧，grab_darwin_test.go 只查符号在不在）。

type cgPoint struct{ X, Y float64 }
type cgSize struct{ W, H float64 }
type cgRect struct {
	Origin cgPoint
	Size   cgSize
}

const (
	cgListIncludingWindow   = 1 << 3 // kCGWindowListOptionIncludingWindow
	cgImageIgnoreFraming    = 1 << 0 // kCGWindowImageBoundsIgnoreFraming
	cgImageBestResolution   = 1 << 3 // kCGWindowImageBestResolution
	frameworkCoreGraphics   = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"
	frameworkCoreFoundation = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
	frameworkCaptureKit     = "/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit"
)

type macCG struct {
	copyWindowInfo func(opt, id uint32) uintptr
	rectFromDict   func(dict uintptr, r *cgRect) bool
	createImage    func(r cgRect, listOpt, id, imageOpt uint32) uintptr // 运行库里没有这个符号时是 nil
	preflight      func() bool
	imgW, imgH     func(img uintptr) uintptr
	imgBPR         func(img uintptr) uintptr
	imgBPP, imgBPC func(img uintptr) uintptr
	imgInfo        func(img uintptr) uint32
	imgProvider    func(img uintptr) uintptr
	providerCopy   func(p uintptr) uintptr
	dataPtr        func(d uintptr) uintptr
	dataLen        func(d uintptr) int
	arrCount       func(a uintptr) int
	arrAt          func(a uintptr, i int) uintptr
	dictGet        func(d, key uintptr) uintptr
	release        func(p uintptr)
	retain         func(p uintptr) uintptr
	keyBounds      uintptr // kCGWindowBounds（CFStringRef）
}

var (
	macOnce sync.Once
	macLib  *macCG
	macErr  error
)

// macSymbols：截图要用的符号，createImage 那个可以没有。
var macSymbols = []string{
	"CGWindowListCopyWindowInfo", "CGRectMakeWithDictionaryRepresentation", "CGPreflightScreenCaptureAccess",
	"CGImageGetWidth", "CGImageGetHeight", "CGImageGetBytesPerRow", "CGImageGetBitsPerPixel", "CGImageGetBitsPerComponent",
	"CGImageGetBitmapInfo", "CGImageGetDataProvider", "CGDataProviderCopyData", "kCGWindowBounds",
}

// loadMac：打开系统库、查好符号（不调用任何截图的函数）。
func loadMac() (*macCG, error) {
	macOnce.Do(func() {
		unsupported := func(why string) { macErr = &grabErr{"unsupported", "这台电脑截不了：" + why} }
		cg, err := purego.Dlopen(frameworkCoreGraphics, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			unsupported("没有 CoreGraphics")
			return
		}
		cf, err := purego.Dlopen(frameworkCoreFoundation, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			unsupported("没有 CoreFoundation")
			return
		}
		m := &macCG{}
		bind := func(lib uintptr, fn any, name string) bool {
			p, err := purego.Dlsym(lib, name)
			if err != nil || p == 0 {
				unsupported("没有 " + name)
				return false
			}
			purego.RegisterFunc(fn, p)
			return true
		}
		ok := bind(cg, &m.copyWindowInfo, "CGWindowListCopyWindowInfo") &&
			bind(cg, &m.rectFromDict, "CGRectMakeWithDictionaryRepresentation") &&
			bind(cg, &m.preflight, "CGPreflightScreenCaptureAccess") &&
			bind(cg, &m.imgW, "CGImageGetWidth") && bind(cg, &m.imgH, "CGImageGetHeight") &&
			bind(cg, &m.imgBPR, "CGImageGetBytesPerRow") && bind(cg, &m.imgBPP, "CGImageGetBitsPerPixel") &&
			bind(cg, &m.imgBPC, "CGImageGetBitsPerComponent") && bind(cg, &m.imgInfo, "CGImageGetBitmapInfo") &&
			bind(cg, &m.imgProvider, "CGImageGetDataProvider") && bind(cg, &m.providerCopy, "CGDataProviderCopyData") &&
			bind(cf, &m.dataPtr, "CFDataGetBytePtr") && bind(cf, &m.dataLen, "CFDataGetLength") &&
			bind(cf, &m.arrCount, "CFArrayGetCount") && bind(cf, &m.arrAt, "CFArrayGetValueAtIndex") &&
			bind(cf, &m.dictGet, "CFDictionaryGetValue") && bind(cf, &m.release, "CFRelease") && bind(cf, &m.retain, "CFRetain")
		if !ok {
			return
		}
		// kCGWindowBounds 是个全局变量：符号的地址处放着那个 CFStringRef。
		p, err := purego.Dlsym(cg, "kCGWindowBounds")
		if err != nil || p == 0 {
			unsupported("没有 kCGWindowBounds")
			return
		}
		m.keyBounds = *(*uintptr)(asPtr(p))
		// 首选的截图函数：macOS 15 起的 SDK 标成不可用，运行库里可能还有。没有就只用退路。
		if p, err := purego.Dlsym(cg, "CGWindowListCreateImage"); err == nil && p != 0 {
			purego.RegisterFunc(&m.createImage, p)
		}
		macLib = m
	})
	return macLib, macErr
}

type macGrab struct{}

// sysGrab：真截屏的那一层（只在宿主发 op "region" 时用）。
var sysGrab grabber = macGrab{}

// permitted：有没有录屏权限（只查，不弹框；系统库打不开回 unsupported）。
func (macGrab) permitted() error {
	m, err := loadMac()
	if err != nil {
		return err
	}
	if !m.preflight() {
		return errNoPermit
	}
	return nil
}

func (macGrab) window(id uint32) (winRect, error) {
	m, err := loadMac()
	if err != nil {
		return winRect{}, err
	}
	arr := m.copyWindowInfo(cgListIncludingWindow, id)
	if arr == 0 {
		return winRect{}, errNoWindow
	}
	defer m.release(arr)
	if m.arrCount(arr) < 1 {
		return winRect{}, errNoWindow
	}
	b := m.dictGet(m.arrAt(arr, 0), m.keyBounds)
	var r cgRect
	if b == 0 || !m.rectFromDict(b, &r) {
		return winRect{}, errNoWindow
	}
	return winRect{r.Origin.X, r.Origin.Y, r.Size.W, r.Size.H}, nil
}

func (macGrab) capture(id uint32, win winRect, r [4]float64, deadline time.Time) (*rgb, float64, error) {
	m, err := loadMac()
	if err != nil {
		return nil, 0, err
	}
	if !m.preflight() {
		return nil, 0, errNoPermit
	}
	if m.createImage != nil {
		// 范围是屏幕上的点（左上角是主屏左上角，往下是 y 正）：窗口位置加窗口里的点。
		// 这个函数是同步的：卡住时由 grabRegion 的 regionBudget 兜底（回 timeout，后面的请求在它回来前也回 timeout）。
		src := cgRect{cgPoint{win.x + r[0], win.y + r[1]}, cgSize{r[2], r[3]}}
		if img := m.createImage(src, cgListIncludingWindow, id, cgImageIgnoreFraming|cgImageBestResolution); img != 0 {
			out, err := m.pixels(img)
			m.release(img)
			if err == nil {
				return out, 0, nil // 每点几像素按图的宽算（窗口可能跨屏，事先不知道）
			}
		}
	}
	return m.captureKit(id, win, r, deadline)
}

// pixels：CGImage 的像素拷出来变成 rgb（按 bitmapInfo 认 BGRA / RGBA，按 bytesPerRow 走行）。整张全透明算空图。
func (m *macCG) pixels(img uintptr) (*rgb, error) {
	w, h, bpr := int(m.imgW(img)), int(m.imgH(img)), int(m.imgBPR(img))
	if w < 1 || h < 1 {
		return nil, errEmptyShot
	}
	if m.imgBPP(img) != 32 || m.imgBPC(img) != 8 {
		return nil, &grabErr{"format", "像素格式不认得"}
	}
	order, ok := cgOrder(m.imgInfo(img))
	if !ok {
		return nil, &grabErr{"format", "像素格式不认得"}
	}
	prov := m.imgProvider(img)
	if prov == 0 {
		return nil, errEmptyShot
	}
	data := m.providerCopy(prov)
	if data == 0 {
		return nil, errEmptyShot
	}
	defer m.release(data)
	n, p := m.dataLen(data), m.dataPtr(data)
	if p == 0 || n < bpr*(h-1)+w*4 {
		return nil, errEmptyShot
	}
	out, empty := packedToRGB(unsafe.Slice((*byte)(asPtr(p)), n), w, h, bpr, order)
	if empty {
		return nil, errEmptyShot
	}
	return out, nil
}

// 退路：ScreenCaptureKit（macOS 14 起）。
type macKit struct {
	content, filter, config, manager                                      objc.Class
	getContent, windows, count, at, windowID, frame, alloc, initWindow    objc.SEL
	newObj, scale, setW, setH, setSource, setCursor, setShadows, setChild objc.SEL
	capture, responds, retain, release                                    objc.SEL
	poolPush                                                              func() uintptr
	poolPop                                                               func(uintptr)

	mu          sync.Mutex
	pausedUntil time.Time          // 超时过一次：这之前不再用它（系统那边卡着，再叫也是白等）
	known       map[uint32]objc.ID // 找到过的 SCWindow（retain 着）：不用每次把全部窗口列一遍
}

// kitPause：ScreenCaptureKit 超时一次后停用多久。
const kitPause = 60 * time.Second

// kitCacheMax：最多记几个 SCWindow，满了全部放掉重来。
const kitCacheMax = 32

var (
	kitOnce sync.Once
	kitLib  *macKit
)

func loadKit() *macKit {
	kitOnce.Do(func() {
		if _, err := purego.Dlopen(frameworkCaptureKit, purego.RTLD_NOW|purego.RTLD_GLOBAL); err != nil {
			return
		}
		lib, err := purego.Dlopen("/usr/lib/libobjc.A.dylib", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		k := &macKit{
			content: objc.GetClass("SCShareableContent"), filter: objc.GetClass("SCContentFilter"),
			config: objc.GetClass("SCStreamConfiguration"), manager: objc.GetClass("SCScreenshotManager"),
			known: map[uint32]objc.ID{},
		}
		if k.content == 0 || k.filter == 0 || k.config == 0 || k.manager == 0 {
			return // macOS 14 以前没有 SCScreenshotManager
		}
		sel := objc.RegisterName
		k.getContent = sel("getShareableContentExcludingDesktopWindows:onScreenWindowsOnly:completionHandler:")
		k.windows, k.count, k.at, k.windowID, k.frame = sel("windows"), sel("count"), sel("objectAtIndex:"), sel("windowID"), sel("frame")
		k.alloc, k.initWindow, k.newObj = sel("alloc"), sel("initWithDesktopIndependentWindow:"), sel("new")
		k.scale, k.setW, k.setH, k.setSource = sel("pointPixelScale"), sel("setWidth:"), sel("setHeight:"), sel("setSourceRect:")
		k.setCursor, k.setShadows, k.setChild = sel("setShowsCursor:"), sel("setIgnoreShadowsSingleWindow:"), sel("setIncludeChildWindows:")
		k.capture = sel("captureImageWithFilter:configuration:completionHandler:")
		k.responds, k.retain, k.release = sel("respondsToSelector:"), sel("retain"), sel("release")
		push, err1 := purego.Dlsym(lib, "objc_autoreleasePoolPush")
		pop, err2 := purego.Dlsym(lib, "objc_autoreleasePoolPop")
		if err1 != nil || err2 != nil {
			return
		}
		purego.RegisterFunc(&k.poolPush, push)
		purego.RegisterFunc(&k.poolPop, pop)
		kitLib = k
	})
	return kitLib
}

// waitPtr 等回调送回一个指针，最晚到 deadline；过了回 false。晚到的那个由 drop 放掉（通道有一格，不会卡住系统的线程）。
func waitPtr(ch chan uintptr, deadline time.Time, drop func(uintptr)) (uintptr, bool) {
	t := time.NewTimer(max(0, time.Until(deadline)))
	defer t.Stop()
	select {
	case v := <-ch:
		return v, true
	case <-t.C:
		go func() {
			if v := <-ch; v != 0 {
				drop(v)
			}
		}()
		return 0, false
	}
}

// timedOut：超时了，停用一阵。
func (k *macKit) timedOut() error {
	k.mu.Lock()
	k.pausedUntil = time.Now().Add(kitPause)
	k.mu.Unlock()
	return errGrabTimeout
}

// forget：这个窗口记的 SCWindow 不能用了（截不到、大小变了）。
func (k *macKit) forget(id uint32) {
	k.mu.Lock()
	if w, ok := k.known[id]; ok {
		w.Send(k.release)
		delete(k.known, id)
	}
	k.mu.Unlock()
}

// scWindow：这个窗口号的 SCWindow（retain 过的，用完 release）。记着的、大小和 win 一样的直接用；
// 不然列一次全部窗口（等系统回调，最晚到 deadline，超时回 timeout）。
func (k *macKit) scWindow(id uint32, win winRect, deadline time.Time) (objc.ID, error) {
	k.mu.Lock()
	w, ok := k.known[id]
	if ok {
		w.Send(k.retain)
	}
	k.mu.Unlock()
	if ok {
		f := objc.Send[cgRect](w, k.frame)
		if f.Size.W == win.w && f.Size.H == win.h {
			return w, nil
		}
		w.Send(k.release)
		k.forget(id)
	}
	got := make(chan uintptr, 1)
	onContent := objc.NewBlock(func(_ objc.Block, content, _ objc.ID) {
		if content != 0 {
			content.Send(k.retain)
		}
		got <- uintptr(content)
	})
	defer onContent.Release()
	objc.ID(k.content).Send(k.getContent, false, false, onContent)
	c, ok := waitPtr(got, deadline, func(v uintptr) { objc.ID(v).Send(k.release) })
	if !ok {
		return 0, k.timedOut()
	}
	if c == 0 {
		return 0, errEmptyShot
	}
	content := objc.ID(c)
	defer content.Send(k.release)
	list := content.Send(k.windows)
	for i, n := uint(0), objc.Send[uint](list, k.count); i < n; i++ {
		if w := list.Send(k.at, i); objc.Send[uint32](w, k.windowID) == id {
			w.Send(k.retain) // 给调用的
			k.mu.Lock()
			if len(k.known) >= kitCacheMax {
				for _, old := range k.known {
					old.Send(k.release)
				}
				clear(k.known)
			}
			if old, ok := k.known[id]; ok {
				old.Send(k.release)
			}
			w.Send(k.retain) // 给缓存的
			k.known[id] = w
			k.mu.Unlock()
			return w, nil
		}
	}
	return 0, errNoWindow
}

// captureKit：用 ScreenCaptureKit 截这个窗口里 r 这一块（窗口里的点），最晚等到 deadline。
func (m *macCG) captureKit(id uint32, win winRect, r [4]float64, deadline time.Time) (*rgb, float64, error) {
	k := loadKit()
	if k == nil {
		return nil, 0, errEmptyShot
	}
	k.mu.Lock()
	paused := time.Now().Before(k.pausedUntil)
	k.mu.Unlock()
	if paused {
		return nil, 0, &grabErr{"empty", "截回来是空图（退路刚超时过，暂停中）"}
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	pool := k.poolPush()
	defer k.poolPop(pool)

	w, err := k.scWindow(id, win, deadline)
	if err != nil {
		return nil, 0, err
	}
	defer w.Send(k.release)
	filter := objc.ID(k.filter).Send(k.alloc).Send(k.initWindow, w)
	if filter == 0 {
		k.forget(id)
		return nil, 0, errEmptyShot
	}
	defer filter.Send(k.release)
	scale := 2.0
	if objc.Send[bool](filter, k.responds, k.scale) {
		scale = float64(objc.Send[float32](filter, k.scale))
	}
	config := objc.ID(k.config).Send(k.newObj)
	if config == 0 {
		return nil, 0, errEmptyShot
	}
	defer config.Send(k.release)
	config.Send(k.setW, uint(math.Ceil(r[2]*scale)))
	config.Send(k.setH, uint(math.Ceil(r[3]*scale)))
	// 只截一个窗口时，sourceRect 是窗口里的点（左上角 0,0）。
	config.Send(k.setSource, cgRect{cgPoint{r[0], r[1]}, cgSize{r[2], r[3]}})
	config.Send(k.setCursor, false)
	if objc.Send[bool](config, k.responds, k.setShadows) {
		config.Send(k.setShadows, true)
	}
	if objc.Send[bool](config, k.responds, k.setChild) { // macOS 14.2 起
		config.Send(k.setChild, false)
	}
	shot := make(chan uintptr, 1)
	onImage := objc.NewBlock(func(_ objc.Block, img, _ objc.ID) {
		if img != 0 {
			m.retain(uintptr(img)) // 回调返回后系统就放掉了，留一份
		}
		shot <- uintptr(img)
	})
	defer onImage.Release()
	objc.ID(k.manager).Send(k.capture, filter, config, onImage)
	img, ok := waitPtr(shot, deadline, m.release)
	if !ok {
		return nil, 0, k.timedOut()
	}
	if img == 0 {
		k.forget(id)
		if !m.preflight() {
			return nil, 0, errNoPermit
		}
		return nil, 0, errEmptyShot
	}
	defer m.release(img)
	out, err := m.pixels(img)
	return out, scale, err
}
