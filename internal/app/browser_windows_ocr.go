//go:build windows

package app

// Screen text recognition for the Browser tabs on Windows (the agent's ocr
// op), with the system's own recognizer, Windows.Media.Ocr: on this
// computer, free, a box per line, as macOS' Vision. It reads Chinese only
// when the Chinese OCR language is installed (it is on Chinese Windows);
// winOCR says which language it has, and errOCRNoChinese when there is none
// that reads Chinese, so the caller can turn to another reader.
//
// WinRT from Go without cgo: activation factories through combase.dll and
// calls by vtable slot. Everything runs on one OS thread of its own in the
// multithreaded apartment (the UI thread is a single-threaded one);
// asynchronous operations are waited for by polling their status.

import (
	"errors"
	"fmt"
	"image"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	combase                    = windows.NewLazySystemDLL("combase.dll")
	procRoInitialize           = combase.NewProc("RoInitialize")
	procRoGetActivationFactory = combase.NewProc("RoGetActivationFactory")
	procWindowsCreateString    = combase.NewProc("WindowsCreateString")
	procWindowsDeleteString    = combase.NewProc("WindowsDeleteString")
	procWindowsGetStringRaw    = combase.NewProc("WindowsGetStringRawBuffer")
)

var (
	iidSoftwareBitmapStatics     = windows.GUID{Data1: 0xDF0385DB, Data2: 0x672F, Data3: 0x4A9D, Data4: [8]byte{0x80, 0x6E, 0xC2, 0x44, 0x2F, 0x34, 0x3E, 0x86}}
	iidCryptographicBufferStatic = windows.GUID{Data1: 0x320B7E22, Data2: 0x3CB0, Data3: 0x4CDF, Data4: [8]byte{0x86, 0x63, 0x1D, 0x28, 0x91, 0x00, 0x65, 0xEB}}
	iidOcrEngineStatics          = windows.GUID{Data1: 0x5BFFA85A, Data2: 0x3384, Data3: 0x3540, Data4: [8]byte{0x99, 0x40, 0x69, 0x91, 0x20, 0xD4, 0x28, 0xA8}}
	iidLanguageFactory           = windows.GUID{Data1: 0x9B0252AC, Data2: 0x0C27, Data3: 0x44F8, Data4: [8]byte{0xB7, 0x92, 0x97, 0x93, 0xFB, 0x66, 0xC6, 0x3E}}
	iidAsyncInfo                 = windows.GUID{Data1: 0x00000036, Data2: 0x0000, Data3: 0x0000, Data4: [8]byte{0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}}
)

// errOCRNoChinese: this Windows has no OCR language that reads Chinese.
var errOCRNoChinese = errors.New("这台 Windows 没有中文文字识别（OCR）语言包")

// Vtable slots (IUnknown 0–2, IInspectable 3–5, then the interface's own).
const (
	slotQueryInterface = 0
	slotRelease        = 2

	slotCreateFromByteArray           = 9  // ICryptographicBufferStatics
	slotCreateCopyFromBufferWithAlpha = 10 // ISoftwareBitmapStatics
	slotCreateLanguage                = 6  // ILanguageFactory
	slotIsLanguageSupported           = 8  // IOcrEngineStatics
	slotTryCreateFromLanguage         = 9
	slotTryCreateFromUserProfile      = 10
	slotRecognizeAsync                = 6 // IOcrEngine
	slotRecognizerLanguage            = 7
	slotAsyncStatus                   = 7 // IAsyncInfo
	slotAsyncErrorCode                = 8
	slotGetResults                    = 8 // IAsyncOperation<T>
	slotResultLines                   = 6 // IOcrResult
	slotVectorGetAt                   = 6 // IVectorView<T>
	slotVectorSize                    = 7
	slotLineWords                     = 6 // IOcrLine
	slotWordRect                      = 6 // IOcrWord
	slotWordText                      = 7
	slotLanguageTag                   = 6 // ILanguage
)

