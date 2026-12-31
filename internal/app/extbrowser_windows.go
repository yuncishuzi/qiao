//go:build windows

package app

import "path/filepath"

func init() {
	// Whether bsk was there before the layout move (extbrowser.go bskHadInstall).
	bskLayoutStatePath = layoutStatePath
	bskOldDir = func() string { return filepath.Join(roamingDir(), bskDirName) }
}
