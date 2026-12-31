package app

import (
	"testing"
	"time"
)

// waitForOldClient waits for the pid QIAO_UPDATE_FROM_PID names whatever its
// exe is called, unless that pid now belongs to a process started later.
func TestStartedBefore(t *testing.T) {
	self := time.Date(2026, 11, 30, 12, 32, 33, 0, time.UTC)
	if !startedBefore(self.Add(-time.Minute), self) {
		t.Error("the chooser that started us")
	}
	if !startedBefore(self, self) {
		t.Error("same tick")
	}
	if startedBefore(self.Add(time.Second), self) {
		t.Error("a pid reused after we started")
	}
	if startedBefore(time.Time{}, self) {
		t.Error("unknown start")
	}
}
