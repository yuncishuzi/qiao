//go:build windows

package webview2

// Qiao's additions, not from upstream (see NOTICE.md): the exported surface
// internal/app/browser_windows.go uses for the sidebar Browser tabs — an
// environment of their own, one controller per tab, the events a browser tab
// reports, DevTools protocol calls, and views on a named WebView2 profile
// (and clearing a profile's data). The copied files are left as Wails
// wrote them; whatever they lack (document title, history, new windows,
// downloads, CallDevToolsProtocolMethod) is reached here through the
// vtables they already declare, with the method order of WebView2's IDL as
// Wails' generated pkg/webview2 records it.
//
// Every call must be made on the UI thread (the thread that runs the message
// loop); every callback arrives there too.

import (
	"errors"
	"fmt"
	"sync"
	"unsafe"

	"qiao/internal/webview2/w32"

	"golang.org/x/sys/windows"
)

// pinned keeps the Go side of a COM callback object reachable while native
// code holds a pointer to it.
var (
	pinMu  sync.Mutex
	pinned = map[any]struct{}{}
)

func pin(v any) {
	pinMu.Lock()
	pinned[v] = struct{}{}
	pinMu.Unlock()
}

func unpin(v any) {
	pinMu.Lock()
	delete(pinned, v)
	pinMu.Unlock()
}

// eventHandler is a COM event handler: Invoke(sender, args).
type eventHandler struct {
	vtbl *eventHandlerVtbl
	fn   func(sender, args unsafe.Pointer)
}

type eventHandlerVtbl struct {
	_IUnknownVtbl
	Invoke ComProc
}

var eventHandlerFn = eventHandlerVtbl{
	_IUnknownVtbl{
		NewComProc(eventHandlerQueryInterface),
		NewComProc(eventHandlerAddRef),
		NewComProc(eventHandlerRelease),
	},
	NewComProc(eventHandlerInvoke),
}

// Lifetimes are kept by pin/unpin, so the reference count is a constant, as
// in upstream's handlers. QueryInterface hands out the object itself.
func eventHandlerQueryInterface(this *eventHandler, _ uintptr, object *uintptr) uintptr {
	if object != nil {
		*object = uintptr(unsafe.Pointer(this))
	}
	return 0
}

func eventHandlerAddRef(*eventHandler) uintptr  { return 1 }
func eventHandlerRelease(*eventHandler) uintptr { return 1 }

func eventHandlerInvoke(this *eventHandler, sender, args unsafe.Pointer) uintptr {
	if this.fn != nil {
		this.fn(sender, args)
	}
	return 0
}

// completedHandler is a COM completed handler: Invoke(HRESULT, result).
type completedHandler struct {
	vtbl *completedHandlerVtbl
	fn   func(hr uintptr, result unsafe.Pointer)
}

type completedHandlerVtbl struct {
	_IUnknownVtbl
	Invoke ComProc
}

var completedHandlerFn = completedHandlerVtbl{
	_IUnknownVtbl{
		NewComProc(completedHandlerQueryInterface),
		NewComProc(completedHandlerAddRef),
		NewComProc(completedHandlerRelease),
	},
	NewComProc(completedHandlerInvoke),
}

func completedHandlerQueryInterface(this *completedHandler, _ uintptr, object *uintptr) uintptr {
	if object != nil {
		*object = uintptr(unsafe.Pointer(this))
	}
	return 0
}

func completedHandlerAddRef(*completedHandler) uintptr  { return 1 }
func completedHandlerRelease(*completedHandler) uintptr { return 1 }

func completedHandlerInvoke(this *completedHandler, hr uintptr, result unsafe.Pointer) uintptr {
	unpin(this)
	if this.fn != nil {
		this.fn(hr, result)
	}
	return 0
}

// failed reads an HRESULT: only the low 32 bits are defined.
func failed(hr uintptr) bool {
	return int32(uint32(hr)) < 0
}

func hrError(hr uintptr) error {
	return windows.Errno(uint32(hr))
}

func call(proc ComProc, args ...uintptr) error {
	hr, _, _ := proc.Call(args...)
	if failed(hr) {
		return hrError(hr)
	}
	return nil
}

// takeString reads and frees a string WebView2 allocated for an out
// parameter.
func takeString(p *uint16) string {
	if p == nil {
		return ""
	}
	s := windows.UTF16PtrToString(p)
	windows.CoTaskMemFree(unsafe.Pointer(p))
	return s
}

// Env is a WebView2 environment: one browser process group and its user data
// folder.
type Env struct {
	env *ICoreWebView2Environment
}

type envCreated struct {
	handler *iCoreWebView2CreateCoreWebView2EnvironmentCompletedHandler
	done    func(*Env, error)
}

func (e *envCreated) QueryInterface(_, _ uintptr) uintptr { return 0 }
func (e *envCreated) AddRef() uintptr                     { return 1 }
func (e *envCreated) Release() uintptr                    { return 1 }

