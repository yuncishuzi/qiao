package main

import (
	"embed"

	"qiao/internal/app"
)

//go:embed frontend/index.html
//go:embed frontend/install.html
//go:embed frontend/uninstall.html
//go:embed frontend/welcome.css
//go:embed frontend/tokens.css
//go:embed frontend/qiao-ui.css
//go:embed frontend/welcome.js
//go:embed build/appicon.png
//go:embed app.version
//go:embed dsh.version
var assets embed.FS

func main() {
	appVer, _ := assets.ReadFile("app.version")
	dshVer, _ := assets.ReadFile("dsh.version")
	app.SetEmbeddedVersions(string(appVer), string(dshVer))
	app.Run(assets)
}
