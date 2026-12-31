package app

import (
	"log"
	"path/filepath"
	"sync"
	"time"
)

// Trees being thrown away (a replaced runtime's kept copy, old .old-* trees,
// leftovers of an earlier discard) are renamed to a .qiao-discard-* name at
// once, which frees their name, and deleted later off the launch's critical
// path (2026-12-01): a full runtime kept as dsh-runtime.prev is ~43k files,
// and deleting it before the new runtime was in made dsh wait on it. The
// deletion waits for dsh's start (releaseDiscards), or discardDelay when no
// dsh starts in this process, so it does not compete with the unpack and the
// first launch for the disk and the antivirus. What a quit cuts short stays
// under its .qiao-discard-* name: the next install (cleanOldTrees) or launch
// deletes it, and uninstall knows the prefix (installDirPrefixes).
var discardDelay = 2 * time.Minute

// pendingDiscard is a queued deletion with the remover of the moment it was
// queued (runtimeRemoveAll; tests swap it).
type pendingDiscard struct {
	dir    string
	remove func(string) error
}

var bgDiscards = struct {
	mu       sync.Mutex
	released bool
	timer    *time.Timer
	pending  []pendingDiscard
	inFlight map[string]bool
	wg       sync.WaitGroup
}{inFlight: map[string]bool{}}

// removeLater deletes dir (a .qiao-discard-* tree) in the background once
// discards are released. A dir already queued or being deleted is skipped.
func removeLater(dir string) {
	d := &bgDiscards
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.inFlight[dir] {
		return
	}
	d.inFlight[dir] = true
	if !d.released {
		d.pending = append(d.pending, pendingDiscard{dir, runtimeRemoveAll})
		if d.timer == nil {
			d.timer = time.AfterFunc(discardDelay, func() { releaseDiscards("no dsh start yet") })
		}
		return
	}
	d.wg.Add(1)
	go removeDiscard(dir, runtimeRemoveAll)
}

// releaseDiscards starts deleting the queued discards, and every later one at
// once. The launch calls it right after dsh started.
func releaseDiscards(why string) {
	d := &bgDiscards
	d.mu.Lock()
	if d.released {
		d.mu.Unlock()
		return
	}
	d.released = true
	if d.timer != nil {
		d.timer.Stop()
		d.timer = nil
	}
	todo := d.pending
	d.pending = nil
	d.wg.Add(len(todo))
	d.mu.Unlock()
	if len(todo) > 0 {
		log.Printf("install: deleting %d discarded trees in the background (%s)", len(todo), why)
	}
	for _, p := range todo {
		go removeDiscard(p.dir, p.remove)
	}
}

// removeDiscard deletes dir with remove (removeAllNoFollow: never through a
// slim runtime's junctions).
func removeDiscard(dir string, remove func(string) error) {
	defer bgDiscards.wg.Done()
	began := time.Now()
	err := remove(dir)
	if err != nil {
		log.Printf("install: 要丢掉的 %s 删不掉，下次再试（%s）: %s", dir, fmtStepDuration(time.Since(began)), logErr(err))
	} else {
		log.Printf("install: deleted the discarded %s in the background in %s", filepath.Base(dir), fmtStepDuration(time.Since(began)))
	}
	bgDiscards.mu.Lock()
	delete(bgDiscards.inFlight, dir)
	bgDiscards.mu.Unlock()
}

// waitDiscards waits for the background deletions under way (tests).
func waitDiscards() { bgDiscards.wg.Wait() }

// sweepInstallDiscards queues the runtime's .qiao-discard-* trees (the
// runtime's and its kept copy's), then lets the deletions go: the launch calls
// it once dsh started.
func sweepInstallDiscards(why string) {
	sweepDiscards(runtimeCacheDir())
	releaseDiscards(why)
}

// sweepDiscards queues the .qiao-discard-* trees beside dest that an earlier
// run left (a quit while deleting), so they do not sit there until the next
// install.
func sweepDiscards(dest string) {
	discards, _ := filepath.Glob(discardGlob(dest))
	for _, d := range discards {
		removeLater(d)
	}
}
