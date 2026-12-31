//go:build windows

package app

import (
	"os"

	"golang.org/x/sys/windows"
)

// makeJunction makes link a directory junction to target. A junction needs
// no administrator rights (a symlink does) and old absolute paths through
// link keep working.
func makeJunction(link, target string) error {
	if err := os.Mkdir(link, 0o755); err != nil {
		return err
	}
	p, err := windows.UTF16PtrFromString(link)
	if err != nil {
		_ = os.Remove(link)
		return err
	}
	h, err := windows.CreateFile(p, windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		_ = os.Remove(link)
		return err
	}
	data := mountPointReparseData(target)
	var n uint32
	err = windows.DeviceIoControl(h, windows.FSCTL_SET_REPARSE_POINT, &data[0], uint32(len(data)), nil, 0, &n, nil)
	_ = windows.CloseHandle(h)
	if err != nil {
		_ = os.Remove(link)
		return err
	}
	return nil
}
