package app

import (
	"bytes"
	"io"
	"log"
	"os"
	"sync"
)

// Before qiao.log is open (its folder may be about to move, layout_windows.go)
// log lines are held here and written to the file once it is.
var earlyLog struct {
	mu  sync.Mutex
	buf *bytes.Buffer
	w   io.Writer
}

func holdEarlyLog() {
	earlyLog.mu.Lock()
	defer earlyLog.mu.Unlock()
	if earlyLog.buf != nil {
		return
	}
	earlyLog.buf = &bytes.Buffer{}
	earlyLog.w = io.MultiWriter(earlyLog.buf, os.Stderr)
	log.SetOutput(earlyLog.w)
}

// flushEarlyLog writes the held lines to the log, which startLogFile has
// pointed at the file by now (or back at stderr when it could not open it).
func flushEarlyLog() {
	earlyLog.mu.Lock()
	buf, w := earlyLog.buf, earlyLog.w
	earlyLog.buf, earlyLog.w = nil, nil
	earlyLog.mu.Unlock()
	if buf == nil {
		return
	}
	if log.Writer() == w {
		// No file: the lines already went to stderr.
		log.SetOutput(os.Stderr)
		return
	}
	if buf.Len() > 0 {
		_, _ = log.Writer().Write(buf.Bytes())
	}
}
