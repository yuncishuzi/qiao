package app

import (
	"errors"
	"fmt"
	"syscall"
)

// Errnos syscall lacks.
const (
	errorSharingViolation syscall.Errno = 32
	errorHandleDiskFull   syscall.Errno = 39
	errorDiskFull         syscall.Errno = 112
	errorVirusInfected    syscall.Errno = 225
	errorVirusDeleted     syscall.Errno = 226
)

// renameBusy reports a rename refused because something holds a file in the
// tree open: ERROR_ACCESS_DENIED for a directory, ERROR_SHARING_VIOLATION
// for a file. Go's own cmd/go retries the same two (internal/robustio).
func renameBusy(err error) bool {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return false
	}
	return errno == syscall.ERROR_ACCESS_DENIED || errno == errorSharingViolation
}

// blockedBySecurity reports a write or rename refused on this computer: a
// file held open or access denied (renameBusy), or a file security software
// flagged as a virus.
func blockedBySecurity(err error) bool {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return false
	}
	return renameBusy(err) || errno == errorVirusInfected || errno == errorVirusDeleted
}

func diskFull(err error) bool {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return false
	}
	return errno == errorDiskFull || errno == errorHandleDiskFull
}

// blockedAdviceFmt is what to do when blockedBySecurity: Qiao's program
// files live in the install folder (installDir, %LOCALAPPDATA%\Programs\Qiao
// by default), and 360, 火绒 and 电脑管家 are what block them.
const blockedAdviceFmt = `被安全软件拦住了：把 %s 加入 360/火绒/电脑管家 的信任区后点重试`

func blockedAdvice() string { return fmt.Sprintf(blockedAdviceFmt, installDir()) }