const (
	bitmapPixelFormatBgra8 = 87
	bitmapAlphaModeIgnore  = 2
)

func comCall(obj unsafe.Pointer, slot int, args ...uintptr) uintptr {
	vtbl := *(*unsafe.Pointer)(obj)
	fn := *(*uintptr)(unsafe.Add(vtbl, slot*int(unsafe.Sizeof(uintptr(0)))))
	hr, _, _ := syscall.SyscallN(fn, append([]uintptr{uintptr(obj)}, args...)...)
	return hr
}

func comRelease(obj unsafe.Pointer) {
	if obj != nil {
		comCall(obj, slotRelease)
	}
}

func hrErr(what string, hr uintptr) error {
	if int32(hr) >= 0 {
		return nil
	}
	return fmt.Errorf("%s: HRESULT 0x%08X", what, uint32(hr))
}

func hstring(s string) (uintptr, error) {
	u, err := windows.UTF16FromString(s)
	if err != nil {
		return 0, err
	}
	var h uintptr
	hr, _, _ := procWindowsCreateString.Call(uintptr(unsafe.Pointer(&u[0])), uintptr(len(u)-1), uintptr(unsafe.Pointer(&h)))
	return h, hrErr("WindowsCreateString", hr)
}

func hstringFree(h uintptr) {
	if h != 0 {
		procWindowsDeleteString.Call(h)
	}
}

func hstringText(h uintptr) string {
	if h == 0 {
		return ""
	}
	var n uint32
	p, _, _ := procWindowsGetStringRaw.Call(h, uintptr(unsafe.Pointer(&n)))
	if p == 0 || n == 0 {
		return ""
	}
	// The buffer belongs to the string; read it through p's own address so
	// the uintptr never turns into a pointer on its own.
	return windows.UTF16ToString(unsafe.Slice(*(**uint16)(unsafe.Pointer(&p)), n))
}

func activationFactory(class string, iid *windows.GUID) (unsafe.Pointer, error) {
	h, err := hstring(class)
	if err != nil {
		return nil, err
	}
	defer hstringFree(h)
	var f unsafe.Pointer
	hr, _, _ := procRoGetActivationFactory.Call(h, uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&f)))
	if err := hrErr(class, hr); err != nil {
		return nil, err
	}
	return f, nil
}

// awaitOperation waits for an IAsyncOperation and returns its result.
func awaitOperation(op unsafe.Pointer, timeout time.Duration) (unsafe.Pointer, error) {
	var info unsafe.Pointer
	if err := hrErr("IAsyncInfo", comCall(op, slotQueryInterface, uintptr(unsafe.Pointer(&iidAsyncInfo)), uintptr(unsafe.Pointer(&info)))); err != nil {
		return nil, err
	}
	defer comRelease(info)
	deadline := time.Now().Add(timeout)
	for {
		var status int32
		if err := hrErr("status", comCall(info, slotAsyncStatus, uintptr(unsafe.Pointer(&status)))); err != nil {
			return nil, err
		}
		switch status {
		case 0: // started
			if time.Now().After(deadline) {
				return nil, errors.New("文字识别超时")
			}
			time.Sleep(10 * time.Millisecond)
			continue
		case 1: // completed
			var result unsafe.Pointer
			if err := hrErr("results", comCall(op, slotGetResults, uintptr(unsafe.Pointer(&result)))); err != nil {
				return nil, err
			}
			return result, nil
		default:
			var code int32
			comCall(info, slotAsyncErrorCode, uintptr(unsafe.Pointer(&code)))
			return nil, fmt.Errorf("文字识别失败（0x%08X）", uint32(code))
		}
	}
}

// winOCRLine is one recognised line in image pixels.
type winOCRLine struct {
	Text       string
	X, Y, W, H float64
}

// ocrWorker owns the WinRT thread and the engine made on it.
type ocrWorker struct {
	once   sync.Once
	jobs   chan func()
	engine unsafe.Pointer
	lang   string // the engine's language tag, "" before it is made
	failed error  // why there is no engine
	made   bool
}