func (e *envCreated) EnvironmentCompleted(res uintptr, env *ICoreWebView2Environment) uintptr {
	unpin(e)
	if env == nil || failed(res) {
		e.done(nil, fmt.Errorf("WebView2 environment: %w", hrError(res)))
		return 0
	}
	env.AddRef()
	e.done(&Env{env: env}, nil)
	return 0
}

// NewEnv starts creating an environment that keeps its data in dataDir,
// using the installed WebView2 runtime, its browser started with args
// (command-line switches, "" for none). done gets the result.
func NewEnv(dataDir, args string, done func(*Env, error)) error {
	impl := &envCreated{done: done}
	impl.handler = newICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler(impl)
	pin(impl)
	if err := createCoreWebView2EnvironmentWithOptions("", dataDir, impl.handler, args); err != nil {
		unpin(impl)
		return err
	}
	return nil
}

// Release lets go of the environment.
func (e *Env) Release() {
	if e != nil && e.env != nil {
		e.env.Release()
		e.env = nil
	}
}

type controllerCreated struct {
	handler *iCoreWebView2CreateCoreWebView2ControllerCompletedHandler
	done    func(*View, error)
}

func (c *controllerCreated) QueryInterface(_, _ uintptr) uintptr { return 0 }
func (c *controllerCreated) AddRef() uintptr                     { return 1 }
func (c *controllerCreated) Release() uintptr                    { return 1 }

func (c *controllerCreated) CreateCoreWebView2ControllerCompleted(res uintptr, controller *ICoreWebView2Controller) uintptr {
	unpin(c)
	if controller == nil || failed(res) {
		c.done(nil, fmt.Errorf("WebView2 controller: %w", hrError(res)))
		return 0
	}
	controller.AddRef()
	webview, err := controller.GetCoreWebView2()
	if err != nil || webview == nil {
		controller.Close()
		controller.Release()
		if err == nil {
			err = errors.New("WebView2 controller has no web view")
		}
		c.done(nil, err)
		return 0
	}
	webview.AddRef()
	c.done(&View{controller: controller, webview: webview}, nil)
	return 0
}

// ErrNoProfiles: the installed WebView2 runtime predates profiles
// (ICoreWebView2Environment10, runtime 1.0.1185).
var ErrNoProfiles = errors.New("WebView2 运行时太旧，不支持浏览器 profile：请更新 Microsoft Edge WebView2 运行时")

// iCoreWebView2Environment10Vtbl continues the copied ICoreWebView2Environment3's
// vtable (declared there with everything it inherits) up to Environment10.
// The copied ICoreWebView2Environment10.go cannot be called as it is: its
// vtable, like every derived interface in upstream's pkg/webview2, lists
// only the interface's own methods right after IUnknown, so its slots would
// land on CreateCoreWebView2Controller and friends; and its
// CreateCoreWebView2ControllerWithOptions passes the HWND by pointer. Its
// ICoreWebView2ControllerOptions (straight from IUnknown) is fine and used.
type iCoreWebView2Environment10Vtbl struct {
	iCoreWebView2Environment3Vtbl
	GetAutomationProviderForWindow                     ComProc // 4
	AddBrowserProcessExited                            ComProc // 5
	RemoveBrowserProcessExited                         ComProc
	CreatePrintSettings                                ComProc // 6
	GetUserDataFolder                                  ComProc // 7
	AddProcessInfosChanged                             ComProc // 8
	RemoveProcessInfosChanged                          ComProc
	GetProcessInfos                                    ComProc
	CreateContextMenuItem                              ComProc // 9
	CreateCoreWebView2ControllerOptions                ComProc // 10
	CreateCoreWebView2ControllerWithOptions            ComProc
	CreateCoreWebView2CompositionControllerWithOptions ComProc
}

type iCoreWebView2Environment10 struct {
	vtbl *iCoreWebView2Environment10Vtbl
}

func (e *Env) env10() *iCoreWebView2Environment10 {
	var result *iCoreWebView2Environment10
	iid := NewGUID("{ee0eb9df-6f12-46ce-b53f-3f47b9c928e0}")
	hr, _, _ := e.env.vtbl.QueryInterface.Call(
		uintptr(unsafe.Pointer(e.env)),
		uintptr(unsafe.Pointer(iid)),
		uintptr(unsafe.Pointer(&result)))
	if failed(hr) {
		return nil
	}
	return result
}

