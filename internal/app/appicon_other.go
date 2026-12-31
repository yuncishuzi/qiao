//go:build !darwin && !windows

package app

// 设置 → 外观 「应用图标」 (appicon.go) is macOS and Windows only.

const (
	appIconSupported = false
	appIconFileExt   = ".png"
)

func setPlatformAppIcon(appIconSpec, string) error { return nil }

func startAppIcon() {}
