package app

import (
	"os"
	"strings"
)

// 「自动电脑操作」 (dsh-cua's ui-cua row, config `enabled`) is off in dsh by
// default, and while it is off dsh loads no computer use at all, so the first
// ⌥Space or desktop request just failed (user 12-21: turn it on by default,
// in release builds too).
//
// Real mouse and keyboard input is a second switch in the same row
// (`blockSystemInput`, 「允许请求使用系统鼠标和键盘」), off in dsh by default
// too. While it is off dsh rejects any call that carries useSystemInput
// (`Unrecognized key: "useSystemInput"`), so with the desktop tool every click
// on a mini program, a canvas or iPhone Mirroring failed on a new computer
// (12-25). It is written the same way: only while the layer does not say, also
// for rows an earlier build wrote with `enabled` alone, and only in builds
// with the desktop tool (desktopToolsOn).
//
// It cannot go in qiao.patch.yml: that is a --patch overlay, which dsh applies
// after the profile's own layer, so it would switch it back on at every launch
// after the user turned it off in 扩展 → 插件. Instead the default is written
// into the profile's own layer (where that switch writes too), and only while
// the layer says nothing about it: once the user has chosen, it is left alone.

const cuaRowID = "ui-cua"

// defaultComputerUseOn writes `enabled: true`, and in builds with the desktop
// tool `blockSystemInput: false`, for ui-cua into the web profile's patch layer
// under home. A key the layer already sets, either way, is left alone.
func defaultComputerUseOn(home string) error {
	if home == "" {
		return nil
	}
	path := webProfilePatchPath(home)
	raw, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	if os.IsNotExist(err) {
		if _, statErr := os.Stat(webProfileDir(home)); statErr != nil {
			return nil // no profile yet: dsh creates it, the next launch sets the default
		}
	}
	text := string(raw)
	next, changed := withComputerUseDefault(text, desktopToolsOn)
	if !changed {
		return nil
	}
	if text == "" || strings.TrimSpace(stripYAMLComments(text)) == "" || isEmptyListPatch(text) {
		return appendPatchBlock(path, text, cuaDefaultBlock(desktopToolsOn))
	}
	return writeFileAtomic(path, next, 0o644)
}

// cuaDefaults are the config lines Qiao sets when the profile does not.
func cuaDefaults(systemInput bool) []string {
	keys := []string{"enabled: true"}
	if systemInput {
		keys = append(keys, "blockSystemInput: false")
	}
	return keys
}

func cuaDefaultBlock(systemInput bool) string {
	return "- id: " + cuaRowID + "\n  name: \"@deepseek-ai/dsh-cua\"\n  config:\n    " + strings.Join(cuaDefaults(systemInput), "\n    ") + "\n"
}

func isEmptyListPatch(text string) bool {
	core := strings.TrimSpace(stripYAMLComments(text))
	return core == "[]" || core == "[ ]"
}

// withComputerUseDefault returns text with the cuaDefaults ui-cua does not set
// yet, and whether it changed anything: a key the row already sets (either way)
// is kept; missing ones go into its config block (made when missing); no ui-cua
// row gets one appended.
func withComputerUseDefault(text string, systemInput bool) (string, bool) {
	lines := strings.Split(text, "\n")
	start := -1
	for i, line := range lines {
		if id, ok := parseYAMLID(strings.TrimSpace(line)); ok && id == cuaRowID && !strings.HasPrefix(line, " ") {
			start = i
			break
		}
	}
	if start < 0 {
		if text != "" && !strings.HasSuffix(text, "\n") {
			text += "\n"
		}
		return text + cuaDefaultBlock(systemInput), true
	}
	end := len(lines)
	for i := start + 1; i < len(lines); i++ {
		if strings.HasPrefix(lines[i], "- ") || lines[i] == "-" {
			end = i
			break
		}
	}
	configAt := -1
	set := map[string]bool{}
	for i := start + 1; i < end; i++ {
		t := strings.TrimSpace(lines[i])
		if strings.HasPrefix(lines[i], "  config:") {
			if t != "config:" {
				return text, false // an inline config (`config: {...}`): not edited by lines; leave it to the user
			}
			configAt = i
			continue
		}
		if configAt >= 0 && strings.HasPrefix(lines[i], "    ") {
			if key, _, ok := strings.Cut(t, ":"); ok {
				set[key] = true
			}
		}
	}
	var missing []string
	for _, line := range cuaDefaults(systemInput) {
		if key, _, _ := strings.Cut(line, ":"); !set[key] {
			missing = append(missing, "    "+line)
		}
	}
	if len(missing) == 0 {
		return text, false
	}
	var out []string
	if configAt >= 0 {
		out = append(out, lines[:configAt+1]...)
		out = append(out, missing...)
		out = append(out, lines[configAt+1:]...)
	} else {
		at := end // the end of the row, before any blank lines that close it
		for at > start+1 && strings.TrimSpace(lines[at-1]) == "" {
			at--
		}
		out = append(out, lines[:at]...)
		out = append(out, "  config:")
		out = append(out, missing...)
		out = append(out, lines[at:]...)
	}
	return strings.Join(out, "\n"), true
}