// NewView starts creating a web view inside the window parent (an HWND), on
// the WebView2 profile named profile (inside the environment's user data
// folder; "Default" is the one a plain controller gets). "" is the plain
// controller, without asking for a profile.
func (e *Env) NewView(parent uintptr, profile string, done func(*View, error)) error {
	if e == nil || e.env == nil {
		return errors.New("WebView2 environment is gone")
	}
	impl := &controllerCreated{done: done}
	impl.handler = newICoreWebView2CreateCoreWebView2ControllerCompletedHandler(impl)
	if profile == "" {
		pin(impl)
		if err := e.env.CreateCoreWebView2Controller(parent, impl.handler); err != nil {
			unpin(impl)
			return err
		}
		return nil
	}
	env10 := e.env10()
	if env10 == nil {
		return ErrNoProfiles
	}
	defer env10.vtbl.Release.Call(uintptr(unsafe.Pointer(env10)))
	var options *ICoreWebView2ControllerOptions
	if err := call(env10.vtbl.CreateCoreWebView2ControllerOptions,
		uintptr(unsafe.Pointer(env10)),
		uintptr(unsafe.Pointer(&options))); err != nil {
		return err
	}
	if options == nil {
		return errors.New("WebView2 controller options: none")
	}
	defer options.Vtbl.Release.Call(uintptr(unsafe.Pointer(options)))
	if err := options.PutProfileName(profile); err != nil {
		return fmt.Errorf("WebView2 profile %q: %w", profile, err)
	}
	pin(impl)
	if err := call(env10.vtbl.CreateCoreWebView2ControllerWithOptions,
		uintptr(unsafe.Pointer(env10)),
		parent,
		uintptr(unsafe.Pointer(options)),
		uintptr(unsafe.Pointer(impl.handler))); err != nil {
		unpin(impl)
		return err
	}
	return nil
}

// View is one web view and its controller.
type View struct {
	controller *ICoreWebView2Controller
	webview    *ICoreWebView2
	handlers   []*eventHandler
	closed     bool
}

// Events are what a view reports. Any of them may be nil.
type Events struct {
	// NavigationStarting is a main-frame navigation; returning false
	// cancels it.
	NavigationStarting func(uri string) bool
	// NavigationCompleted: ok, or a COREWEBVIEW2_WEB_ERROR_STATUS.
	NavigationCompleted func(ok bool, status int)
	SourceChanged       func()
	HistoryChanged      func()
	TitleChanged        func()
	// NewWindow is window.open or a target=_blank link; popup is true when
	// the page asked for a size (window.open(url, name, "width=…,height=…"):
	// a sign-in popup). Returning true marks the request handled (the host
	// opened it, in a tab): no pop-up window is made. Returning false leaves
	// it to WebView2, which opens its own pop-up window on the same
	// environment with window.opener kept, which the page talks to with
	// postMessage (Google, WeChat, Feishu sign-in).
	NewWindow func(uri string, popup bool) bool
	// Download is a download about to start; returning true cancels it.
	// Needs ICoreWebView2_4 (runtime 1.0.902 or later); without it the
	// runtime downloads as usual.
	Download func(uri string) bool
	// ProcessFailed is a COREWEBVIEW2_PROCESS_FAILED_KIND.
	ProcessFailed func(kind int)
}

// Event argument interfaces the copied files do not wrap.

type navigationStartingArgsVtbl struct {
	_IUnknownVtbl
	GetUri             ComProc
	GetIsUserInitiated ComProc
	GetIsRedirected    ComProc
	GetRequestHeaders  ComProc
	GetCancel          ComProc
	PutCancel          ComProc
	GetNavigationId    ComProc
}

type navigationStartingArgs struct {
	vtbl *navigationStartingArgsVtbl
}

type newWindowRequestedArgsVtbl struct {
	_IUnknownVtbl
	GetUri             ComProc
	PutNewWindow       ComProc
	GetNewWindow       ComProc
	PutHandled         ComProc
	GetHandled         ComProc
	GetIsUserInitiated ComProc
	GetDeferral        ComProc
	GetWindowFeatures  ComProc
}

type newWindowRequestedArgs struct {
	vtbl *newWindowRequestedArgsVtbl
}

// ICoreWebView2WindowFeatures, in IDL order.
type windowFeaturesVtbl struct {
	_IUnknownVtbl
	GetHasPosition             ComProc
	GetHasSize                 ComProc
	GetLeft                    ComProc
	GetTop                     ComProc
	GetHeight                  ComProc
	GetWidth                   ComProc
	GetShouldDisplayMenuBar    ComProc
	GetShouldDisplayStatus     ComProc
	GetShouldDisplayToolbars   ComProc
	GetShouldDisplayScrollBars ComProc
}

type windowFeatures struct {
	vtbl *windowFeaturesVtbl
}

// hasSize: the page gave window.open a width or a height.
func (a *newWindowRequestedArgs) hasSize() bool {
	var f *windowFeatures
	a.vtbl.GetWindowFeatures.Call(uintptr(unsafe.Pointer(a)), uintptr(unsafe.Pointer(&f)))
	if f == nil {
		return false
	}
	defer f.vtbl.Release.Call(uintptr(unsafe.Pointer(f)))
	// BOOL out-params are 4 bytes (see GetContainsFullScreenElement).
	var has int32
	f.vtbl.GetHasSize.Call(uintptr(unsafe.Pointer(f)), uintptr(unsafe.Pointer(&has)))
	return has != 0
}

