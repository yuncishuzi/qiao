//go:build darwin

package app

import (
	"encoding/binary"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Another process playing (afplay, digital silence: nothing heard) is seen;
// this process itself never is. Skipped where it cannot be told (before
// macOS 14.2), into headphones, or with something else playing already.
func TestQuickOthersPlayingSeesAnotherProcess(t *testing.T) {
	if _, err := os.Stat("/usr/bin/afplay"); err != nil {
		t.Skip("no afplay")
	}
	if quickOutputHeadphones() {
		t.Skip("the output is headphones")
	}
	switch quickOthersState() {
	case -1:
		t.Skip("no process list on this system")
	case 1:
		t.Skip("something plays already")
	}
	wav := filepath.Join(t.TempDir(), "quiet.wav")
	const rate, secs = 16000, 4
	data := make([]byte, rate*2*secs)
	head := make([]byte, 44)
	copy(head, "RIFF")
	binary.LittleEndian.PutUint32(head[4:], uint32(36+len(data)))
	copy(head[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(head[16:], 16)
	binary.LittleEndian.PutUint16(head[20:], 1)
	binary.LittleEndian.PutUint16(head[22:], 1)
	binary.LittleEndian.PutUint32(head[24:], rate)
	binary.LittleEndian.PutUint32(head[28:], rate*2)
	binary.LittleEndian.PutUint16(head[32:], 2)
	binary.LittleEndian.PutUint16(head[34:], 16)
	copy(head[36:], "data")
	binary.LittleEndian.PutUint32(head[40:], uint32(len(data)))
	if err := os.WriteFile(wav, append(head, data...), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("/usr/bin/afplay", wav)
	if err := cmd.Start(); err != nil {
		t.Skip("afplay:", err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	seen := false
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end) && !seen; time.Sleep(50 * time.Millisecond) {
		seen = quickOthersState() == 1
	}
	if !seen {
		t.Fatal("another process playing was not seen")
	}
	// The one playing taken as this app: never counted (the app's own sound, its web view's, its say).
	if got := quickOthersStateFor(cmd.Process.Pid); got != 0 {
		t.Fatalf("the process itself counted: %d", got)
	}
	_ = cmd.Process.Kill()
	_ = cmd.Wait()
	gone := false
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end) && !gone; time.Sleep(50 * time.Millisecond) {
		gone = quickOthersState() == 0
	}
	if !gone {
		t.Fatal("still seen after it stopped")
	}
}
