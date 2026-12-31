package app

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// The text-reading helper dsh-qiao-desktop runs to read words off screenshots
// (cmd/qiao-see) and its models. Dev builds leave both out: the plugin compiles
// the helper from the working tree and reads the models from
// $DSH_HOME/qiao-desktop/models. A packaged macOS build carries them inside the
// .app (build/darwin/Taskfile.yml create:app:bundle):
//
//	Contents/MacOS/qiao-see              the helper, signed with its own entitlements
//	Contents/Resources/see-models/*.onnx det-/rec-{tiny,small}.onnx
//
// and withSeeHelper points the plugin at them. Without them the plugin reads the
// screen from the accessibility tree and screenshots only, as before.
const seeModelsDirName = "see-models"

var seeHelperKeys = []string{"QIAO_SEE_BIN", "QIAO_SEE_MODELS"}

// withSeeHelper sets QIAO_SEE_BIN / QIAO_SEE_MODELS on dsh's environment.
// Release builds only ever use the copies shipped next to the executable: a
// value Qiao inherited (from whoever started it) is dropped, so no outside
// program can be run as the helper. Dev builds keep an inherited value (a
// helper built elsewhere, other models) and fall back to the shipped copies.
func withSeeHelper(env []string) []string {
	if !desktopToolsOn {
		return withoutKeys(env, seeHelperKeys)
	}
	exe, err := os.Executable()
	if err == nil {
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
	}
	return withSeeHelperFor(env, filepath.Dir(exe), runtime.GOOS, devToolsOn, err == nil)
}

func withSeeHelperFor(env []string, exeDir, goos string, overridable, haveExe bool) []string {
	if !overridable {
		env = withoutKeys(env, seeHelperKeys)
	}
	if !haveExe {
		return env
	}
	has := func(key string) bool {
		for _, e := range env {
			if k, _, _ := strings.Cut(e, "="); strings.EqualFold(k, key) {
				return true
			}
		}
		return false
	}
	name := "qiao-see"
	if goos == "windows" {
		name += ".exe"
	}
	if !has("QIAO_SEE_BIN") {
		if bin := filepath.Join(exeDir, name); isRegularFile(bin) {
			env = append(env, "QIAO_SEE_BIN="+bin)
		}
	}
	if !has("QIAO_SEE_MODELS") {
		dir := filepath.Join(exeDir, seeModelsDirName)
		if goos == "darwin" {
			dir = filepath.Join(exeDir, "..", "Resources", seeModelsDirName)
		}
		// det-tiny + rec-tiny are what the helper loads first (-size tiny).
		if isRegularFile(filepath.Join(dir, "det-tiny.onnx")) && isRegularFile(filepath.Join(dir, "rec-tiny.onnx")) {
			env = append(env, "QIAO_SEE_MODELS="+filepath.Clean(dir))
		}
	}
	return env
}

func withoutKeys(env []string, keys []string) []string {
	out := make([]string, 0, len(env))
	for _, e := range env {
		k, _, _ := strings.Cut(e, "=")
		drop := false
		for _, key := range keys {
			if strings.EqualFold(k, key) {
				drop = true
			}
		}
		if !drop {
			out = append(out, e)
		}
	}
	return out
}

func isRegularFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.Mode().IsRegular()
}
