package app

import "github.com/wailsapp/wails/v3/pkg/application"

// appMenu is the macOS menu bar: the stock app, edit and window menus, with
// Sign Out added to the app menu. Windows windows do not opt into the
// application menu, so this changes nothing there.
func appMenu(app *application.App, checkUpdate func()) *application.Menu {
	menu := app.Menu.New()
	qiao := menu.AddSubmenu(appDisplayName())
	qiao.AddRole(application.About)
	// A test build never updates (flavor.go): no 「检查更新」.
	if !isTestFlavor() {
		qiao.Add(currentUI().CheckForUpdates).OnClick(func(*application.Context) { checkUpdate() })
	}
	qiao.AddSeparator()
	qiao.AddSeparator()
	qiao.AddRole(application.ServicesMenu)
	qiao.AddSeparator()
	qiao.AddRole(application.Hide)
	qiao.AddRole(application.HideOthers)
	qiao.AddRole(application.UnHide)
	qiao.AddSeparator()
	qiao.AddRole(application.Quit)
	menu.AddRole(application.EditMenu)
	menu.AddRole(application.WindowMenu)
	// Dev builds: 「开发」 with reload and the Web Inspector (devkeys.go).
	addDevMenu(menu, devToolsOn)
	return menu
}