type downloadStartingArgsVtbl struct {
	_IUnknownVtbl
	GetDownloadOperation ComProc
	GetCancel            ComProc
	PutCancel            ComProc
	GetResultFilePath    ComProc
	PutResultFilePath    ComProc
	GetHandled           ComProc
	PutHandled           ComProc
	GetDeferral          ComProc
}

type downloadStartingArgs struct {
	vtbl *downloadStartingArgsVtbl
}

type downloadOperationVtbl struct {
	_IUnknownVtbl
	AddBytesReceivedChanged       ComProc
	RemoveBytesReceivedChanged    ComProc
	AddEstimatedEndTimeChanged    ComProc
	RemoveEstimatedEndTimeChanged ComProc
	AddStateChanged               ComProc
	RemoveStateChanged            ComProc
	GetUri                        ComProc
	// The rest (ContentDisposition … CanResume) is not used.
}

type downloadOperation struct {
	vtbl *downloadOperationVtbl
}

// iCoreWebView2_4Vtbl continues ICoreWebView2_3's (which the copied
// ICoreWebView2_3.go declares with everything it inherits).
type iCoreWebView2_4Vtbl struct {
	iCoreWebView2_3Vtbl
	AddFrameCreated        ComProc
	RemoveFrameCreated     ComProc
	AddDownloadStarting    ComProc
	RemoveDownloadStarting ComProc
}

type iCoreWebView2_4 struct {
	vtbl *iCoreWebView2_4Vtbl
}

func (i *iCoreWebView2_4) release() {
	i.vtbl.Release.Call(uintptr(unsafe.Pointer(i)))
}

func (v *View) webview4() *iCoreWebView2_4 {
	var result *iCoreWebView2_4
	iid := NewGUID("{20d02d59-6df2-42dc-bd06-f98a694b1302}")
	hr, _, _ := v.webview.vtbl.QueryInterface.Call(
		uintptr(unsafe.Pointer(v.webview)),
		uintptr(unsafe.Pointer(iid)),
		uintptr(unsafe.Pointer(&result)))
	if failed(hr) {
		return nil
	}
	return result
}

// iCoreWebView2_13Vtbl continues iCoreWebView2_4Vtbl up to ICoreWebView2_13
// (get_Profile). Method order per interface as Wails' pkg/webview2 records it.
type iCoreWebView2_13Vtbl struct {
	iCoreWebView2_4Vtbl
	AddClientCertificateRequested            ComProc // 5
	RemoveClientCertificateRequested         ComProc
	OpenTaskManagerWindow                    ComProc // 6
	PrintToPdf                               ComProc // 7
	AddIsMutedChanged                        ComProc // 8
	RemoveIsMutedChanged                     ComProc
	GetIsMuted                               ComProc
	PutIsMuted                               ComProc
	AddIsDocumentPlayingAudioChanged         ComProc
	RemoveIsDocumentPlayingAudioChanged      ComProc
	GetIsDocumentPlayingAudio                ComProc
	AddIsDefaultDownloadDialogOpenChanged    ComProc // 9
	RemoveIsDefaultDownloadDialogOpenChanged ComProc
	GetIsDefaultDownloadDialogOpen           ComProc
	OpenDefaultDownloadDialog                ComProc
	CloseDefaultDownloadDialog               ComProc
	GetDefaultDownloadDialogCornerAlignment  ComProc
	PutDefaultDownloadDialogCornerAlignment  ComProc
	GetDefaultDownloadDialogMargin           ComProc
	PutDefaultDownloadDialogMargin           ComProc
	AddBasicAuthenticationRequested          ComProc // 10
	RemoveBasicAuthenticationRequested       ComProc
	CallDevToolsProtocolMethodForSession     ComProc // 11
	AddContextMenuRequested                  ComProc
	RemoveContextMenuRequested               ComProc
	AddStatusBarTextChanged                  ComProc // 12
	RemoveStatusBarTextChanged               ComProc
	GetStatusBarText                         ComProc
	GetProfile                               ComProc // 13
}

type iCoreWebView2_13 struct {
	vtbl *iCoreWebView2_13Vtbl
}

// iCoreWebView2_14Vtbl adds the server certificate error event to _13.
type iCoreWebView2_14Vtbl struct {
	iCoreWebView2_13Vtbl
	AddServerCertificateErrorDetected    ComProc
	RemoveServerCertificateErrorDetected ComProc
	ClearServerCertificateErrorActions   ComProc
}

type iCoreWebView2_14 struct {
	vtbl *iCoreWebView2_14Vtbl
}

// certErrorArgs is ICoreWebView2ServerCertificateErrorDetectedEventArgs.
type certErrorArgs struct {
	vtbl *struct {
		_IUnknownVtbl
		GetErrorStatus       ComProc
		GetRequestUri        ComProc
		GetServerCertificate ComProc
		GetAction            ComProc
		PutAction            ComProc
		GetDeferral          ComProc
	}
}

// COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW: go on, and
// trust this certificate for the rest of the session.
const certActionAlwaysAllow = 0

// OnCertificateError calls allow with the address and the web error status
// of every server certificate error; when it says yes the page loads anyway
// (and WebView2 keeps trusting that certificate for the session), else
// WebView2 fails the navigation as usual. Needs WebView2 98 or later.
func (v *View) OnCertificateError(allow func(uri string, status int) bool) error {
	var wv14 *iCoreWebView2_14
	iid := NewGUID("{6daa4f10-4a90-4753-8898-77c5df534165}")
	hr, _, _ := v.webview.vtbl.QueryInterface.Call(
		uintptr(unsafe.Pointer(v.webview)),
		uintptr(unsafe.Pointer(iid)),
		uintptr(unsafe.Pointer(&wv14)))
	if failed(hr) || wv14 == nil {
		return errors.New("WebView2 runtime too old for certificate errors")
	}
	// The registration holds its own reference to the web view.
	defer wv14.vtbl.Release.Call(uintptr(unsafe.Pointer(wv14)))
	return v.listen(wv14.vtbl.AddServerCertificateErrorDetected, unsafe.Pointer(wv14), func(_, args unsafe.Pointer) {
		a := (*certErrorArgs)(args)
		var uri *uint16
		var status int32
		a.vtbl.GetRequestUri.Call(uintptr(args), uintptr(unsafe.Pointer(&uri)))
		a.vtbl.GetErrorStatus.Call(uintptr(args), uintptr(unsafe.Pointer(&status)))
		if allow(takeString(uri), int(status)) {
			a.vtbl.PutAction.Call(uintptr(args), certActionAlwaysAllow)
		}
	})
}

// iCoreWebView2Profile2Vtbl: ICoreWebView2Profile and Profile2.
type iCoreWebView2Profile2Vtbl struct {
	_IUnknownVtbl
	GetProfileName               ComProc
	GetIsInPrivateModeEnabled    ComProc
	GetProfilePath               ComProc
	GetDefaultDownloadFolderPath ComProc
	PutDefaultDownloadFolderPath ComProc
	GetPreferredColorScheme      ComProc
	PutPreferredColorScheme      ComProc
	ClearBrowsingData            ComProc // Profile2
	ClearBrowsingDataInTimeRange ComProc
	ClearBrowsingDataAll         ComProc
}

type iCoreWebView2Profile2 struct {
	vtbl *iCoreWebView2Profile2Vtbl
}

// hrHandler is a COM completed handler with only Invoke(HRESULT), such as
// ICoreWebView2ClearBrowsingDataCompletedHandler. Its own type, not
// completedHandler: a stdcall callback (386) pops exactly its arguments.
type hrHandler struct {
	vtbl *hrHandlerVtbl
	fn   func(hr uintptr)
}

type hrHandlerVtbl struct {
	_IUnknownVtbl
	Invoke ComProc
}

var hrHandlerFn = hrHandlerVtbl{
	_IUnknownVtbl{
		NewComProc(hrHandlerQueryInterface),
		NewComProc(hrHandlerAddRef),
		NewComProc(hrHandlerRelease),
	},
	NewComProc(hrHandlerInvoke),
}

func hrHandlerQueryInterface(this *hrHandler, _ uintptr, object *uintptr) uintptr {
	if object != nil {
		*object = uintptr(unsafe.Pointer(this))
	}
	return 0
}

func hrHandlerAddRef(*hrHandler) uintptr  { return 1 }
func hrHandlerRelease(*hrHandler) uintptr { return 1 }

func hrHandlerInvoke(this *hrHandler, hr uintptr) uintptr {
	unpin(this)
	if this.fn != nil {
		this.fn(hr)
	}
	return 0
}

// profile2 is the view's WebView2 profile as ICoreWebView2Profile2 (runtime
// 1.0.1245 or later), or nil.
func (v *View) profile2() *iCoreWebView2Profile2 {
	var wv13 *iCoreWebView2_13
	iid := NewGUID("{f75f09a8-667e-4983-88d6-c8773f315e84}")
	hr, _, _ := v.webview.vtbl.QueryInterface.Call(
		uintptr(unsafe.Pointer(v.webview)),
		uintptr(unsafe.Pointer(iid)),
		uintptr(unsafe.Pointer(&wv13)))
	if failed(hr) || wv13 == nil {
		return nil
	}
	defer wv13.vtbl.Release.Call(uintptr(unsafe.Pointer(wv13)))
	var profile *IUnknown
	if call(wv13.vtbl.GetProfile, uintptr(unsafe.Pointer(wv13)), uintptr(unsafe.Pointer(&profile))) != nil || profile == nil {
		return nil
	}
	defer profile.Vtbl.Release.Call(uintptr(unsafe.Pointer(profile)))
	var p2 *iCoreWebView2Profile2
	iid = NewGUID("{fa740d4b-5eae-4344-a8ad-74be31925397}")
	hr, _, _ = profile.Vtbl.QueryInterface.Call(
		uintptr(unsafe.Pointer(profile)),
		uintptr(unsafe.Pointer(iid)),
		uintptr(unsafe.Pointer(&p2)))
	if failed(hr) {
		return nil
	}
	return p2
}

