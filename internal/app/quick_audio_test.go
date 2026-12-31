package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func pcmPost(t *testing.T, url string, body []byte) int {
	t.Helper()
	res, err := http.Post(url, "application/octet-stream", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}

// audioReader opens the plugin's stream and hands its frames over a channel.
func audioReader(t *testing.T, url string) (chan quickAudioFrame, func()) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, url+"/quick/agent/audio", nil)
	req.Header.Set("Authorization", "Bearer agent")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK {
		t.Fatalf("audio stream: %d", res.StatusCode)
	}
	frames := make(chan quickAudioFrame, 64)
	go func() {
		defer close(frames)
		lines := bufio.NewScanner(res.Body)
		lines.Buffer(make([]byte, 256<<10), 256<<10)
		for lines.Scan() {
			if strings.TrimSpace(lines.Text()) == "" {
				continue
			}
			var f quickAudioFrame
			if json.Unmarshal(lines.Bytes(), &f) == nil {
				frames <- f
			}
		}
	}()
	return frames, func() { res.Body.Close() }
}

func nextFrame(t *testing.T, frames chan quickAudioFrame) quickAudioFrame {
	t.Helper()
	select {
	case f, ok := <-frames:
		if !ok {
			t.Fatal("stream ended")
		}
		return f
	case <-time.After(2 * time.Second):
		t.Fatal("no frame")
	}
	return quickAudioFrame{}
}

func TestQuickAudioOnByDefault(t *testing.T) {
	// On with nothing set, in a release build too, and the plugin (lib/realtime.js) says the same.
	if !quickRealtimeDefault || !quickRealtimeSwitch("", false, quickRealtimeDefault) || quickRealtimeSwitch("0", false, quickRealtimeDefault) {
		t.Fatal("on by default, 0 turns it off")
	}
	src, err := os.ReadFile(filepath.Join("plugins", "dsh-qiao-desktop", "lib", "realtime.js"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "export const REALTIME_DEFAULT = true;") {
		t.Fatal("the plugin's default is not on")
	}
	if _, set := os.LookupEnv("QIAO_QUICK_REALTIME"); !set && !quickRealtimeOn() {
		t.Fatal("off with QIAO_QUICK_REALTIME unset")
	}
	// A hub without the line (the switch off): the page's posts and the plugin's stream are not there.
	_, _, srv := newQuickTest(t)
	if code := pcmPost(t, srv.URL+"/quick/pcm?t=page&id=a&op=start", nil); code != http.StatusNotFound {
		t.Fatalf("pcm with the switch off: %d", code)
	}
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/quick/agent/audio", nil)
	req.Header.Set("Authorization", "Bearer agent")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("audio stream with the switch off: %d", res.StatusCode)
	}
	if !strings.Contains(quickPageHTML, quickRealtimeMark+"false") || strings.Contains(quickPage(), quickRealtimeMark+"true") != quickRealtimeOn() {
		t.Fatal("the page's switch follows QIAO_QUICK_REALTIME")
	}
}

func TestQuickRealtimeSwitch(t *testing.T) {
	type c struct {
		v        string
		dev, def bool
		on       bool
	}
	for _, x := range []c{
		{"", false, false, false}, {"1", false, false, false}, {"1", true, false, true}, {"0", true, false, false},
		{"", false, true, true}, {"1", false, true, true}, {" 0 ", true, true, false},
	} {
		if quickRealtimeSwitch(x.v, x.dev, x.def) != x.on {
			t.Fatalf("%+v", x)
		}
	}
}

