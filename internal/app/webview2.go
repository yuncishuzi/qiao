package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

// Every Qiao window on Windows is a WebView2 one. A computer without the
// WebView2 Runtime (older Windows 10 that never got it through Windows
// Update, images with it removed) made Wails exit at the first window
// without a word: the installer, or Qiao after install, just did not open.
// webview2_windows.go checks before any window and offers to install it.

// webView2SetupURL is Microsoft's Evergreen Bootstrapper (about 2 MB): it
// fetches and installs the Runtime for the computer's architecture.
const webView2SetupURL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"

const (
	webView2SetupName        = "MicrosoftEdgeWebview2Setup.exe"
	webView2DownloadTimeout  = 3 * time.Minute
	webView2SetupMinSize     = 256 << 10
	webView2SetupMaxSize     = 64 << 20
	webView2AppearWait       = 15 * time.Second
	webView2PollInterval     = 500 * time.Millisecond
	webView2ManualPollPeriod = 2 * time.Second
	// Only when no progress box could be shown (so no 取消 either).
	webView2SilentInstallLimit = 15 * time.Minute
)

// downloadWebView2Setup saves the bootstrapper to dest. HTTPS only, redirects
// included: it is run right after.
func downloadWebView2Setup(ctx context.Context, client *http.Client, url, dest string) error {
	ctx, cancel := context.WithTimeout(ctx, webView2DownloadTimeout)
	defer cancel()
	c := *client
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" {
			return fmt.Errorf("redirect to %s", req.URL.Scheme)
		}
		if len(via) >= 10 {
			return errors.New("too many redirects")
		}
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	if req.URL.Scheme != "https" {
		return fmt.Errorf("not https: %s", url)
	}
	resp, err := c.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, webView2SetupMaxSize+1))
	if err != nil {
		return err
	}
	if err := checkWebView2Setup(body); err != nil {
		return err
	}
	return os.WriteFile(dest, body, 0o755)
}

// checkWebView2Setup: what came back is an exe of a plausible size, not an
// error page or a captive portal.
func checkWebView2Setup(b []byte) error {
	switch {
	case len(b) > webView2SetupMaxSize:
		return fmt.Errorf("setup too large (over %d bytes)", webView2SetupMaxSize)
	case len(b) < webView2SetupMinSize:
		return fmt.Errorf("setup too small (%d bytes)", len(b))
	case !bytes.HasPrefix(b, []byte("MZ")):
		return errors.New("setup is not an exe")
	}
	return nil
}

// The TASKDIALOGCONFIG of commctrl.h, which is 1-byte packed: laid out by
// hand, Go structs cannot express it.
type taskDialogLayout struct {
	instance        uint64
	flags           uint32
	title           uint64 // PCWSTR
	mainIcon        uint64 // resource ID or TD_*_ICON
	mainInstruction uint64 // PCWSTR
	content         uint64 // PCWSTR
	buttonCount     uint32
	buttons         uint64 // TASKDIALOG_BUTTON array
	defaultButton   int32
	callback        uint64
}

func encodeTaskDialogLayout(ptrSize int, c taskDialogLayout) []byte {
	var buf []byte
	u32 := func(v uint32) { buf = binary.LittleEndian.AppendUint32(buf, v) }
	ptr := func(v uint64) {
		if ptrSize == 8 {
			buf = binary.LittleEndian.AppendUint64(buf, v)
		} else {
			buf = binary.LittleEndian.AppendUint32(buf, uint32(v))
		}
	}
	u32(0) // cbSize, set below
	ptr(0) // hwndParent
	ptr(c.instance)
	u32(c.flags)
	u32(0) // dwCommonButtons
	ptr(c.title)
	ptr(c.mainIcon)
	ptr(c.mainInstruction)
	ptr(c.content)
	u32(c.buttonCount)
	ptr(c.buttons)
	u32(uint32(c.defaultButton))
	u32(0) // cRadioButtons
	ptr(0) // pRadioButtons
	u32(0) // nDefaultRadioButton
	ptr(0) // pszVerificationText
	ptr(0) // pszExpandedInformation
	ptr(0) // pszExpandedControlText
	ptr(0) // pszCollapsedControlText
	ptr(0) // pszFooterIcon
	ptr(0) // pszFooter
	ptr(c.callback)
	ptr(0) // lpCallbackData
	u32(0) // cxWidth: the system's
	binary.LittleEndian.PutUint32(buf, uint32(len(buf)))
	return buf
}

// encodeTaskDialogButtons lays out TASKDIALOG_BUTTON {int nButtonID; PCWSTR
// pszButtonText}, also 1-byte packed.
func encodeTaskDialogButtons(ptrSize int, ids []int32, labels []uint64) []byte {
	var buf []byte
	for i, id := range ids {
		buf = binary.LittleEndian.AppendUint32(buf, uint32(id))
		if ptrSize == 8 {
			buf = binary.LittleEndian.AppendUint64(buf, labels[i])
		} else {
			buf = binary.LittleEndian.AppendUint32(buf, uint32(labels[i]))
		}
	}
	return buf
}
