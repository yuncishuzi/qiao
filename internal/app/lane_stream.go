package app

// Streams over the lane: the page's long-lived feeds (the Bot feed, another
// computer's feed, device events) go through the shell instead of the
// WebView's HTTP stack, the way lane.go carries the page's calls.
//
// Why: the WebView opens at most 6 HTTP/1.1 connections to dsh, and each feed
// holds one for good. With another computer open, the feeds alone took most of
// them and everything else the page asked over HTTP (Settings' account, the
// knowledge base) queued inside the WebView, sometimes for half a minute,
// though dsh answered in milliseconds (2026-12-07, Windows).
//
// The page posts "qiao:lane-stream:" + {id, path}; the shell GETs the path from
// dsh with its own cookie and hands the answer back as
// window.__qiaoLaneHead(id, status), then __qiaoLaneChunk(id, text) for the
// body, whole lines at a time and at most every laneStreamFlush, then
// __qiaoLaneEnd(id, code, text). "qiao:lane-cancel:" + id stops it. Streams
// left behind by a reloaded page stop when the new page opens its first one
// (ids carry a per-page prefix), when dsh changes (setURL), or when a chunk
// reaches a page that no longer knows the id.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	laneStreamPrefix = "qiao:lane-stream:"

	// laneStreamSlots bounds the streams open at once; past it the page is
	// told unavailable and opens the stream over HTTP as before.
	laneStreamSlots = 24
	// laneStreamFlush is how long body bytes may wait before they go to the
	// page: one script call per stream per tick, not one per line.
	laneStreamFlush = 40 * time.Millisecond
	// laneStreamMaxChunk is the most handed over in one call; a longer run
	// without a newline goes as it is (cut on a UTF-8 boundary).
	laneStreamMaxChunk = 1 << 20
	// laneStreamSlotWait is how long a stream waits for a slot before the page
	// is told to go over HTTP.
	laneStreamSlotWait = 2 * time.Second
)

// laneStreamPaths are the streams the lane carries, relative to dsh's page.
var laneStreamPaths = map[string]bool{
	"api/bot/feed":      true,
	"api/remote/feed":   true,
	"api/remote/events": true,
	// The workbench's pushes (background pages to open, own workbenches changed);
	// replaced two polls every 1.5 s / 2 s (2026-12-15).
	"qiao-workbench/v1/events": true,
}

// laneStreamPath splits a page path into the stream route and its query, or
// reports that the lane does not carry it.
func laneStreamPath(raw string) (string, string, bool) {
	path, query, _ := strings.Cut(raw, "?")
	if !laneStreamPaths[path] {
		return "", "", false
	}
	if _, err := url.ParseQuery(query); err != nil {
		return "", "", false
	}
	return path, query, true
}

