//go:build darwin

package main

import (
	"runtime"
	"sync"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

// Mac 上取窗口列表（op "windows"）：CGWindowListCopyWindowInfo(OnScreenOnly | ExcludeDesktopElements)，
// 和截图用的同一套系统库（loadMac）。bundle id 问 NSRunningApplication（按进程号记下来），
// 最前面的应用问 NSWorkspace.frontmostApplication。不截图。

const (
	cgListOnScreenOnly   = 1 << 0 // kCGWindowListOptionOnScreenOnly
	cgListExcludeDesktop = 1 << 4 // kCGWindowListExcludeDesktopElements
	cfNumberSInt64       = 4      // kCFNumberSInt64Type
	cfStringEncodingUTF8 = 0x08000100
	frameworkAppKit      = "/System/Library/Frameworks/AppKit.framework/AppKit"
	listKeysWindowNumber = "kCGWindowNumber"
	listKeysOwnerName    = "kCGWindowOwnerName"
	listKeysOwnerPID     = "kCGWindowOwnerPID"
	listKeysName         = "kCGWindowName"
	listKeysLayer        = "kCGWindowLayer"
	listKeysIsOnscreen   = "kCGWindowIsOnscreen"
	listMaxTitleBytes    = 4096
	listBundleCacheMax   = 512
)

type macList struct {
	cg         *macCG
	numberGet  func(num uintptr, typ int, out *int64) bool
	strLen     func(s uintptr) int
	strMax     func(n int, enc uint32) int
	strCString func(s uintptr, buf *byte, size int, enc uint32) bool
	boolGet    func(b uintptr) bool
	keys       map[string]uintptr

	// AppKit（bundle id、最前面的应用）；加载不了是 0，这两样就不填。
	runningApp, workspace                        objc.Class
	byPID, bundle, utf8, shared, frontApp, pidOf objc.SEL
	poolPush                                     func() uintptr
	poolPop                                      func(uintptr)

	mu      sync.Mutex
	bundles map[int32]string // 进程号 → bundle id（"" 是问过、没有）
}

var (
	listOnce sync.Once
	listLib  *macList
	listErr  error
)

// listSymbols：取列表要用的（除了 loadMac 那些）。
var listSymbols = []string{
	"CFNumberGetValue", "CFStringGetLength", "CFStringGetMaximumSizeForEncoding", "CFStringGetCString", "CFBooleanGetValue",
	listKeysWindowNumber, listKeysOwnerName, listKeysOwnerPID, listKeysName, listKeysLayer, listKeysIsOnscreen,
}

func loadList() (*macList, error) {
	listOnce.Do(func() {
		cgm, err := loadMac()
		if err != nil {
			listErr = err
			return
		}
		unsupported := func(why string) { listErr = &grabErr{"unsupported", "这台电脑取不了窗口列表：" + why} }
		cg, err1 := purego.Dlopen(frameworkCoreGraphics, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		cf, err2 := purego.Dlopen(frameworkCoreFoundation, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err1 != nil || err2 != nil {
			unsupported("没有系统库")
			return
		}
		l := &macList{cg: cgm, keys: map[string]uintptr{}, bundles: map[int32]string{}}
		bind := func(fn any, name string) bool {
			p, err := purego.Dlsym(cf, name)
			if err != nil || p == 0 {
				unsupported("没有 " + name)
				return false
			}
			purego.RegisterFunc(fn, p)
			return true
		}
		if !(bind(&l.numberGet, "CFNumberGetValue") && bind(&l.strLen, "CFStringGetLength") &&
			bind(&l.strMax, "CFStringGetMaximumSizeForEncoding") && bind(&l.strCString, "CFStringGetCString") &&
			bind(&l.boolGet, "CFBooleanGetValue")) {
			return
		}
		for _, k := range []string{listKeysWindowNumber, listKeysOwnerName, listKeysOwnerPID, listKeysName, listKeysLayer, listKeysIsOnscreen} {
			p, err := purego.Dlsym(cg, k)
			if err != nil || p == 0 {
				unsupported("没有 " + k)
				return
			}
			l.keys[k] = *(*uintptr)(asPtr(p))
		}
		// AppKit 可以没有（只是不填 bundleId、front）。
		if _, err := purego.Dlopen(frameworkAppKit, purego.RTLD_NOW|purego.RTLD_GLOBAL); err == nil {
			if lib, err := purego.Dlopen("/usr/lib/libobjc.A.dylib", purego.RTLD_NOW|purego.RTLD_GLOBAL); err == nil {
				push, e1 := purego.Dlsym(lib, "objc_autoreleasePoolPush")
				pop, e2 := purego.Dlsym(lib, "objc_autoreleasePoolPop")
				if e1 == nil && e2 == nil {
					purego.RegisterFunc(&l.poolPush, push)
					purego.RegisterFunc(&l.poolPop, pop)
					l.runningApp, l.workspace = objc.GetClass("NSRunningApplication"), objc.GetClass("NSWorkspace")
					sel := objc.RegisterName
					l.byPID, l.bundle, l.utf8 = sel("runningApplicationWithProcessIdentifier:"), sel("bundleIdentifier"), sel("UTF8String")
					l.shared, l.frontApp, l.pidOf = sel("sharedWorkspace"), sel("frontmostApplication"), sel("processIdentifier")
				}
			}
		}
		listLib = l
	})
	return listLib, listErr
}

// str：CFString → Go 字符串（没有、转不了回 ""）。
func (l *macList) str(s uintptr) string {
	if s == 0 {
		return ""
	}
	n := min(l.strMax(l.strLen(s), cfStringEncodingUTF8)+1, listMaxTitleBytes)
	if n <= 1 {
		return ""
	}
	buf := make([]byte, n)
	if !l.strCString(s, &buf[0], n, cfStringEncodingUTF8) {
		return ""
	}
	for i, c := range buf {
		if c == 0 {
			return string(buf[:i])
		}
	}
	return string(buf)
}

func (l *macList) num(n uintptr) int64 {
	var v int64
	if n == 0 || !l.numberGet(n, cfNumberSInt64, &v) {
		return 0
	}
	return v
}

type macLister struct{}

// sysLister：真取列表的那一层。
var sysLister lister = macLister{}

func (macLister) windows() ([]winInfo, error) {
	l, err := loadList()
	if err != nil {
		return nil, err
	}
	m := l.cg
	arr := m.copyWindowInfo(cgListOnScreenOnly|cgListExcludeDesktop, 0)
	if arr == 0 {
		return nil, &grabErr{"error", "取不到窗口列表"}
	}
	defer m.release(arr)
	n := m.arrCount(arr)
	out := make([]winInfo, 0, n)
	for i := 0; i < n; i++ {
		d := m.arrAt(arr, i)
		if d == 0 {
			continue
		}
		get := func(k string) uintptr { return m.dictGet(d, l.keys[k]) }
		w := winInfo{
			ID:    uint32(l.num(get(listKeysWindowNumber))),
			Owner: l.str(get(listKeysOwnerName)),
			PID:   int32(l.num(get(listKeysOwnerPID))),
			Title: l.str(get(listKeysName)),
			Layer: int(l.num(get(listKeysLayer))),
		}
		if b := get(listKeysIsOnscreen); b != 0 {
			w.OnScreen = l.boolGet(b)
		}
		var r cgRect
		if b := m.dictGet(d, m.keyBounds); b != 0 && m.rectFromDict(b, &r) {
			w.Bounds = [4]float64{r.Origin.X, r.Origin.Y, r.Size.W, r.Size.H}
		}
		if w.ID == 0 {
			continue
		}
		out = append(out, w)
	}
	return out, nil
}

// withPool：在同一个线程上开一个自动释放池跑 fn（objc 的临时对象用完就放）。
func (l *macList) withPool(fn func()) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	p := l.poolPush()
	defer l.poolPop(p)
	fn()
}

func (macLister) bundleID(pid int32) (string, bool) {
	l, err := loadList()
	if err != nil || l.runningApp == 0 || pid <= 0 {
		return "", false
	}
	l.mu.Lock()
	b, ok := l.bundles[pid]
	l.mu.Unlock()
	if !ok {
		l.withPool(func() {
			app := objc.ID(l.runningApp).Send(l.byPID, pid)
			if app == 0 {
				return
			}
			if s := app.Send(l.bundle); s != 0 {
				b = cString(uintptr(s.Send(l.utf8)))
			}
		})
		l.mu.Lock()
		if len(l.bundles) >= listBundleCacheMax {
			clear(l.bundles)
		}
		l.bundles[pid] = b
		l.mu.Unlock()
	}
	return b, b != ""
}

// frontPID：NSWorkspace 的 frontmostApplication。命令行进程里没有主线程的事件循环，这个值可能是旧的；
// pickWindows 只在这个应用在列表里有窗口时才填 front，文档里也写了「按顺序第一个就是最前面的」。
func (macLister) frontPID() (int32, bool) {
	l, err := loadList()
	if err != nil || l.workspace == 0 {
		return 0, false
	}
	var pid int32
	ok := false
	l.withPool(func() {
		ws := objc.ID(l.workspace).Send(l.shared)
		if ws == 0 {
			return
		}
		app := ws.Send(l.frontApp)
		if app == 0 {
			return
		}
		pid = objc.Send[int32](app, l.pidOf)
		ok = pid > 0
	})
	return pid, ok
}