// ClearProfileData clears everything the view's profile stores (cookies,
// storage, cache, history, passwords, …: ClearBrowsingDataAll). done gets
// the result; the view may be closed once it has.
func (v *View) ClearProfileData(done func(error)) error {
	p2 := v.profile2()
	if p2 == nil {
		return errors.New("WebView2 运行时太旧，不能清除 profile 的数据：请更新 Microsoft Edge WebView2 运行时")
	}
	defer p2.vtbl.Release.Call(uintptr(unsafe.Pointer(p2)))
	h := &hrHandler{vtbl: &hrHandlerFn, fn: func(hr uintptr) {
		if failed(hr) {
			done(hrError(hr))
			return
		}
		done(nil)
	}}
	pin(h)
	if err := call(p2.vtbl.ClearBrowsingDataAll, uintptr(unsafe.Pointer(p2)), uintptr(unsafe.Pointer(h))); err != nil {
		unpin(h)
		return err
	}
	return nil
}

func (v *View) listen(add ComProc, this unsafe.Pointer, fn func(sender, args unsafe.Pointer)) error {
	h := &eventHandler{vtbl: &eventHandlerFn, fn: fn}
	pin(h)
	v.handlers = append(v.handlers, h)
	var token _EventRegistrationToken
	return call(add, uintptr(this), uintptr(unsafe.Pointer(h)), uintptr(unsafe.Pointer(&token)))
}

// ICoreWebView2DevToolsProtocolEventReceiver and its event's args.
type devToolsReceiver struct {
	vtbl *struct {
		_IUnknownVtbl
		AddDevToolsProtocolEventReceived    ComProc
		RemoveDevToolsProtocolEventReceived ComProc
	}
}

type devToolsEventArgs struct {
	vtbl *struct {
		_IUnknownVtbl
		GetParameterObjectAsJson ComProc
	}
}

// OnDevTools calls fn with the parameters (JSON) of every DevTools protocol
// event named event the page raises; the event's domain must be enabled
// (Page.enable and the like) for it to come. Like Listen, the subscription
// lasts as long as the view.
func (v *View) OnDevTools(event string, fn func(params string)) error {
	name, err := windows.UTF16PtrFromString(event)
	if err != nil {
		return err
	}
	var r *devToolsReceiver
	if err := call(v.webview.vtbl.GetDevToolsProtocolEventReceiver,
		uintptr(unsafe.Pointer(v.webview)),
		uintptr(unsafe.Pointer(name)),
		uintptr(unsafe.Pointer(&r))); err != nil {
		return err
	}
	if r == nil {
		return errors.New("no DevTools event receiver")
	}
	// The registration holds its own reference to the receiver.
	defer r.vtbl.Release.Call(uintptr(unsafe.Pointer(r)))
	return v.listen(r.vtbl.AddDevToolsProtocolEventReceived, unsafe.Pointer(r), func(_, args unsafe.Pointer) {
		a := (*devToolsEventArgs)(args)
		var p *uint16
		a.vtbl.GetParameterObjectAsJson.Call(uintptr(args), uintptr(unsafe.Pointer(&p)))
		fn(takeString(p))
	})
}

