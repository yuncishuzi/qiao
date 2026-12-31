package app

import (
	"errors"
	"testing"
	"time"
)

func stubRuntimeRename(t *testing.T, rename func(from, to string) error, busy func(error) bool) {
	t.Helper()
	oldRename, oldBusy, oldWaits := runtimeRename, runtimeRenameBusy, busyRenameWaits
	runtimeRename, runtimeRenameBusy = rename, busy
	busyRenameWaits = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	t.Cleanup(func() { runtimeRename, runtimeRenameBusy, busyRenameWaits = oldRename, oldBusy, oldWaits })
}

var errHeld = errors.New("Access is denied.")

func TestRenameWhenFreeWaitsOutBusyTree(t *testing.T) {
	calls := 0
	stubRuntimeRename(t, func(_, _ string) error {
		calls++
		if calls < 3 {
			return errHeld
		}
		return nil
	}, func(err error) bool { return errors.Is(err, errHeld) })
	if err := renameWhenFree("a", "b"); err != nil {
		t.Fatalf("renameWhenFree = %v, want nil once the tree is free", err)
	}
	if calls != 3 {
		t.Fatalf("rename called %d times, want 3", calls)
	}
}

func TestRenameWhenFreeGivesUpAfterBudget(t *testing.T) {
	calls := 0
	stubRuntimeRename(t, func(_, _ string) error { calls++; return errHeld },
		func(err error) bool { return errors.Is(err, errHeld) })
	if err := renameWhenFree("a", "b"); !errors.Is(err, errHeld) {
		t.Fatalf("renameWhenFree = %v, want the busy error", err)
	}
	if calls != 4 {
		t.Fatalf("rename called %d times, want 1 + 3 retries", calls)
	}
}

func TestRenameWhenFreeReturnsOtherErrorsAtOnce(t *testing.T) {
	calls := 0
	other := errors.New("no such file")
	stubRuntimeRename(t, func(_, _ string) error { calls++; return other },
		func(err error) bool { return errors.Is(err, errHeld) })
	if err := renameWhenFree("a", "b"); !errors.Is(err, other) || calls != 1 {
		t.Fatalf("renameWhenFree = %v after %d calls, want the error after 1", err, calls)
	}
}
