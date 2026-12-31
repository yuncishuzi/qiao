package app

import (
	"runtime"
	"strings"
)

// devToolsKey turns on Qiao's dev-only dsh plugins (the qiao-devchat row in
// qiao.patch.yml: the 「调试剧本」 model). devToolsOn says whether this build
// sets it: true in `task build DEV=true` (devtools_dev.go, !production),
// false in release builds (devtools_production.go).
const devToolsKey = "QIAO_DEV_TOOLS"

// desktopToolsKey turns on computer use in dsh: the qiao-desktop row in
// qiao.patch.yml (the desktop tool, the quick box's dsh half), Qiao's own
// pointer instead of dsh's cua-animations, and no per-session keyboard/mouse
// question. desktopToolsOn says whether this build sets it, and also turns on
// the shell's halves: the quick box and its 设置 → 快捷键 row (quick.go,
// quick_key.go) and the pointer overlay (pointer_overlay.go).
//
// Dev builds everywhere (as before); release builds on macOS too, for the
// 0.2.16 computer-use test package. Windows release builds stay without it
// (the quick box and the pointer are macOS-only anyway: quickSupported,
// pointerSupported).
const desktopToolsKey = "QIAO_DESKTOP_TOOLS"

var desktopToolsOn = devToolsOn || runtime.GOOS == "darwin"

// withDevTools drops any QIAO_DEV_TOOLS the shell inherited and, when on,
// sets it to 1: a release build never turns the dev tools on, even when
// Qiao itself was started with the variable set.
func withDevTools(env []string, on bool) []string {
	return withSwitch(env, devToolsKey, on)
}

// withDesktopTools does the same for QIAO_DESKTOP_TOOLS: only the build
// decides, never an inherited variable.
func withDesktopTools(env []string, on bool) []string {
	return withSwitch(env, desktopToolsKey, on)
}

// cuaEffortStepKey: a model picker that reads it sends a computer-use step at the lowest
// thinking level after a step the host has verified. Unset, the plugin turns
// it on only where QIAO_DEV_PLUGINS is set (dev builds, the preview), so builds
// with the desktop tool set it here and a release build runs as the preview
// did. A value Qiao was started with is kept (0 turns it off).
const cuaEffortStepKey = "QIAO_CUA_EFFORT_STEP"

func withCUAEffortStep(env []string, on bool) []string {
	if !on {
		return env
	}
	for _, e := range env {
		if k, _, _ := strings.Cut(e, "="); strings.EqualFold(k, cuaEffortStepKey) {
			return env
		}
	}
	return append(env, cuaEffortStepKey+"=1")
}

func withSwitch(env []string, key string, on bool) []string {
	out := make([]string, 0, len(env)+1)
	for _, e := range env {
		k, _, _ := strings.Cut(e, "=")
		if strings.EqualFold(k, key) {
			continue
		}
		out = append(out, e)
	}
	if on {
		out = append(out, key+"=1")
	}
	return out
}