// handleStream takes a "qiao:lane-stream:" message (handle has already checked
// the prefix and the sender).
func (l *localLane) handleStream(win application.Window, raw string) {
	var req struct {
		ID   string `json:"id"`
		Path string `json:"path"`
	}
	if err := json.Unmarshal([]byte(raw), &req); err != nil || !validLaneID(req.ID) {
		log.Printf("lane: ignored a malformed stream request")
		return
	}
	path, query, ok := laneStreamPath(req.Path)
	if !ok {
		l.streamEnd(win, req.ID, laneUnavailable, "not a lane stream")
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	call := &laneCall{cancel: cancel}
	pageID, _, _ := strings.Cut(req.ID, "-")
	l.mu.Lock()
	if old := l.cancels[req.ID]; old != nil {
		old.cancel()
	}
	if pageID != l.streamPage {
		for id, other := range l.streams {
			other.cancel()
			delete(l.streams, id)
		}
		l.streamPage = pageID
	}
	l.cancels[req.ID] = call
	l.streams[req.ID] = call
	l.mu.Unlock()
	go func() {
		forget := func() {
			l.mu.Lock()
			if l.cancels[req.ID] == call {
				delete(l.cancels, req.ID)
			}
			if l.streams[req.ID] == call {
				delete(l.streams, req.ID)
			}
			l.mu.Unlock()
			cancel()
		}
		// Waits a moment: an old page's streams cancelled just above give
		// their slots back on their own goroutines.
		select {
		case l.streamSlots <- struct{}{}:
		case <-ctx.Done():
			forget()
			return
		case <-time.After(laneStreamSlotWait):
			forget()
			l.streamEnd(win, req.ID, laneUnavailable, "lane busy")
			return
		}
		defer func() {
			forget()
			<-l.streamSlots
		}()
		code, text := l.stream(ctx, win, req.ID, path, query)
		if ctx.Err() == context.Canceled {
			return // the page stopped it
		}
		l.streamEnd(win, req.ID, code, text)
	}()
}

// stream GETs path from dsh and hands the body to the page until it ends. It
// returns the end's code ("" when dsh closed the stream) and text.
func (l *localLane) stream(ctx context.Context, win application.Window, id, path, query string) (string, string) {
	l.mu.Lock()
	page, client := l.page, l.client
	l.mu.Unlock()
	if page == nil || client == nil {
		return laneUnavailable, "dsh is not running"
	}
	target := page.ResolveReference(&url.URL{Path: path, RawQuery: query})
	var resp *http.Response
	for attempt := 0; ; attempt++ {
		if err := l.ensureSignedIn(ctx, client); err != nil {
			return laneUnavailable, err.Error()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
		if err != nil {
			return laneUnavailable, err.Error()
		}
		req.Header.Set("accept", "text/event-stream")
		req.Header.Set("cache-control", "no-store")
		// Never compressed: a gzip reader would hold events back in its buffer.
		req.Header.Set("accept-encoding", "identity")
		resp, err = client.Do(req)
		if err != nil {
			// A GET opened again is harmless: the page may go over HTTP.
			return laneUnavailable, err.Error()
		}
		if resp.StatusCode == http.StatusUnauthorized && attempt == 0 {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
			resp.Body.Close()
			l.mu.Lock()
			if l.client == client {
				l.signed = false
			}
			l.mu.Unlock()
			continue
		}
		break
	}
	defer resp.Body.Close()
	l.eval(win, fmt.Sprintf("window.__qiaoLaneHead&&window.__qiaoLaneHead(%s,%d)", jsString(id), resp.StatusCode))

	reads := make(chan []byte, 16)
	failed := make(chan error, 1)
	go func() {
		buf := make([]byte, 32<<10)
		for {
			n, err := resp.Body.Read(buf)
			if n > 0 {
				piece := make([]byte, n)
				copy(piece, buf[:n])
				select {
				case reads <- piece:
				case <-ctx.Done():
					return
				}
			}
			if err != nil {
				if err != io.EOF {
					failed <- err
				}
				close(reads)
				return
			}
		}
	}()
	tick := time.NewTicker(laneStreamFlush)
	defer tick.Stop()
	var pending []byte
	flush := func(all bool) {
		for len(pending) > 0 {
			cut := streamCut(pending, all)
			if cut == 0 {
				return
			}
			l.eval(win, fmt.Sprintf("window.__qiaoLaneChunk&&window.__qiaoLaneChunk(%s,%s)", jsString(id), jsString(string(pending[:cut]))))
			pending = pending[cut:]
		}
	}
	for {
		select {
		case <-ctx.Done():
			return "", ""
		case piece, open := <-reads:
			if !open {
				flush(true)
				select {
				case err := <-failed:
					return laneFailed, err.Error()
				default:
					return "", ""
				}
			}
			pending = append(pending, piece...)
			if len(pending) >= laneStreamMaxChunk {
				flush(false)
			}
		case <-tick.C:
			flush(false)
		}
	}
}

// streamCut says how much of pending to hand over now: up to its last newline,
// all of it at the end, or (a long run without one) a laneStreamMaxChunk piece
// cut on a UTF-8 boundary. 0 means wait for more.
func streamCut(pending []byte, all bool) int {
	if all && len(pending) <= laneStreamMaxChunk {
		return len(pending)
	}
	if i := bytes.LastIndexByte(pending[:min(len(pending), laneStreamMaxChunk)], '\n'); i >= 0 {
		return i + 1
	}
	if len(pending) < laneStreamMaxChunk {
		return 0
	}
	cut := laneStreamMaxChunk
	for cut > 0 && !utf8.RuneStart(pending[cut]) {
		cut--
	}
	return cut
}

func (l *localLane) streamEnd(win application.Window, id, code, text string) {
	l.eval(win, fmt.Sprintf("window.__qiaoLaneEnd&&window.__qiaoLaneEnd(%s,%s,%s)", jsString(id), jsString(code), jsString(text)))
}

func jsString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
