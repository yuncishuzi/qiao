package app

import (
	"log"
	"os"
	"time"
)

// busyRenameWaits spaces the retries of a runtime-tree rename that Windows
// refused because a file inside is still open: antivirus (Defender, 360,
// 火绒) scans the node.exe and DLLs we just unpacked, and a directory with
// any open file cannot be renamed until it lets go. Scans of the ~52 MB tree
// take seconds, so the budget is about 15 s.
var busyRenameWaits = []time.Duration{
	200 * time.Millisecond, 500 * time.Millisecond, time.Second,
	2 * time.Second, 3 * time.Second, 4 * time.Second, 5 * time.Second,
}

// runtimeRename and runtimeRenameBusy are swapped in tests.
var (
	runtimeRename     = os.Rename
	runtimeRenameBusy = renameBusy
)

// renameWhenFree renames a runtime tree, waiting out a file briefly held open
// in it. Any other error (and every error off Windows) returns at once.
func renameWhenFree(from, to string) error {
	err := runtimeRename(from, to)
	for i, wait := range busyRenameWaits {
		if err == nil || !runtimeRenameBusy(err) {
			break
		}
		if i == 0 {
			log.Printf("install: %s 里有文件被占着（多半是杀毒软件在扫描），等它放开再换: %v", from, err)
		}
		time.Sleep(wait)
		err = runtimeRename(from, to)
	}
	if err != nil {
		log.Printf("install: rename %s → %s failed: %s", from, to, logErr(err))
	}
	return err
}
