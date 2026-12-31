//go:build !darwin && !production

package app

import (
	"errors"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Windows takes the debug menu's pictures through WebView2's CDP
// (devBrowserArgs); the plugin's node half connects to it.
const devCDPWanted = true

func devShotWindow(*application.WebviewWindow, string) error {
	return errors.New("截图走 WebView2 的 CDP（QIAO_DEV_CDP_PORT）")
}
