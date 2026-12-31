package app

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestParseWindowCaptionMessage(t *testing.T) {
	cases := []struct {
		msg  string
		want captionAction
		ok   bool
	}{
		{"qiao:window:minimise", captionMinimise, true},
		{"qiao:window:toggle-maximise", captionToggleMaximise, true},
		{"qiao:window:close", captionClose, true},
		{"qiao:window:state", captionState, true},
		{"qiao:window:maximise", 0, false},
		{"qiao:window:close ", 0, false},
		{"wails:drag", 0, false},
		{"", 0, false},
	}
	for _, c := range cases {
		got, ok := parseWindowCaptionMessage(c.msg)
		if got != c.want || ok != c.ok {
			t.Errorf("parseWindowCaptionMessage(%q) = %v, %v; want %v, %v", c.msg, got, ok, c.want, c.ok)
		}
	}
}

type fakeCaptionWindow struct {
	calls     []string
	maximised bool
}

func (f *fakeCaptionWindow) Minimise() application.Window {
	f.calls = append(f.calls, "minimise")
	return nil
}
func (f *fakeCaptionWindow) ToggleMaximise()   { f.calls = append(f.calls, "toggle-maximise") }
func (f *fakeCaptionWindow) Close()            { f.calls = append(f.calls, "close") }
func (f *fakeCaptionWindow) IsMaximised() bool { return f.maximised }
func (f *fakeCaptionWindow) ExecJS(js string)  { f.calls = append(f.calls, "js:"+js) }

func TestHandleWindowCaptionMessage(t *testing.T) {
	win := &fakeCaptionWindow{}
	for _, msg := range []string{captionMinimiseMessage, captionToggleMaximiseMessage, captionCloseMessage} {
		if !handleWindowCaptionMessage(win, msg) {
			t.Fatalf("%q not handled", msg)
		}
	}
	if handleWindowCaptionMessage(win, "qiao:open:https://example.com") {
		t.Fatal("non-caption message handled")
	}
	if got := strings.Join(win.calls, ","); got != "minimise,toggle-maximise,close" {
		t.Fatalf("calls = %s", got)
	}
	win.calls, win.maximised = nil, true
	if !handleWindowCaptionMessage(win, captionStateMessage) {
		t.Fatal("state request not handled")
	}
	win.maximised = false
	handleWindowCaptionMessage(win, captionStateMessage)
	if got := strings.Join(win.calls, ","); got != "js:"+captionMaximisedJS(true)+",js:"+captionMaximisedJS(false) {
		t.Fatalf("state answers = %s", got)
	}
	var none application.Window
	if !handleWindowCaptionMessage(none, captionCloseMessage) {
		t.Fatal("caption message from a nil window should still be consumed")
	}
}

func TestWindowCaptionScript(t *testing.T) {
	for _, resize := range []bool{true, false} {
		js := windowCaptionScript(resize)
		for _, want := range []string{
			`html.setAttribute("data-windows-titlebar", "")`,
			`"--dsh-windows-titlebar-height", HEIGHT + "px"`,
			"var HEIGHT = 32;",
			"-webkit-app-region:no-drag;app-region:no-drag;--wails-draggable:no-drag",
			`"qiao:window:minimise"`, `"qiao:window:toggle-maximise"`, `"qiao:window:close"`,
			"window.chrome.webview.postMessage",
			"window.top !== window",
			`post("qiao:window:state")`,
			"window.__qiaoCaptionMaximised = function(on)",
			`if (fullscreen() || hostMaximised === true) return "";`,
		} {
			if !strings.Contains(js, want) {
				t.Errorf("resize=%v: script lacks %q", resize, want)
			}
		}
		if strings.Contains(js, "data-platform") || strings.Contains(js, "dataset.platform") {
			t.Errorf("resize=%v: script must not touch data-platform", resize)
		}
		if strings.Contains(js, "__QIAO_") {
			t.Errorf("resize=%v: placeholder left in script", resize)
		}
		if strings.Contains(js, "dblclick") || strings.Contains(js, "wails:drag") {
			t.Errorf("resize=%v: double-click and drag belong to the system caption", resize)
		}
		if !strings.Contains(js, "var EDGE_RESIZE = "+map[bool]string{true: "true", false: "false"}[resize]+";") {
			t.Errorf("resize=%v: EDGE_RESIZE not set", resize)
		}
	}
}