// Listen subscribes to ev. Call it once, right after the view is made.
func (v *View) Listen(ev Events) error {
	wv := unsafe.Pointer(v.webview)
	vt := v.webview.vtbl
	var errs []error
	if ev.NavigationStarting != nil {
		fn := ev.NavigationStarting
		errs = append(errs, v.listen(vt.AddNavigationStarting, wv, func(_, args unsafe.Pointer) {
			a := (*navigationStartingArgs)(args)
			var uri *uint16
			a.vtbl.GetUri.Call(uintptr(args), uintptr(unsafe.Pointer(&uri)))
			if !fn(takeString(uri)) {
				a.vtbl.PutCancel.Call(uintptr(args), uintptr(boolToInt(true)))
			}
		}))
	}
	if ev.NavigationCompleted != nil {
		fn := ev.NavigationCompleted
		errs = append(errs, v.listen(vt.AddNavigationCompleted, wv, func(_, args unsafe.Pointer) {
			a := (*ICoreWebView2NavigationCompletedEventArgs)(args)
			// BOOL out-params are 4 bytes (see GetContainsFullScreenElement).
			var ok int32
			var status uint32
			a.vtbl.GetIsSuccess.Call(uintptr(args), uintptr(unsafe.Pointer(&ok)))
			a.vtbl.GetWebErrorStatus.Call(uintptr(args), uintptr(unsafe.Pointer(&status)))
			fn(ok != 0, int(status))
		}))
	}
	for _, simple := range []struct {
		add ComProc
		fn  func()
	}{
		{vt.AddSourceChanged, ev.SourceChanged},
		{vt.AddHistoryChanged, ev.HistoryChanged},
		{vt.AddDocumentTitleChanged, ev.TitleChanged},
	} {
		if simple.fn == nil {
			continue
		}
		fn := simple.fn
		errs = append(errs, v.listen(simple.add, wv, func(_, _ unsafe.Pointer) { fn() }))
	}
	if ev.NewWindow != nil {
		fn := ev.NewWindow
		errs = append(errs, v.listen(vt.AddNewWindowRequested, wv, func(_, args unsafe.Pointer) {
			a := (*newWindowRequestedArgs)(args)
			var uri *uint16
			a.vtbl.GetUri.Call(uintptr(args), uintptr(unsafe.Pointer(&uri)))
			if fn(takeString(uri), a.hasSize()) {
				a.vtbl.PutHandled.Call(uintptr(args), uintptr(boolToInt(true)))
			}
		}))
	}
	if ev.ProcessFailed != nil {
		fn := ev.ProcessFailed
		errs = append(errs, v.listen(vt.AddProcessFailed, wv, func(_, args unsafe.Pointer) {
			kind, err := (*ICoreWebView2ProcessFailedEventArgs)(args).GetProcessFailedKind()
			if err != nil {
				kind = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED
			}
			fn(int(kind))
		}))
	}
	if ev.Download != nil {
		if wv4 := v.webview4(); wv4 != nil {
			fn := ev.Download
			errs = append(errs, v.listen(wv4.vtbl.AddDownloadStarting, unsafe.Pointer(wv4), func(_, args unsafe.Pointer) {
				a := (*downloadStartingArgs)(args)
				var op *downloadOperation
				a.vtbl.GetDownloadOperation.Call(uintptr(args), uintptr(unsafe.Pointer(&op)))
				uri := ""
				if op != nil {
					var p *uint16
					op.vtbl.GetUri.Call(uintptr(unsafe.Pointer(op)), uintptr(unsafe.Pointer(&p)))
					uri = takeString(p)
					op.vtbl.Release.Call(uintptr(unsafe.Pointer(op)))
				}
				if fn(uri) {
					a.vtbl.PutCancel.Call(uintptr(args), uintptr(boolToInt(true)))
				}
			}))
			// The registration holds its own reference to the web view.
			wv4.release()
		}
	}
	return errors.Join(errs...)
}

// Configure turns off what a web page in a Browser tab must not have: the
// chrome.webview message channel and host objects. The rest stays at
// WebView2's defaults (context menu, DevTools, script dialogs, zoom), except
// the background, set to opaque white: until a page paints, the view showed
// through to the window behind it, Qiao's acrylic (Windows on ARM).
func (v *View) Configure() error {
	settings, err := v.webview.GetSettings()
	if err != nil {
		return err
	}
	var background error
	if c2 := v.controller.GetICoreWebView2Controller2(); c2 != nil {
		background = c2.PutDefaultBackgroundColor(COREWEBVIEW2_COLOR{A: 255, R: 255, G: 255, B: 255})
		c2.vtbl.Release.Call(uintptr(unsafe.Pointer(c2)))
	}
	return errors.Join(
		settings.PutIsWebMessageEnabled(false),
		settings.PutAreHostObjectsAllowed(false),
		background,
	)
}

// Focus gives the page the keyboard focus (a user taking the tab over).
func (v *View) Focus() error {
	return call(v.controller.vtbl.MoveFocus, uintptr(unsafe.Pointer(v.controller)), uintptr(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC))
}

// AddPageScript runs script at the start of every document the view loads
// (all frames), from the next navigation on.
func (v *View) AddPageScript(script string) error {
	return v.webview.AddScriptToExecuteOnDocumentCreated(script, nil)
}

// SetBounds places the view inside its parent window, in pixels.
func (v *View) SetBounds(x, y, w, h int32) error {
	return v.controller.PutBounds(w32.Rect{Left: x, Top: y, Right: x + w, Bottom: y + h})
}

func (v *View) SetVisible(visible bool) error {
	return v.controller.PutIsVisible(visible)
}

// ParentMoved tells the view its window moved on screen (pop-ups, IME).
func (v *View) ParentMoved() error {
	return v.controller.NotifyParentWindowPositionChanged()
}

func (v *View) Navigate(url string) error {
	return v.webview.Navigate(url)
}

func (v *View) GoBack() error {
	return call(v.webview.vtbl.GoBack, uintptr(unsafe.Pointer(v.webview)))
}

func (v *View) GoForward() error {
	return call(v.webview.vtbl.GoForward, uintptr(unsafe.Pointer(v.webview)))
}

