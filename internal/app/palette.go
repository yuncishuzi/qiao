package app

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
)

// 设置 → 外观 「主题色」: one value for the whole computer, like 界面大小
// (uizoom.go). It lives in shell-prefs.json "palette"; dsh-qiao-settings
// reads it from there (the file's path comes as QIAO_SHELL_PREFS_FILE) to
// write <html data-qu-palette> into the page head before anything paints,
// so every workspace and every dsh restart opens in the same color without
// flashing the default first. The page changes it with qiao:palette:<key>;
// the shell checks the key against qiao-ui's PALETTES and stores it.
const (
	shellPrefPalette      = "palette"
	paletteMessagePrefix  = "qiao:palette:"
	legacyPaletteFileName = "qiao-settings.json"
)

// qiaoPalettes are qiao-ui's PALETTES keys (dsh-qiao-ui/client.js);
// TestPalettesMatchQiaoUI fails when the library adds or drops one.
var qiaoPalettes = [...]string{"cocoa", "blue", "ink", "sandal", "iris", "plum", "pink", "amber", "cyan", "green"}

func validPalette(v string) bool {
	for _, p := range qiaoPalettes {
		if p == v {
			return true
		}
	}
	return false
}

// handlePaletteMessage stores the palette a qiao:palette:<key> message names.
// An unknown key is dropped (the page waits for the value and rolls back).
func handlePaletteMessage(message string) bool {
	rest, found := strings.CutPrefix(message, paletteMessagePrefix)
	if !found {
		return false
	}
	key := strings.TrimSpace(rest)
	if !validPalette(key) {
		log.Printf("palette: ignored unknown %q", key)
		return true
	}
	storeShellPref(shellPrefPalette, key)
	log.Printf("palette: %s", key)
	return true
}

// migratePalette adopts, once, the palette an older Qiao kept per workspace in
// <dsh home>/qiao-settings.json, when the shell has none yet. That file is not
// read again afterwards (nor deleted: an older client started on this home
// still finds it).
func migratePalette(home string) {
	if home == "" || cachedShellPref(shellPrefPalette) != "" {
		return
	}
	b, err := os.ReadFile(filepath.Join(home, legacyPaletteFileName))
	if err != nil {
		return
	}
	var old struct {
		Palette string `json:"palette"`
	}
	if json.Unmarshal(b, &old) != nil || !validPalette(old.Palette) {
		return
	}
	storeShellPref(shellPrefPalette, old.Palette)
	log.Printf("palette: adopted %s from %s", old.Palette, legacyPaletteFileName)
}
