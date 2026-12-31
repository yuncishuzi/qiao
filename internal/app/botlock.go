package app

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// The Bot team (plugins/qiao-bot, src/host/home-lock.js) lets one dsh write it:
// the first to load takes <home>/bot/state.lock and every later one only reads,
// with 「另一个 Qiao 窗口正在使用这个团队」 on the Bot page. A dsh this shell ends
// is killed, so the lock it held stays on disk, and the next dsh decides by the
// pid and heartbeat in it whether the holder is gone. After 「重启更新」 that went
// wrong (2026-12-09): the old dsh had not finished dying, Windows had already
// given its pid to another process, or macOS had renamed the machine so the
// lock looked like another computer's — and the new Qiao stayed read-only.
//
// The home is Qiao's own and only one Qiao runs, so before a dsh starts nothing
// else may hold the team: freeBotLock clears the lock the last dsh left, after
// waiting for that dsh (or ending it) when it is still alive.

// botLockFile is what home-lock.js writes.
type botLockFile struct {
	PID   int    `json:"pid"`
	Host  string `json:"host"`
	Since int64  `json:"since"` // ms since the epoch, when the lock was taken
}

// botLockProcess looks at the process a lock names. Swapped in tests.
type botLockProcess interface {
	// alive reports a running process with this pid.
	alive(pid int) bool
	// isDSH reports a running node that started no later than at: the dsh that
	// took the lock then, not a process that got its pid since.
	isDSH(pid int, at time.Time) bool
	// end kills the process and what it started.
	end(pid int)
}

var botLockProcs botLockProcess = osBotLockProcess{}

const (
	// botLockExitWait is how long a dsh still dying gets before it is ended.
	botLockExitWait = 5 * time.Second
	// botLockKillWait bounds the wait after ending it.
	botLockKillWait = 2 * time.Second
	// botLockClockSlack: process start times come in whole seconds on macOS.
	botLockClockSlack = 2 * time.Second
)

func botLockPath(home string) string {
	return filepath.Join(home, "bot", "state.lock")
}

// freeBotLock runs right before this shell starts dsh on home.
func freeBotLock(home string) {
	// In development DSH_HOME may be ~/.dsh, shared with a dsh Web the developer
	// runs: that one is a live holder, not a leftover (home-lock.js decides).
	if strings.TrimSpace(os.Getenv("DSH_HOME")) != "" {
		return
	}
	freeBotLockWith(botLockPath(home), botLockProcs, botLockExitWait, 100*time.Millisecond)
}

func freeBotLockWith(path string, procs botLockProcess, exitWait, poll time.Duration) {
	data, err := os.ReadFile(path)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("bot lock: %v", err)
		}
		return
	}
	var lock botLockFile
	if json.Unmarshal(data, &lock) != nil || lock.PID <= 0 {
		// No dsh runs now, so nobody is half-way through writing it.
		removeBotLock(path, "unreadable")
		return
	}
	if lock.PID == os.Getpid() {
		return
	}
	at := time.UnixMilli(lock.Since).Add(botLockClockSlack)
	if lock.Since <= 0 || !procs.alive(lock.PID) || !procs.isDSH(lock.PID, at) {
		removeBotLock(path, "its dsh is gone")
		return
	}
	// The last dsh is still running: dying (killed a moment ago) or left
	// behind by a client that did not end it.
	log.Printf("bot lock: dsh %d (host %q) still holds the Bot team; waiting for it", lock.PID, lock.Host)
	if waitBotLockExit(procs, lock.PID, exitWait, poll) {
		removeBotLock(path, "its dsh has exited")
		return
	}
	log.Printf("bot lock: dsh %d did not exit in %s; ending it", lock.PID, exitWait)
	procs.end(lock.PID)
	if waitBotLockExit(procs, lock.PID, botLockKillWait, poll) {
		removeBotLock(path, "its dsh was ended")
		return
	}
	log.Printf("bot lock: dsh %d is still running; the Bot team may open read-only", lock.PID)
}

func waitBotLockExit(procs botLockProcess, pid int, wait, poll time.Duration) bool {
	deadline := time.Now().Add(wait)
	for procs.alive(pid) {
		if !time.Now().Before(deadline) {
			return false
		}
		time.Sleep(poll)
	}
	return true
}

func removeBotLock(path, why string) {
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("bot lock: remove %s: %v", path, err)
		return
	}
	log.Printf("bot lock: cleared the lock the last dsh left (%s)", why)
}
