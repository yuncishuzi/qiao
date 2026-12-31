package app

import "sync"

const (
	// The start stage shows the bar alone; the logo above already names
	// the app.
	prepStartMsg = ""
)

// PrepOfferItem is one pending update or recoverable plugin on the prep page.
type PrepOfferItem struct {
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Version  string `json:"version"`
	Selected bool   `json:"selected,omitempty"`
	// From is the version in use, for 「v0.1.83 → v0.1.84」 on the offer.
	From string `json:"from,omitempty"`
}

// PrepProgress is emitted to the shell prep page while dsh is being located,
// downloaded, started, or offered an update.
type PrepProgress struct {
	Stage   string          `json:"stage"`
	Message string          `json:"message"`
	Action  string          `json:"action,omitempty"`
	Version string          `json:"version,omitempty"`
	Detail  string          `json:"detail,omitempty"`
	Items   []PrepOfferItem `json:"items,omitempty"`
	Bytes   int64           `json:"bytes"`
	Total   int64           `json:"total"`
	// Notes are the release notes of the offered client update ("offer" stage
	// only), JSON "notes": [{"type":"新增","items":["…"]}, …], groups in the
	// order 新增, 优化, 修复. Absent when none could be fetched. See notes.go.
	Notes []NoteGroup `json:"notes,omitempty"`
}

const (
	prepOfferStage   = "offer"
	prepRecoverStage = "recover"
	// prepReadyStage: dsh came up. The welcome page drops any error it still
	// holds and starts its 「复制诊断信息」 clock afresh: the window is hidden
	// and reused, and without this the next
	// "start" there continued the previous one, minutes old, and showed the
	// stuck-start diagnostics link at once.
	prepReadyStage = "ready"

	prepEvent      = "qiao:prep"
	prepRetryEvent = "qiao:prep-retry"
	prepReadyEvent = "qiao:prep-ready"
	prepApplyEvent = "qiao:prep-apply"
	prepLaterEvent = "qiao:prep-later"
	// copyDiagnosticsEvent: the prep page's 「复制诊断信息」; the shell copies
	// currentDiagnostics to the clipboard.
	copyDiagnosticsEvent = "qiao:copy-diagnostics"
)

type PrepReporter func(PrepProgress)

func reportPrep(fn PrepReporter, p PrepProgress) {
	if fn != nil {
		fn(p)
	}
}

func prepReadyProgress() PrepProgress {
	return PrepProgress{Stage: prepReadyStage}
}

func prepStartProgress() PrepProgress {
	return PrepProgress{Stage: "start", Message: prepStartMsg}
}

type prepState struct {
	mu sync.Mutex
	p  PrepProgress
	ok bool
}

// store is where every prep-page update passes (emitPrep and dsh's OnPrep),
// so it is also where an error shown there is logged.
func (s *prepState) store(p PrepProgress) {
	logPrepError(p)
	s.mu.Lock()
	s.p = p
	s.ok = true
	s.mu.Unlock()
}

func (s *prepState) last() (PrepProgress, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.p, s.ok
}
