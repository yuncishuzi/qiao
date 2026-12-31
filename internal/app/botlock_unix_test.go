//go:build unix

package app

import (
	"os/exec"
	"testing"
	"time"
)

// A real node: named node, started before now and after a minute ago.
func TestOSBotLockProcessFindsNode(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node on PATH")
	}
	cmd := exec.Command(node, "-e", "setTimeout(() => {}, 30000)")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	pid := cmd.Process.Pid
	var p osBotLockProcess
	if !p.alive(pid) {
		t.Fatal("running node not alive")
	}
	if !p.isDSH(pid, time.Now().Add(botLockClockSlack)) {
		t.Fatal("node started before the lock was not taken for the dsh")
	}
	if p.isDSH(pid, time.Now().Add(-time.Minute)) {
		t.Fatal("node started after the lock was taken for the dsh")
	}
	sleep := exec.Command("sleep", "30")
	if err := sleep.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sleep.Process.Kill(); _ = sleep.Wait() })
	if p.isDSH(sleep.Process.Pid, time.Now().Add(time.Minute)) {
		t.Fatal("sleep taken for the dsh")
	}
	p.end(pid)
	_ = cmd.Wait()
	if p.alive(pid) {
		t.Fatal("ended node still alive")
	}
}
