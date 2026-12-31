package app

import (
	_ "embed"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// launchPatch is layered over the stock web profile on every dsh launch
// (--patch); see the file for what it changes and the env it reads.
//
//go:embed qiao.patch.yml
var launchPatch []byte

// plugins holds Qiao's own dsh plugins, one directory each, named dsh-qiao-*
// (plugins_embed_dev.go / plugins_embed_production.go: release builds leave
// out the dev-only ones). dsh-qiao-kb is the knowledge base's plugin, kept only
// here (the knowledge-base repo no longer holds a copy): memory profile,
// end-of-session distill, the kb skills and the library panel.

// pluginsDirToken stands in the patch for the absolute plugins directory,
// which depends on the user's config dir.
const pluginsDirToken = "{{QIAO_PLUGINS}}"

// runtimeDirToken stands in the patch for the dsh runtime directory: rows that
// load a package the runtime installs beside dsh (outside dsh's own dependency
// tree, which is all dsh resolves bare names in) name its file under it.
const runtimeDirToken = "{{QIAO_DSH_RUNTIME}}"

func launchPatchPath() string {
	return installDirPath("qiao.patch.yml")
}

func pluginsDir() string {
	// A dev build pointed at a working tree loads the plugins from there (devplugins.go).
	if dir := devPluginsDir(); dir != "" {
		return dir
	}
	return installDirPath("plugins")
}

// legacyKBPluginDir is where builds before the dsh-qiao-* names wrote the kb
// plugin.
func legacyKBPluginDir() string {
	return installDirPath("kb-plugin")
}

// writeLaunchPatch refreshes the on-disk copies dsh reads, so a client update
// always launches with the patch and plugins it shipped with.
func writeLaunchPatch() error {
	path := launchPatchPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	pluginErr := writePlugins()
	hookErr := writeStartupHook()
	_ = os.RemoveAll(legacyKBPluginDir())
	patch := string(launchPatch)
	if !devPluginsEmbedded {
		patch = withoutDevRows(patch)
	}
	patch = strings.ReplaceAll(patch, pluginsDirToken, filepath.ToSlash(pluginsDir()))
	patch = strings.ReplaceAll(patch, runtimeDirToken, filepath.ToSlash(runtimeCacheDir()))
	return errors.Join(pluginErr, hookErr, writeFileAtomic(path, patch, 0o644))
}

// pluginsStampName is the file in the plugins directory holding the hash of
// the embedded plugins it was written from (embeddedPluginsHash).
const pluginsStampName = ".qiao-plugins-hash"

// pluginsDirCurrent says whether the plugins directory was written from the
// embedded plugins of this build.
// The stamp alone is not enough (review 2026-11-30): a file deleted or cut
// short later (quarantined by security software, a cleanup tool) would never
// be put back, and that plugin would fail every start once the startup pack
// no longer hides it. Every embedded file must be there with its size; a stat
// does not make Defender scan the file.
func pluginsDirCurrent() bool {
	sum := embeddedPluginsHash()
	dir := pluginsDir()
	b, err := os.ReadFile(filepath.Join(dir, pluginsStampName))
	if sum == "" || err != nil || strings.TrimSpace(string(b)) != sum {
		return false
	}
	sizes := embeddedPluginSizes()
	if sizes == nil {
		return false
	}
	for rel, size := range sizes {
		fi, err := os.Stat(filepath.Join(dir, filepath.FromSlash(rel)))
		if err != nil || !fi.Mode().IsRegular() || fi.Size() != size {
			return false
		}
	}
	return true
}

// embeddedPluginSizes is every embedded plugin file's size, by slash path
// below plugins/; nil when the embed cannot be read.
var embeddedPluginSizes = sync.OnceValue(func() map[string]int64 {
	sub, err := fs.Sub(plugins, "plugins")
	if err != nil {
		return nil
	}
	out := map[string]int64{}
	err = fs.WalkDir(sub, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() {
			return err
		}
		fi, err := d.Info()
		if err != nil {
			return err
		}
		out[p] = fi.Size()
		return nil
	})
	if err != nil {
		return nil
	}
	return out
})

// writePlugins replaces the plugins directory with the embedded copy, so files
// and plugins dropped from a newer build don't linger. A directory whose stamp
// already equals the embedded hash is left alone (2026-11-30): rewriting its
// ~430 files on every start made Windows Defender scan each of them again on
// the next dsh start, which is most of a warm start there.
func writePlugins() error {
	// Dev plugins: dsh reads the working tree itself; never write into it.
	if dir := devPluginsDir(); dir != "" {
		log.Printf("dev plugins: loading Qiao's plugins from %s (hmr on)", dir)
		return nil
	}
	dir := pluginsDir()
	sum := embeddedPluginsHash()
	if pluginsDirCurrent() {
		return nil
	}
	tmp := dir + ".tmp"
	if err := os.RemoveAll(tmp); err != nil {
		return err
	}
	sub, err := fs.Sub(plugins, "plugins")
	if err != nil {
		return err
	}
	if err := os.CopyFS(tmp, sub); err != nil {
		_ = os.RemoveAll(tmp)
		return err
	}
	// Inside tmp, so the stamp arrives with the files in the one rename.
	if err := os.WriteFile(filepath.Join(tmp, pluginsStampName), []byte(sum+"\n"), 0o644); err != nil {
		_ = os.RemoveAll(tmp)
		return err
	}
	if err := os.RemoveAll(dir); err != nil {
		_ = os.RemoveAll(tmp)
		return err
	}
	return os.Rename(tmp, dir)
}

// devPluginNames are the dev-only plugins (「调试剧本」 and the debug menu):
// release builds embed neither (plugins_embed_production.go), and their patch
// rows go with them (withoutDevRows). dsh-qiao-desktop (computer use, the
// quick box) is not one of them any more: release builds embed it and its row
// is switched by QIAO_DESKTOP_TOOLS (devtools.go).
var devPluginNames = []string{"dsh-qiao-devchat", "dsh-qiao-devmenu"}

// withoutDevRows drops the patch's `- insert:` items whose row loads one of
// devPluginNames, so a release build's patch names no plugin it did not ship.
// An item runs from its `- insert:` line to the next blank line.
func withoutDevRows(patch string) string {
	lines := strings.SplitAfter(patch, "\n")
	out := make([]string, 0, len(lines))
	for i := 0; i < len(lines); i++ {
		if strings.TrimRight(lines[i], "\r\n") != "- insert:" {
			out = append(out, lines[i])
			continue
		}
		end := i + 1
		for end < len(lines) && strings.TrimSpace(lines[end]) != "" {
			end++
		}
		item := strings.Join(lines[i:end], "")
		dev := false
		for _, name := range devPluginNames {
			if strings.Contains(item, pluginsDirToken+"/"+name+"/") {
				dev = true
			}
		}
		if !dev {
			out = append(out, lines[i:end]...)
		}
		i = end - 1
	}
	return strings.Join(out, "")
}
