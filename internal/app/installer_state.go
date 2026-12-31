package app

import "sync"

// The first-install window (design: knowledge-base design/qiao-install-chooser
// b.html, variant B1) goes through these phases. The page renders whatever
// installerView it is sent (frontend/install.html).
const (
	installerChoose     = "choose"     // 「安装」 + path + 「更改」
	installerInstalling = "installing" // copying qiao.exe, writing the records
	installerDownload   = "download"   // fetching the runtime
	installerFailed     = "failed"     // a component failed: 「重试」 / 「稍后」
	installerDone       = "done"       // the client is starting; the window goes
)

// installerView is what the page shows.
type installerView struct {
	Phase   string `json:"phase"`
	Dir     string `json:"dir"`
	Version string `json:"version"`
	// Reason is why a picked folder cannot be used (choose) or why a
	// component did not install (failed): the one extra line the window has.
	Reason string `json:"reason,omitempty"`
	// Blocked: Dir is a picked folder that cannot be used; 「安装」 waits for
	// another pick.
	Blocked bool `json:"blocked,omitempty"`
	// Progress is the whole install in permille, one bar that never goes
	// back (installProgressSegments); -1 until the first number is known.
	Progress int `json:"progress"`
	// Default: Dir is the default install folder; the window then shows no
	// path, only 「更改安装位置」 (and no path line while installing).
	Default bool `json:"default,omitempty"`
}

// installerModel is the window's state; every change goes through it.
type installerModel struct {
	mu  sync.Mutex
	v   installerView
	def string // the default install folder
	// component is the installerComponents entry now running.
	component int
}

// newInstallerModel starts on the default install folder.
func newInstallerModel(dir, version string) *installerModel {
	return &installerModel{v: installerView{Phase: installerChoose, Dir: dir, Version: version, Progress: -1}, def: dir}
}

// The one progress bar (permille). qiao.exe and the records take the first
// 2%; each component (installerComponents: the runtime alone) then has a
// download part and an unpack part, weighted roughly by bytes. The runtime's
// unpack ends at 98%; the rest is the startup pack built from its zip, which
// reports nothing, and the bar fills when the client starts (finish).
const installProgressSetup = 20

var installProgressSegments = []struct{ start, unpack, end int }{
	{20, 760, 980}, // runtime: ~280 MB download, ~40k files
}

// segmentProgress places a component's report on the bar.
func segmentProgress(i int, p PrepProgress) (int, bool) {
	if i < 0 || i >= len(installProgressSegments) || p.Total <= 0 {
		return 0, false
	}
	seg := installProgressSegments[i]
	frac := float64(p.Bytes) / float64(p.Total)
	if frac < 0 {
		frac = 0
	} else if frac > 1 {
		frac = 1
	}
	switch p.Stage {
	case "download":
		return seg.start + int(frac*float64(seg.unpack-seg.start)), true
	case "unpack":
		return seg.unpack + int(frac*float64(seg.end-seg.unpack)), true
	}
	return 0, false
}

// advance moves the bar forward only.
func (m *installerModel) advance(permille int) {
	if permille > 1000 {
		permille = 1000
	}
	if permille > m.v.Progress {
		m.v.Progress = permille
	}
}

func (m *installerModel) view() installerView {
	m.mu.Lock()
	defer m.mu.Unlock()
	v := m.v
	v.Default = isDefaultInstallDir(v.Dir, m.def)
	return v
}

// isDefaultInstallDir: picking the default folder again counts as default
// (cleaned; case-insensitive on Windows).
func isDefaultInstallDir(dir, def string) bool {
	return dir != "" && def != "" && sameFilePath(dir, def)
}

// picked records the folder the user picked: the install folder it
// resolved to, or (with a reason) the pick itself, shown with why it cannot
// be used. Only while choosing.
func (m *installerModel) picked(dir, reason string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.v.Phase != installerChoose {
		return false
	}
	m.v.Dir, m.v.Reason, m.v.Blocked = dir, reason, reason != ""
	return true
}

// begin starts the install from the chooser; false when not choosing (a
// double click) — only one install runs.
func (m *installerModel) begin() (string, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.v.Phase != installerChoose || m.v.Blocked {
		return "", false
	}
	m.v.Phase, m.v.Reason = installerInstalling, ""
	return m.v.Dir, true
}

// installRefused goes back to choosing with the reason (the folder failed
// its check, or copying the exe failed).
func (m *installerModel) installRefused(reason string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.v.Phase, m.v.Reason, m.v.Blocked = installerChoose, reason, false
	m.v.Progress = -1
}

// componentsStarted moves to the download phase (after the exe is in
// place, and on 「重试」 from failed).
func (m *installerModel) componentsStarted() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch m.v.Phase {
	case installerInstalling, installerFailed:
		m.v.Phase, m.v.Reason = installerDownload, ""
		m.component = 0
		m.advance(installProgressSetup)
		return true
	}
	return false
}

// componentStep says installerComponents[i] starts: everything before it is
// done (a component already in place passes at once).
func (m *installerModel) componentStep(i int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.v.Phase != installerDownload || i < 0 || i >= len(installProgressSegments) {
		return
	}
	m.component = i
	m.advance(installProgressSegments[i].start)
}

// progress takes the running component's prep report.
func (m *installerModel) progress(p PrepProgress) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.v.Phase != installerDownload {
		return
	}
	if v, ok := segmentProgress(m.component, p); ok {
		m.advance(v)
	}
}

func (m *installerModel) failed(reason string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.v.Phase == installerDownload {
		m.v.Phase, m.v.Reason = installerFailed, reason
	}
}

// finish ends the window: after the components, or 「稍后」 from failed.
func (m *installerModel) finish() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch m.v.Phase {
	case installerDownload, installerFailed:
		m.v.Phase = installerDone
		m.advance(1000)
		return true
	}
	return false
}
