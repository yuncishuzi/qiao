//go:build !windows

package app

import (
	"path/filepath"
	"syscall"
)

// statfsFree is the space free to this user on dir's volume, asking the
// nearest existing parent when dir is not there yet (a first start).
func statfsFree(dir string) (uint64, bool) {
	for {
		var st syscall.Statfs_t
		if err := syscall.Statfs(dir, &st); err == nil {
			return uint64(st.Bavail) * uint64(st.Bsize), true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return 0, false
		}
		dir = parent
	}
}