func TestQuickAudioPassesTheSoundOn(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	hub.audio = newQuickAudio()
	hub.audio.others.probe = func() bool { return false }
	base := srv.URL + "/quick/pcm?t=page&id=q1"
	if code := pcmPost(t, base+"&op=start", nil); code != http.StatusServiceUnavailable {
		t.Fatalf("no reader: %d", code)
	}
	frames, stop := audioReader(t, srv.URL)
	defer stop()
	waitFor(t, func() bool { hub.audio.mu.Lock(); defer hub.audio.mu.Unlock(); return hub.audio.reading })
	if code := pcmPost(t, base+"&op=start", nil); code != http.StatusNoContent {
		t.Fatalf("start: %d", code)
	}
	pcm := []byte{1, 0, 2, 0, 3, 0}
	if code := pcmPost(t, base+"&op=audio&v=85", pcm); code != http.StatusNoContent {
		t.Fatalf("audio: %d", code)
	}
	if code := pcmPost(t, base+"&op=end&flush=1", nil); code != http.StatusNoContent {
		t.Fatalf("end: %d", code)
	}
	if f := nextFrame(t, frames); f.ID != "q1" || f.Op != "start" {
		t.Fatalf("first frame %+v", f)
	}
	if f := nextFrame(t, frames); f.Op != "audio" || !bytes.Equal(f.PCM, pcm) || f.V != 85 {
		t.Fatalf("audio frame %+v", f)
	}
	if f := nextFrame(t, frames); f.Op != "end" || !f.Flush {
		t.Fatalf("end frame %+v", f)
	}
	// A recording held down says so at its start (only there).
	if code := pcmPost(t, srv.URL+"/quick/pcm?t=page&id=h1&op=start&hold=1", nil); code != http.StatusNoContent {
		t.Fatalf("hold start: %d", code)
	}
	if f := nextFrame(t, frames); f.ID != "h1" || f.Op != "start" || !f.Hold {
		t.Fatalf("hold start frame %+v", f)
	}
	for _, bad := range []struct {
		url  string
		body []byte
	}{
		{base + "&op=audio", []byte{1, 0, 2}},                  // half a sample
		{base + "&op=audio", nil},                              // nothing
		{base + "&op=jump", nil},                               // no such op
		{srv.URL + "/quick/pcm?t=page&id=a%20b&op=start", nil}, // a bad id
	} {
		if code := pcmPost(t, bad.url, bad.body); code != http.StatusBadRequest {
			t.Fatalf("%s: %d", bad.url, code)
		}
	}
	if code := pcmPost(t, base+"&op=audio", make([]byte, quickAudioMaxBody+2)); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("too large: %d", code)
	}
	if code := pcmPost(t, srv.URL+"/quick/pcm?t=nope&id=q1&op=start", nil); code != http.StatusForbidden {
		t.Fatalf("the page's token: %d", code)
	}
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/quick/agent/audio", nil)
	req.Header.Set("Authorization", "Bearer page")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("the plugin's token: %d", res.StatusCode)
	}
}

func TestQuickAudioANewReaderTakesOver(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	hub.audio = newQuickAudio()
	old, stopOld := audioReader(t, srv.URL)
	defer stopOld()
	waitFor(t, func() bool { hub.audio.mu.Lock(); defer hub.audio.mu.Unlock(); return hub.audio.reading })
	fresh, stopFresh := audioReader(t, srv.URL)
	defer stopFresh()
	waitFor(t, func() bool { hub.audio.mu.Lock(); defer hub.audio.mu.Unlock(); return hub.audio.gen == 2 })
	select {
	case _, ok := <-old:
		if ok {
			t.Fatal("the old reader got a frame")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the old reader's stream did not end")
	}
	if code := pcmPost(t, srv.URL+"/quick/pcm?t=page&id=q2&op=start", nil); code != http.StatusNoContent {
		t.Fatalf("start: %d", code)
	}
	if f := nextFrame(t, fresh); f.ID != "q2" {
		t.Fatalf("frame %+v", f)
	}
	stopFresh()
	waitFor(t, func() bool { hub.audio.mu.Lock(); defer hub.audio.mu.Unlock(); return !hub.audio.reading })
	if code := pcmPost(t, srv.URL+"/quick/pcm?t=page&id=q2&op=end", nil); code != http.StatusServiceUnavailable {
		t.Fatalf("reader gone: %d", code)
	}
}

func TestQuickAudioQueueKeepsStartsAndEnds(t *testing.T) {
	a := newQuickAudio()
	gen := a.attach()
	a.push(quickAudioFrame{ID: "x", Op: "start"})
	for i := 0; i < quickAudioMaxQueue+10; i++ {
		a.push(quickAudioFrame{ID: "x", Op: "audio", PCM: []byte{0, 0}})
	}
	a.push(quickAudioFrame{ID: "x", Op: "end"})
	frames, ok := a.take(t.Context(), gen, time.Second)
	if !ok || len(frames) != quickAudioMaxQueue || frames[0].Op != "start" || frames[len(frames)-1].Op != "end" {
		t.Fatalf("got %d frames, first %q last %q", len(frames), frames[0].Op, frames[len(frames)-1].Op)
	}
	a.detach(gen)
	if a.push(quickAudioFrame{ID: "x", Op: "start"}) {
		t.Fatal("pushed with no reader")
	}
}

// talk-local tells the page how much of the end nobody took up: the status
// keeps it on its way to the page.
func TestQuickAudioStatusKeepsMs(t *testing.T) {
	var e quickEvent
	if err := json.Unmarshal([]byte(`{"id":"q1","phase":"talk-local","ms":640}`), &e); err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(e)
	if !strings.Contains(string(out), `"ms":640`) {
		t.Fatalf("ms lost: %s", out)
	}
}

// held (a recording held down, heard as it was said too) reaches the plugin with the request.
func TestQuickSubmitPassesHeldOn(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second) // the plugin has polled: submits are taken
	take := func() map[string]any {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/quick/agent/next", nil)
		req.Header.Set("Authorization", "Bearer agent")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var raw map[string]any
		if err := json.NewDecoder(res.Body).Decode(&raw); err != nil {
			t.Fatal(err)
		}
		return raw
	}
	if code := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"h1","audio":"UklGRg==","held":true}`); code != http.StatusNoContent {
		t.Fatalf("submit: %d", code)
	}
	if got := take(); got["id"] != "h1" || got["held"] != true {
		t.Fatalf("held lost on the way to the plugin: %v", got)
	}
	if code := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"h2","text":"打开微信","held":true}`); code != http.StatusNoContent {
		t.Fatalf("submit: %d", code)
	}
	if got := take(); got["id"] != "h2" || got["held"] != nil {
		t.Fatalf("held only goes with a recording: %v", got)
	}
}