var winOCR = &ocrWorker{}

func (w *ocrWorker) run(fn func()) {
	w.once.Do(func() {
		w.jobs = make(chan func())
		go func() {
			runtime.LockOSThread()
			const roInitMultithreaded = 1
			procRoInitialize.Call(roInitMultithreaded)
			for job := range w.jobs {
				job()
			}
		}()
	})
	done := make(chan struct{})
	w.jobs <- func() {
		defer close(done)
		fn()
	}
	<-done
}

// makeEngine (on the worker) picks the first Chinese language this Windows
// can recognise, else the user's own languages.
func (w *ocrWorker) makeEngine() {
	if w.made {
		return
	}
	w.made = true
	statics, err := activationFactory("Windows.Media.Ocr.OcrEngine", &iidOcrEngineStatics)
	if err != nil {
		w.failed = err
		return
	}
	defer comRelease(statics)
	langs, err := activationFactory("Windows.Globalization.Language", &iidLanguageFactory)
	if err == nil {
		defer comRelease(langs)
		for _, tag := range winOCRLanguages {
			h, err := hstring(tag)
			if err != nil {
				continue
			}
			var lang unsafe.Pointer
			hr := comCall(langs, slotCreateLanguage, h, uintptr(unsafe.Pointer(&lang)))
			hstringFree(h)
			if hrErr("language", hr) != nil || lang == nil {
				continue
			}
			var ok uint8
			comCall(statics, slotIsLanguageSupported, uintptr(lang), uintptr(unsafe.Pointer(&ok)))
			if ok != 0 {
				var engine unsafe.Pointer
				if hrErr("engine", comCall(statics, slotTryCreateFromLanguage, uintptr(lang), uintptr(unsafe.Pointer(&engine)))) == nil && engine != nil {
					comRelease(lang)
					w.engine, w.lang = engine, tag
					return
				}
			}
			comRelease(lang)
		}
	}
	var engine unsafe.Pointer
	if err := hrErr("engine", comCall(statics, slotTryCreateFromUserProfile, uintptr(unsafe.Pointer(&engine)))); err != nil || engine == nil {
		w.failed = errors.New("这台 Windows 没有可用的文字识别（OCR）语言")
		return
	}
	w.engine = engine
	var lang unsafe.Pointer
	if hrErr("language", comCall(engine, slotRecognizerLanguage, uintptr(unsafe.Pointer(&lang)))) == nil && lang != nil {
		var tag uintptr
		comCall(lang, slotLanguageTag, uintptr(unsafe.Pointer(&tag)))
		w.lang = hstringText(tag)
		hstringFree(tag)
		comRelease(lang)
	}
}

// recognize reads the lines of img. chinese says whether the language used
// reads Chinese; with none that does, the lines (read in another language)
// still come back with errOCRNoChinese.
func (w *ocrWorker) recognize(img image.Image) (lines []winOCRLine, chinese bool, err error) {
	b := img.Bounds()
	width, height := b.Dx(), b.Dy()
	if width < 1 || height < 1 {
		return nil, false, errors.New("截图是空的")
	}
	bgra := make([]byte, width*height*4)
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			r, g, bl, _ := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			i := (y*width + x) * 4
			bgra[i], bgra[i+1], bgra[i+2], bgra[i+3] = byte(bl>>8), byte(g>>8), byte(r>>8), 255
		}
	}
	w.run(func() {
		w.makeEngine()
		if w.engine == nil {
			err = w.failed
			return
		}
		chinese = strings.HasPrefix(strings.ToLower(w.lang), "zh")
		lines, err = w.read(bgra, width, height)
	})
	if err == nil && !chinese {
		err = errOCRNoChinese
	}
	return lines, chinese, err
}

