package app

import (
	"path/filepath"
	"testing"
)

func TestInstallerModelFlow(t *testing.T) {
	m := newInstallerModel(`C:\Users\a\AppData\Local\Programs\Qiao`, "0.1.83")
	if v := m.view(); v.Phase != installerChoose || v.Version != "0.1.83" {
		t.Fatalf("start %+v", v)
	}
	// A refused pick shows the pick and why; 「安装」 waits for another.
	m.picked(`D:\`, "不能用")
	if v := m.view(); v.Dir != `D:\` || v.Reason != "不能用" || !v.Blocked {
		t.Fatalf("refused %+v", v)
	}
	if _, ok := m.begin(); ok {
		t.Fatal("began on a refused folder")
	}
	m.picked(`D:\测试 目录\Qiao`, "")
	if v := m.view(); v.Reason != "" || v.Blocked {
		t.Fatalf("picked %+v", v)
	}
	dir, ok := m.begin()
	if !ok || dir != `D:\测试 目录\Qiao` || m.view().Phase != installerInstalling {
		t.Fatalf("begin %q %v %+v", dir, ok, m.view())
	}
	if _, ok := m.begin(); ok {
		t.Fatal("second click began twice")
	}
	if m.picked(`E:\x`, "") {
		t.Fatal("picked while installing")
	}
	// Copy failed: back to choosing, 「安装」 usable again.
	m.installRefused("没有装上")
	if v := m.view(); v.Phase != installerChoose || v.Reason != "没有装上" || v.Blocked {
		t.Fatalf("refused install %+v", v)
	}
	if _, ok := m.begin(); !ok {
		t.Fatal("retry after a failed copy")
	}
	if !m.componentsStarted() || m.view().Phase != installerDownload {
		t.Fatalf("components %+v", m.view())
	}
	m.componentStep(0)
	m.progress(PrepProgress{Stage: "download", Bytes: 139 << 20, Total: 278 << 20})
	if v := m.view(); v.Progress != 390 {
		t.Fatalf("progress %+v", v)
	}
	m.progress(PrepProgress{Stage: "error", Message: "x"})
	if m.view().Progress != 390 {
		t.Fatal("non-progress stage taken")
	}
	m.failed("连不上")
	if v := m.view(); v.Phase != installerFailed || v.Reason != "连不上" {
		t.Fatalf("failed %+v", v)
	}
	// 重试 → download again, cleared.
	if !m.componentsStarted() {
		t.Fatal("retry")
	}
	if v := m.view(); v.Reason != "" || v.Progress != 390 {
		t.Fatalf("retry state %+v (the bar must not go back)", v)
	}
	m.failed("again")
	// 稍后 → done once.
	if !m.finish() || m.view().Phase != installerDone || m.finish() {
		t.Fatalf("finish %+v", m.view())
	}
	if m.componentsStarted() {
		t.Fatal("components after done")
	}
}

func TestInstallerModelNoFinishWhileChoosing(t *testing.T) {
	m := newInstallerModel("C:\\x\\Qiao", "1")
	if m.finish() || m.componentsStarted() {
		t.Fatal("finished or downloading before installing")
	}
	m.progress(PrepProgress{Stage: "download", Bytes: 1, Total: 2})
	if m.view().Progress != -1 {
		t.Fatal("progress taken while choosing")
	}
}

func TestInstallerModelDefault(t *testing.T) {
	def := filepath.Join(t.TempDir(), "Programs", "Qiao")
	m := newInstallerModel(def, "1")
	if !m.view().Default {
		t.Fatal("start is the default folder")
	}
	m.picked(filepath.Join(t.TempDir(), "D", "Qiao"), "")
	if m.view().Default {
		t.Fatal("picked folder taken for the default")
	}
	// Picking the default folder again (written differently) is the default.
	m.picked(def+string(filepath.Separator), "")
	if !m.view().Default {
		t.Fatal("default picked again")
	}
	// A refused pick shows its path and reason, not the default look.
	m.picked(string(filepath.Separator), "不能用")
	if m.view().Default {
		t.Fatal("refused pick shown as default")
	}
}

// One bar for the whole install: it only moves forward, across the copy and
// the runtime's download and unpack, the startup pack built after it (the
// last 2%), and is full when the client starts (Office and bsk are the
// client's, in the background).
func TestInstallerProgressOneBar(t *testing.T) {
	if len(installProgressSegments) != len(installerComponents) {
		t.Fatalf("%d segments for %d components", len(installProgressSegments), len(installerComponents))
	}
	prev := installProgressSetup
	for i, seg := range installProgressSegments {
		if seg.start != prev || seg.unpack < seg.start || seg.end < seg.unpack {
			t.Fatalf("segment %d %+v after %d", i, seg, prev)
		}
		prev = seg.end
	}
	if prev != 980 {
		t.Fatalf("segments end at %d", prev)
	}
	m := newInstallerModel("C:\\x\\Qiao", "1")
	if m.view().Progress != -1 {
		t.Fatal("a number before anything is known")
	}
	m.begin()
	if m.view().Progress != -1 {
		t.Fatal("copying the exe has no number yet")
	}
	m.componentsStarted()
	last := m.view().Progress
	if last != installProgressSetup {
		t.Fatalf("after the copy %d", last)
	}
	check := func(what string) {
		t.Helper()
		got := m.view().Progress
		if got < last {
			t.Fatalf("%s: went back %d → %d", what, last, got)
		}
		last = got
	}
	m.componentStep(0)
	check("runtime start")
	m.progress(PrepProgress{Stage: "download", Total: 0}) // size not known yet
	check("unknown size")
	for b := int64(0); b <= 100; b += 25 {
		m.progress(PrepProgress{Stage: "download", Bytes: b, Total: 100})
		check("runtime download")
	}
	if last != 760 {
		t.Fatalf("runtime downloaded at %d", last)
	}
	m.progress(PrepProgress{Stage: "download", Bytes: 0, Total: 100}) // a retried source restarts
	check("restarted download")
	m.progress(PrepProgress{Stage: "unpack", Bytes: 40000, Total: 40000})
	check("runtime unpack")
	if last != 980 {
		t.Fatalf("runtime in at %d; the pack build has the rest", last)
	}
	if !m.finish() || m.view().Progress != 1000 {
		t.Fatalf("done at %d", m.view().Progress)
	}
}