// Speech heard while another app's sound comes out of the speakers goes to
// the plugin marked (others); the quiet around speech is not asked about.
func TestQuickAudioMarksOthersPlaying(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	hub.audio = newQuickAudio()
	var mu sync.Mutex
	playing, asked := true, 0
	hub.audio.others.probe = func() bool { mu.Lock(); defer mu.Unlock(); asked++; return playing }
	frames, stop := audioReader(t, srv.URL)
	defer stop()
	waitFor(t, func() bool { hub.audio.mu.Lock(); defer hub.audio.mu.Unlock(); return hub.audio.reading })
	base := srv.URL + "/quick/pcm?t=page&id=q1"
	pcm := []byte{1, 0, 2, 0}
	for _, post := range []string{"&op=start", "&op=audio", "&op=audio&v=85", "&op=audio&v=40"} {
		body := []byte(nil)
		if strings.Contains(post, "audio") {
			body = pcm
		}
		if code := pcmPost(t, base+post, body); code != http.StatusNoContent {
			t.Fatalf("%s: %d", post, code)
		}
	}
	if f := nextFrame(t, frames); f.Op != "start" || f.Others {
		t.Fatalf("start %+v", f)
	}
	if f := nextFrame(t, frames); f.Others {
		t.Fatalf("quiet marked: %+v", f)
	}
	if f := nextFrame(t, frames); !f.Others || f.V != 85 {
		t.Fatalf("speech over others' sound not marked: %+v", f)
	}
	if f := nextFrame(t, frames); !f.Others {
		t.Fatalf("second post: %+v", f)
	}
	mu.Lock()
	if asked != 1 {
		t.Fatalf("asked %d times within %v", asked, quickOthersTTL)
	}
	playing = false
	mu.Unlock()
	hub.audio.others.mu.Lock()
	hub.audio.others.at = time.Now().Add(-quickOthersTTL)
	hub.audio.others.mu.Unlock()
	if code := pcmPost(t, base+"&op=audio&v=85", pcm); code != http.StatusNoContent {
		t.Fatalf("audio: %d", code)
	}
	if f := nextFrame(t, frames); f.Others {
		t.Fatalf("nothing playing any more, still marked: %+v", f)
	}
	raw, _ := json.Marshal(quickAudioFrame{ID: "q1", Op: "audio", V: 10})
	if strings.Contains(string(raw), "others") {
		t.Fatalf("others written when false: %s", raw)
	}
}

func TestQuickOthersCache(t *testing.T) {
	n := 0
	o := quickOthers{probe: func() bool { n++; return n%2 == 1 }}
	t0 := time.Now()
	if !o.playing(t0) || !o.playing(t0.Add(quickOthersTTL-time.Millisecond)) || n != 1 {
		t.Fatalf("cached answer: n=%d", n)
	}
	if o.playing(t0.Add(quickOthersTTL)) || n != 2 {
		t.Fatalf("asked again after the TTL: n=%d", n)
	}
	if !o.playing(t0.Add(-time.Second)) || n != 3 {
		t.Fatalf("a clock set back asks again: n=%d", n)
	}
	var none quickOthers
	if none.playing(t0) {
		t.Fatal("no probe: not playing")
	}
}