// read runs the engine on a BGRA image (on the worker).
func (w *ocrWorker) read(bgra []byte, width, height int) ([]winOCRLine, error) {
	crypto, err := activationFactory("Windows.Security.Cryptography.CryptographicBuffer", &iidCryptographicBufferStatic)
	if err != nil {
		return nil, err
	}
	defer comRelease(crypto)
	var buf unsafe.Pointer
	if err := hrErr("buffer", comCall(crypto, slotCreateFromByteArray, uintptr(len(bgra)), uintptr(unsafe.Pointer(&bgra[0])), uintptr(unsafe.Pointer(&buf)))); err != nil {
		return nil, err
	}
	defer comRelease(buf)
	bitmaps, err := activationFactory("Windows.Graphics.Imaging.SoftwareBitmap", &iidSoftwareBitmapStatics)
	if err != nil {
		return nil, err
	}
	defer comRelease(bitmaps)
	var bitmap unsafe.Pointer
	if err := hrErr("bitmap", comCall(bitmaps, slotCreateCopyFromBufferWithAlpha, uintptr(buf), bitmapPixelFormatBgra8, uintptr(width), uintptr(height), bitmapAlphaModeIgnore, uintptr(unsafe.Pointer(&bitmap)))); err != nil {
		return nil, err
	}
	defer comRelease(bitmap)
	var op unsafe.Pointer
	if err := hrErr("recognize", comCall(w.engine, slotRecognizeAsync, uintptr(bitmap), uintptr(unsafe.Pointer(&op)))); err != nil {
		return nil, err
	}
	defer comRelease(op)
	result, err := awaitOperation(op, 15*time.Second)
	if err != nil {
		return nil, err
	}
	defer comRelease(result)
	var lines unsafe.Pointer
	if err := hrErr("lines", comCall(result, slotResultLines, uintptr(unsafe.Pointer(&lines)))); err != nil {
		return nil, err
	}
	defer comRelease(lines)
	var n uint32
	comCall(lines, slotVectorSize, uintptr(unsafe.Pointer(&n)))
	out := make([]winOCRLine, 0, n)
	for i := uint32(0); i < n; i++ {
		var line unsafe.Pointer
		if comCall(lines, slotVectorGetAt, uintptr(i), uintptr(unsafe.Pointer(&line))) != 0 || line == nil {
			continue
		}
		if l, ok := readLine(line); ok {
			out = append(out, l)
		}
		comRelease(line)
	}
	return out, nil
}

// readLine joins a line's words and unites their boxes.
func readLine(line unsafe.Pointer) (winOCRLine, bool) {
	var words unsafe.Pointer
	if comCall(line, slotLineWords, uintptr(unsafe.Pointer(&words))) != 0 || words == nil {
		return winOCRLine{}, false
	}
	defer comRelease(words)
	var n uint32
	comCall(words, slotVectorSize, uintptr(unsafe.Pointer(&n)))
	var texts []string
	x0, y0, x1, y1 := 1e18, 1e18, -1e18, -1e18
	for i := uint32(0); i < n; i++ {
		var word unsafe.Pointer
		if comCall(words, slotVectorGetAt, uintptr(i), uintptr(unsafe.Pointer(&word))) != 0 || word == nil {
			continue
		}
		var rect struct{ X, Y, W, H float32 }
		comCall(word, slotWordRect, uintptr(unsafe.Pointer(&rect)))
		var h uintptr
		comCall(word, slotWordText, uintptr(unsafe.Pointer(&h)))
		texts = append(texts, hstringText(h))
		hstringFree(h)
		comRelease(word)
		x0, y0 = min(x0, float64(rect.X)), min(y0, float64(rect.Y))
		x1, y1 = max(x1, float64(rect.X+rect.W)), max(y1, float64(rect.Y+rect.H))
	}
	text := winJoinOCRWords(texts)
	if text == "" || x1 <= x0 || y1 <= y0 {
		return winOCRLine{}, false
	}
	return winOCRLine{Text: text, X: x0, Y: y0, W: x1 - x0, H: y1 - y0}, true
}