func (v *View) Reload() error {
	return call(v.webview.vtbl.Reload, uintptr(unsafe.Pointer(v.webview)))
}

func (v *View) Stop() error {
	return call(v.webview.vtbl.Stop, uintptr(unsafe.Pointer(v.webview)))
}

// Source is the page's URL ("" when unknown).
func (v *View) Source() string {
	s, err := v.webview.GetSource()
	if err != nil {
		return ""
	}
	return s
}

func (v *View) Title() string {
	var p *uint16
	if call(v.webview.vtbl.GetDocumentTitle, uintptr(unsafe.Pointer(v.webview)), uintptr(unsafe.Pointer(&p))) != nil {
		return ""
	}
	return takeString(p)
}

func (v *View) getBool(proc ComProc) bool {
	var b int32
	if call(proc, uintptr(unsafe.Pointer(v.webview)), uintptr(unsafe.Pointer(&b))) != nil {
		return false
	}
	return b != 0
}

func (v *View) CanGoBack() bool    { return v.getBool(v.webview.vtbl.GetCanGoBack) }
func (v *View) CanGoForward() bool { return v.getBool(v.webview.vtbl.GetCanGoForward) }

// CallDevTools runs one DevTools protocol method. done gets its result as
// JSON, or the failure (with the protocol's error JSON when there is one).
func (v *View) CallDevTools(method, paramsJSON string, done func(result string, err error)) error {
	m, err := windows.UTF16PtrFromString(method)
	if err != nil {
		return err
	}
	p, err := windows.UTF16PtrFromString(paramsJSON)
	if err != nil {
		return err
	}
	h := &completedHandler{vtbl: &completedHandlerFn, fn: func(hr uintptr, result unsafe.Pointer) {
		// The result string belongs to WebView2 for the call only.
		text := ""
		if result != nil {
			text = windows.UTF16PtrToString((*uint16)(result))
		}
		if failed(hr) {
			if text == "" {
				done("", hrError(hr))
			} else {
				done("", fmt.Errorf("%w: %s", hrError(hr), text))
			}
			return
		}
		done(text, nil)
	}}
	pin(h)
	if err := call(v.webview.vtbl.CallDevToolsProtocolMethod,
		uintptr(unsafe.Pointer(v.webview)),
		uintptr(unsafe.Pointer(m)),
		uintptr(unsafe.Pointer(p)),
		uintptr(unsafe.Pointer(h))); err != nil {
		unpin(h)
		return err
	}
	return nil
}

// CallDevToolsForSession is CallDevTools on a DevTools session the page attached
// (Target.setAutoAttach with flatten: a cross-origin frame's own target), for
// runtimes with ICoreWebView2_11 (here reached through _13, which extends it).
func (v *View) CallDevToolsForSession(session, method, paramsJSON string, done func(result string, err error)) error {
	var wv13 *iCoreWebView2_13
	iid := NewGUID("{f75f09a8-667e-4983-88d6-c8773f315e84}")
	hr, _, _ := v.webview.vtbl.QueryInterface.Call(
		uintptr(unsafe.Pointer(v.webview)),
		uintptr(unsafe.Pointer(iid)),
		uintptr(unsafe.Pointer(&wv13)))
	if failed(hr) || wv13 == nil {
		return errors.New("WebView2 运行时太旧，不能进内嵌页")
	}
	defer wv13.vtbl.Release.Call(uintptr(unsafe.Pointer(wv13)))
	sid, err := windows.UTF16PtrFromString(session)
	if err != nil {
		return err
	}
	m, err := windows.UTF16PtrFromString(method)
	if err != nil {
		return err
	}
	p, err := windows.UTF16PtrFromString(paramsJSON)
	if err != nil {
		return err
	}
	h := &completedHandler{vtbl: &completedHandlerFn, fn: func(hr uintptr, result unsafe.Pointer) {
		text := ""
		if result != nil {
			text = windows.UTF16PtrToString((*uint16)(result))
		}
		if failed(hr) {
			if text == "" {
				done("", hrError(hr))
			} else {
				done("", fmt.Errorf("%w: %s", hrError(hr), text))
			}
			return
		}
		done(text, nil)
	}}
	pin(h)
	if err := call(wv13.vtbl.CallDevToolsProtocolMethodForSession,
		uintptr(unsafe.Pointer(wv13)),
		uintptr(unsafe.Pointer(sid)),
		uintptr(unsafe.Pointer(m)),
		uintptr(unsafe.Pointer(p)),
		uintptr(unsafe.Pointer(h))); err != nil {
		unpin(h)
		return err
	}
	return nil
}

// Close destroys the view. Callbacks already queued may still arrive; the
// handlers stay harmless (their owner checks it is still open).
func (v *View) Close() {
	if v.closed {
		return
	}
	v.closed = true
	v.controller.Close()
	v.webview.Release()
	v.controller.Release()
	for _, h := range v.handlers {
		unpin(h)
	}
	v.handlers = nil
}
