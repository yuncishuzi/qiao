package app

import (
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
)

// Qiao also writes its log to a file: a release build on Windows has no
// console, so log.Printf on its own leaves a failed component install
// ("Office 组件没准备好", a bsk download that never lands) invisible — the user
// sees the row, and nobody can say why. <localDataDir>/logs/qiao.log.
const (
	logFileName = "qiao.log"
	// logMaxBytes rotates the file; the previous file is kept as qiao.1.log,
	// so a report covers this launch and the one before it.
	logMaxBytes = 2 << 20
)

func logDir() string {
	if d := strings.TrimSpace(os.Getenv("QIAO_LOG_DIR")); d != "" {
		return d
	}
	return userDataDir("logs")
}

func logFilePath() string {
	return filepath.Join(logDir(), logFileName)
}

// openLogFile appends to the log file, rotating it first when it grew too
// big. It returns nil when the file cannot be opened: logging then stays on
// stderr, as before.
func openLogFile() io.Writer {
	dir := logDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil
	}
	path := logFilePath()
	if fi, err := os.Stat(path); err == nil && fi.Size() > logMaxBytes {
		_ = os.Rename(path, filepath.Join(dir, "qiao.1.log"))
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil
	}
	return f
}

// logFile is the open log, closed again by stopLogFile.
var logFile *os.File

// stderrOnLog: the process's standard error is logFile (redirectStderrToLog).
var stderrOnLog bool

// stopLogFile puts the log back on stderr and lets go of the file, for the
// uninstall that is about to delete the folder it is in: a Windows uninstall
// held its own qiao.log open and could not remove it ("being used by another
// process").
func stopLogFile() {
	log.SetOutput(os.Stderr)
	_ = debug.SetCrashOutput(nil, debug.CrashOptions{})
	if stderrOnLog {
		stderrOnLog = false
		restoreStderr()
	}
	if logFile != nil {
		_ = logFile.Close()
		logFile = nil
	}
}

// startLogFile sends the package log to the file and keeps stderr, so a build
// from a terminal still prints. Called once, before anything can fail.
func startLogFile() {
	w := openLogFile()
	if w == nil {
		return
	}
	if f, ok := w.(*os.File); ok {
		logFile = f
	}
	log.SetOutput(io.MultiWriter(w, os.Stderr))
	// A crash (an unrecovered panic, a fatal runtime error) also goes to the
	// file: a GUI exe's stderr goes nowhere, so a Qiao that flashed its tray
	// icon and vanished left nothing to read (2026-11-10, Windows). Where
	// there is no stderr at all the file becomes it, first lines included
	// (redirectStderrToLog); elsewhere SetCrashOutput copies the crash.
	if f, ok := w.(*os.File); ok {
		if redirectStderrToLog(f) {
			stderrOnLog = true
		} else if err := debug.SetCrashOutput(f, debug.CrashOptions{}); err != nil {
			log.Printf("crash output: %v", err)
		}
	}
	exe, _ := os.Executable()
	log.Printf("Qiao %s starting: %s (pid %d)", versionText(), exe, os.Getpid())
	log.Print(environmentLine())
}