func TestHarnessInitJSCaptionOnlyOnWindows(t *testing.T) {
	has := strings.Contains(harnessInitJS(), "data-windows-titlebar")
	if has != (runtime.GOOS == "windows") {
		t.Fatalf("harnessInitJS caption on %s = %v", runtime.GOOS, has)
	}
	if runtime.GOOS != "windows" && framelessWindow {
		t.Fatal("only Windows windows are frameless")
	}
}

// A small DOM stand-in: enough to run the script, mount the buttons and click them.
const captionStub = `
var posted = [];
function El(tag){ this.tagName = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.parentNode = null;
  var self = this; this.style = {props: {}, setProperty: function(k, v){ self.style.props[k] = v; }}; }
El.prototype.setAttribute = function(k, v){ this.attrs[k] = String(v); };
El.prototype.getAttribute = function(k){ return k in this.attrs ? this.attrs[k] : null; };
El.prototype.hasAttribute = function(k){ return k in this.attrs; };
El.prototype.removeAttribute = function(k){ delete this.attrs[k]; };
El.prototype.appendChild = function(c){ c.parentNode = this; this.children.push(c); return c; };
El.prototype.replaceChild = function(n, o){ var i = this.children.indexOf(o); this.children[i] = n; n.parentNode = this; return o; };
Object.defineProperty(El.prototype, "firstChild", {get: function(){ return this.children[0]; }});
El.prototype.addEventListener = function(t, f){ (this.listeners[t] = this.listeners[t] || []).push(f); };
El.prototype.attachShadow = function(){ this.shadowRoot = new El("#shadow"); return this.shadowRoot; };
var html = new El("html"), body = new El("body"), head = new El("head");
var document = {documentElement: html, body: body, head: head, fullscreenElement: null,
  createElement: function(t){ return new El(t); }, createElementNS: function(_, t){ return new El(t); },
  addEventListener: function(){}};
var screen = {availWidth: 1920, availHeight: 1040};
var navigator = {language: "zh-CN"};
function MutationObserver(){ this.observe = function(){}; this.disconnect = function(){}; }
var window = {chrome: {webview: {postMessage: function(m){ posted.push(m); }}},
  outerWidth: 1280, outerHeight: 800, innerWidth: 1280, innerHeight: 800, addEventListener: function(){}};
window.top = window;
`

const captionChecks = `
function eq(a, b, what){ if (a !== b) { console.log("FAIL " + what + ": " + a + " !== " + b); process.exit(1); } }
eq(html.getAttribute("data-windows-titlebar"), "", "marker");
eq(html.style.props["--dsh-windows-titlebar-height"], "32px", "height");
eq(html.hasAttribute("data-platform"), false, "data-platform untouched");
var host = body.children[0];
eq(host.getAttribute("data-qiao-window-caption"), "", "host mounted in body");
var buttons = host.shadowRoot.children.filter(function(c){ return c.tagName === "button"; });
eq(buttons.length, 3, "three buttons");
eq(buttons[1].title, "最大化", "zh label");
buttons.forEach(function(b){ b.listeners.click[0]({preventDefault: function(){}, stopPropagation: function(){}}); });
eq(posted.join(","), "qiao:window:state,qiao:window:minimise,qiao:window:toggle-maximise,qiao:window:close", "messages");
// The shell's answer wins over the size: larger than the screen but not
// maximised keeps 最大化 (fbk_4rUrNQ7).
window.outerWidth = 1551; window.outerHeight = 839; screen.availWidth = 1536; screen.availHeight = 824;
window.__qiaoCaptionMaximised(false);
eq(buttons[1].title, "最大化", "oversized but not maximised");
window.__qiaoCaptionMaximised(true);
eq(buttons[1].title, "向下还原", "maximised");
console.log("ok");
`

func TestWindowCaptionJSRuns(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not installed")
	}
	for _, resize := range []bool{true, false} {
		script := filepath.Join(t.TempDir(), "caption.js")
		if err := os.WriteFile(script, []byte(captionStub+windowCaptionScript(resize)+captionChecks), 0o600); err != nil {
			t.Fatal(err)
		}
		out, err := exec.Command(node, script).CombinedOutput()
		if err != nil || string(out) != "ok\n" {
			t.Fatalf("windowCaptionJS (resize=%v): %v\n%s", resize, err, out)
		}
	}
}
