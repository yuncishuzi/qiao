package app

import (
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Dev builds only (devToolsOn, devtools.go): reload the page and open the
// Web Inspector / WebView2 DevTools (user 2026-12-03). Release builds get no
// keys and no menu, so everything reaches the page as before.
//
// macOS: a 「开发」 menu in the menu bar (devMenu) carries Cmd+R and
// Cmd+Option+I as menu shortcuts, plus a Ctrl+R window key binding (the key
// the user asked for), and 「调试菜单」, which opens the debug menu page
// (dsh-qiao-devmenu, devhost_dev.go) in the default browser. Windows has no
// app menu, so the window key bindings carry everything: Ctrl+R,
// Ctrl+Shift+I and F12, and Ctrl+Shift+F12 for the debug menu.
//
// With QIAO_DEV_PLUGINS a reload picks up the plugin tree as it is on disk
// (client.js already hot-swaps; a reload also re-runs apply and the node
// halves' page inject), without a Go rebuild.

// devKeyBindings returns the main window's dev-only key bindings for goos.
// On macOS Cmd+R / Cmd+Option+I belong to the menu: binding them here as well
// would run each action twice.
func devKeyBindings(on bool, goos string) map[string]func(application.Window) {
	if !on {
		return nil
	}
	reload := func(w application.Window) { w.Reload() }
	if goos == "darwin" {
		return map[string]func(application.Window){"Ctrl+R": reload}
	}
	devtools := func(w application.Window) { openInspector(w) }
	return map[string]func(application.Window){
		"Ctrl+R":         reload,
		"Ctrl+Shift+I":   devtools,
		"F12":            devtools,
		"Ctrl+Shift+F12": func(application.Window) { openDevMenu() },
	}
}

// addDevMenu appends the 「开发」 menu to the macOS menu bar in dev builds.
func addDevMenu(menu *application.Menu, on bool) {
	if !on {
		return
	}
	current := func() application.Window {
		app := application.Get()
		if app == nil {
			return nil
		}
		return app.Window.Current()
	}
	dev := menu.AddSubmenu("开发")
	dev.Add("刷新页面").SetAccelerator("CmdOrCtrl+R").OnClick(func(*application.Context) {
		if w := current(); w != nil {
			w.Reload()
		}
	})
	dev.Add("打开 Web Inspector").SetAccelerator("CmdOrCtrl+OptionOrAlt+I").OnClick(func(*application.Context) {
		if w := current(); w != nil {
			openInspector(w)
		}
	})
	dev.AddSeparator()
	dev.Add("调试菜单").OnClick(func(*application.Context) { openDevMenu() })
}

// mainDevKeyBindings is devKeyBindings for this build and platform.
func mainDevKeyBindings() map[string]func(application.Window) {
	return devKeyBindings(devToolsOn, runtime.GOOS)
}
