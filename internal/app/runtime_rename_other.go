//go:build !windows

package app

import (
	"errors"
	"io/fs"
	"syscall"
)

// renameBusy is Windows-only: elsewhere an open file never blocks a rename,
// so a failure is real and retrying would only delay the error.
func renameBusy(error) bool { return false }

// blockedBySecurity reports a write or rename the system refused.
func blockedBySecurity(err error) bool { return errors.Is(err, fs.ErrPermission) }

func diskFull(err error) bool { return errors.Is(err, syscall.ENOSPC) }

func blockedAdvice() string {
	return "没有权限写入 Qiao 的目录（可能被安全软件拦住了），处理后点重试"
}
