//go:build darwin

package app

import (
	"os/exec"
	"sync"
)

// quickSay speaks text with the system's voice when the box's page has no
// speech of its own; a new text, or an empty one, stops what it was saying.
var quickSaying struct {
	mu  sync.Mutex
	cmd *exec.Cmd
}

func quickSay(text string) {
	quickSaying.mu.Lock()
	defer quickSaying.mu.Unlock()
	if c := quickSaying.cmd; c != nil && c.Process != nil {
		_ = c.Process.Kill()
	}
	quickSaying.cmd = nil
	if text == "" {
		return
	}
	if r := []rune(text); len(r) > 200 {
		text = string(r[:200])
	}
	// Tingting is macOS's Chinese voice; without it, the default voice.
	cmd := exec.Command("/usr/bin/say", "-v", "Tingting", "--", text)
	if err := cmd.Start(); err != nil {
		cmd = exec.Command("/usr/bin/say", "--", text)
		if cmd.Start() != nil {
			return
		}
	}
	quickSaying.cmd = cmd
	go func() { _ = cmd.Wait() }()
}
