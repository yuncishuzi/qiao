//go:build windows

package app

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// makeDirLink makes link a directory junction to target; a junction holds
// an absolute path.
func makeDirLink(link, target string) error {
	abs, err := filepath.Abs(target)
	if err != nil {
		return err
	}
	return makeJunction(link, abs)
}

func dirLinkPointsTo(link, target string) bool {
	fi, err := os.Lstat(link)
	if err != nil || !isDirLink(fi) {
		return false
	}
	got, err := os.Readlink(link)
	if err != nil {
		return false
	}
	abs, err := filepath.Abs(target)
	return err == nil && strings.EqualFold(filepath.Clean(got), filepath.Clean(abs))
}

// removeAllNoFollow deletes path without ever deleting what a junction or
// symlink inside it points to: every link is removed on its own first (a
// junction goes with RemoveDirectory, its target untouched), then the rest.
// os.RemoveAll is not trusted with that here: it opens a directory it could
// not delete to empty it, and nothing says that open does not go through a
// junction — a renamed runtime's junctions point into the live one.
func removeAllNoFollow(path string) error {
	fi, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return os.RemoveAll(path)
	}
	if !fi.IsDir() {
		// A link (or file) itself: Remove takes the link, never its target.
		return os.Remove(path)
	}
	var linkErr error
	_ = filepath.WalkDir(path, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			// Unreadable: RemoveAll below reports it.
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		// WalkDir never enters a link (it is not ModeDir).
		if !d.IsDir() && d.Type()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			if err := os.Remove(p); err != nil && linkErr == nil {
				linkErr = err
			}
		}
		return nil
	})
	if linkErr != nil {
		// Never go on to RemoveAll with a link still in the tree.
		return linkErr
	}
	return os.RemoveAll(path)
}
