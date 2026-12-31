//go:build !windows

package app

import (
	"os"
	"path/filepath"
)

// makeDirLink makes link a relative symlink to target, so the tree can be
// renamed as a whole.
func makeDirLink(link, target string) error {
	rel, err := filepath.Rel(filepath.Dir(link), target)
	if err != nil {
		return err
	}
	return os.Symlink(rel, link)
}

func dirLinkPointsTo(link, target string) bool {
	got, err := os.Readlink(link)
	if err != nil {
		return false
	}
	want, err := filepath.Rel(filepath.Dir(link), target)
	return err == nil && got == want
}

// removeAllNoFollow is os.RemoveAll, which never follows a symlink here.
func removeAllNoFollow(path string) error { return os.RemoveAll(path) }
