package app

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// devPluginsKey points a dev build at a working tree's plugins directory
// (…/internal/app/plugins) instead of the copy embedded in the binary, so a
// plugin edit shows without rebuilding or restarting (用户 2026-12-03: page
// style tweaks should apply like web development):
//
//   - pluginsDir() is that directory, so qiao.patch.yml loads every Qiao
//     plugin from it, and writePlugins leaves it alone (never writes into a
//     source tree);
//   - the startup pack is not used (its plugin part is the embedded copy;
//     pluginsDirCurrent is false there, as the directory has no stamp);
//   - dsh's hmr row watches it (qiao.patch.yml): a changed client.js is
//     swapped into the open page, a changed node half reloads that plugin.
//
// Only dev builds read it (devToolsOn); a release build ignores it and never
// hands it to dsh (withDevPlugins).
const devPluginsKey = "QIAO_DEV_PLUGINS"

// devPluginsDir is the directory QIAO_DEV_PLUGINS names in a dev build, "" when
// unset, in a release build, or when it is not a plugins directory (it must
// hold dsh-qiao-ui/package.json, which every Qiao plugin page needs).
var devPluginsDir = sync.OnceValue(func() string { return devPluginsFrom(os.Getenv(devPluginsKey), devToolsOn) })

func devPluginsFrom(value string, on bool) string {
	value = strings.TrimSpace(value)
	if !on || value == "" {
		return ""
	}
	dir, err := filepath.Abs(value)
	if err != nil {
		log.Printf("dev plugins: %s=%q ignored: %v", devPluginsKey, value, err)
		return ""
	}
	if fi, err := os.Stat(filepath.Join(dir, "dsh-qiao-ui", "package.json")); err != nil || !fi.Mode().IsRegular() {
		log.Printf("dev plugins: %s=%q ignored: not a Qiao plugins directory", devPluginsKey, value)
		return ""
	}
	return dir
}

// withDevPlugins drops any QIAO_DEV_PLUGINS the shell inherited and, when dir
// is set, passes it on: qiao.patch.yml's hmr row watches it.
func withDevPlugins(env []string, dir string) []string {
	out := make([]string, 0, len(env)+1)
	for _, e := range env {
		k, _, _ := strings.Cut(e, "=")
		if strings.EqualFold(k, devPluginsKey) {
			continue
		}
		out = append(out, e)
	}
	if dir != "" {
		out = append(out, devPluginsKey+"="+filepath.ToSlash(dir))
	}
	return out
}
