package app

import (
	_ "embed"
	"fmt"
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// trayTemplateIcon is the mark as a macOS template image: the app icon's
// superellipse tile (build/appicon.svg) with its Q cut out, tinted by the
// system for light and dark menu bars. Rendered from appicon.svg's two paths
// with appicon.go's rasterizer. Windows uses the exe's own icon.
//
//go:embed tray_template.png
var trayTemplateIcon []byte

// setupTray adds Qiao's tray icon (the macOS menu bar extra). Its menu shows
// the window, checks for updates, signs out or quits, and offers "restart to
// update" once a new client is downloaded (the returned item). On macOS a click opens the menu,
// as status items do; on Windows a left click shows the window and a right
// click opens the menu.
func setupTray(app *application.App, show, applyUpdate, checkUpdate func()) *trayUpdateItem {
	ui := currentUI()
	menu := app.Menu.New()
	update := menu.Add("").OnClick(func(*application.Context) { applyUpdate() })
	update.SetHidden(true)
	menu.Add(ui.ShowWindow).OnClick(func(*application.Context) { show() })
	// A test build never updates (flavor.go): no 「检查更新」.
	if !isTestFlavor() {
		menu.Add(ui.CheckForUpdates).OnClick(func(*application.Context) { checkUpdate() })
	}
	menu.AddSeparator()
	menu.Add(ui.QuitApp).OnClick(func(*application.Context) { app.Quit() })

	tray := app.SystemTray.New()
	tray.SetTooltip(appDisplayName())
	tray.SetMenu(menu)
	if runtime.GOOS == "darwin" {
		tray.SetTemplateIcon(trayTemplateIcon)
	} else {
		// Wails calls this on the UI thread (the tray's window procedure);
		// reveal waits on locks and window calls, so not there.
		tray.OnClick(func() { go show() })
	}
	return &trayUpdateItem{menu: menu, item: update}
}

// trayUpdateItem is the tray menu's hidden "restart to update" entry.
type trayUpdateItem struct {
	menu *application.Menu
	item *application.MenuItem
}

// showAtLaunch is show for the launch itself, before app.Run: the item is only
// built when the tray is, so setting it is enough. InvokeSync there has no main
// loop to run on: Wails beta.16 (0.1.50) panicked on it, every launch with a
// client downloaded and not yet installed (a Windows user stuck on 0.1.50,
// 2026-11-16), and v3.1.0 queues it and waits, so the launch would hang.
func (t *trayUpdateItem) showAtLaunch(version string) {
	t.item.SetLabel(fmt.Sprintf(currentUI().RestartToUpdate, version))
	t.item.SetHidden(false)
}

// show is for a running app (the update loop).
func (t *trayUpdateItem) show(version string) {
	application.InvokeSync(func() {
		t.item.SetLabel(fmt.Sprintf(currentUI().RestartToUpdate, version))
		t.item.SetHidden(false)
		t.menu.Update()
	})
}