// Hands-free begins: the process list is asked once at once (before anyone
// speaks); a recording held down never has it asked, start to end.
func TestQuickAudioOthersWarmAndNotForHolds(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	hub.audio = newQuickAudio()
	var mu sync.Mutex
	asked := 0
	hub.audio.others.probe = func() bool { mu.Lock(); defer mu.Unlock(); asked++; return true }
	count := func() int { mu.Lock(); defer mu.Unlock(); return asked }
	frames, stop := audioReader(t, srv.URL)
	defer stop()
	waitFor(t, func() bool { hub.audio.mu.Lock(); defer hub.audio.mu.Unlock(); return hub.audio.reading })
	pcm := []byte{1, 0, 2, 0}
	hold := srv.URL + "/quick/pcm?t=page&id=h1"
	if code := pcmPost(t, hold+"&op=start&hold=1", nil); code != http.StatusNoContent {
		t.Fatalf("hold start: %d", code)
	}
	if code := pcmPost(t, hold+"&op=audio&v=85", pcm); code != http.StatusNoContent {
		t.Fatalf("hold audio: %d", code)
	}
	nextFrame(t, frames)
	if f := nextFrame(t, frames); f.Others {
		t.Fatalf("held down marked: %+v", f)
	}
	if code := pcmPost(t, hold+"&op=end&flush=1", nil); code != http.StatusNoContent {
		t.Fatalf("hold end: %d", code)
	}
	nextFrame(t, frames)
	time.Sleep(20 * time.Millisecond)
	if n := count(); n != 0 {
		t.Fatalf("asked %d times for a recording held down", n)
	}
	free := srv.URL + "/quick/pcm?t=page&id=f1"
	if code := pcmPost(t, free+"&op=start", nil); code != http.StatusNoContent {
		t.Fatalf("start: %d", code)
	}
	nextFrame(t, frames)
	waitFor(t, func() bool { return count() == 1 })
	if code := pcmPost(t, free+"&op=audio&v=85", pcm); code != http.StatusNoContent {
		t.Fatalf("audio: %d", code)
	}
	if f := nextFrame(t, frames); !f.Others {
		t.Fatalf("hands-free speech not marked: %+v", f)
	}
	if n := count(); n != 1 {
		t.Fatalf("the warm answer not used: asked %d times", n)
	}
	// The same id held down after (the end lost): its sound is not asked about.
	if code := pcmPost(t, free+"&op=start&hold=1", nil); code != http.StatusNoContent {
		t.Fatalf("start: %d", code)
	}
	nextFrame(t, frames)
	if code := pcmPost(t, free+"&op=audio&v=85", pcm); code != http.StatusNoContent {
		t.Fatalf("audio: %d", code)
	}
	if f := nextFrame(t, frames); f.Others {
		t.Fatalf("held down marked: %+v", f)
	}
}

func TestQuickMicNote(t *testing.T) {
	for _, c := range []struct {
		what, why string
		ms, zeros int
		want      string
	}{
		{"free", "", 512, 6, "512 ms from asking to its first sound; 6 silent buffers as it is meanwhile"},
		{"free-failed", "NotReadableError", 30, 0, "(NotReadableError) after 30 ms"},
		{"free-failed", "<b>x y</b>", -5, -2, "(bxyb) after 0 ms; listening as it is; 0 silent"},
		{"free-timeout", "", 3000, 35, "no sound in 3000 ms; closed, listening as it is; 35 silent"},
		{"free-ended", "", 0, 1, "ended before giving sound"},
		{"ended", "", 0, 0, "listening stopped"},
		{"quiet", "", 1200, 80, "quick: mic: nothing heard in 1200 ms, loudest 80/10000"},
		{"anything", "", 0, 0, ""},
	} {
		got := quickMicNote(c.what, c.ms, c.why, c.zeros)
		if c.want == "" && got != "" || !strings.Contains(got, c.want) {
			t.Errorf("%s: %q, want %q", c.what, got, c.want)
		}
	}
}

func TestQuickMicNoteEndpoint(t *testing.T) {
	_, _, srv := newQuickTest(t)
	if code := quickPost(t, srv.URL+"/quick/micnote?t=page", "", `{"what":"free","ms":480}`); code != http.StatusNoContent {
		t.Fatalf("micnote: %d", code)
	}
	if code := quickPost(t, srv.URL+"/quick/micnote?t=nope", "", `{"what":"free","ms":480}`); code != http.StatusForbidden {
		t.Fatalf("the page's token: %d", code)
	}
}
