package app

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"io"
	"log"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Some components are downloaded by the plugins, not the shell: ffmpeg and
// yt-dlp (video.go), the office connectors' CLIs (oacli.go). Node's fetch does
// not follow the system proxy, so the plugins get a local address instead and
// the shell passes the download on: GET <relay>/<tag>/<file> answers with
// <RuntimeBaseURL>/<tag>/<file>. Nothing else can be fetched through it, and
// the plugins still check every file against its SHA256SUMS.

var (
	componentRelayOnce sync.Once
	componentRelayURL  string
	componentRelayPart = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
)

// componentBase is where the plugins download components from: the relay, or
// RuntimeBaseURL itself when the relay cannot start. "" in development builds.
func componentBase() string {
	base := strings.TrimRight(strings.TrimSpace(RuntimeBaseURL), "/")
	if base == "" {
		return ""
	}
	componentRelayOnce.Do(func() {
		buf := make([]byte, 24)
		if _, err := rand.Read(buf); err != nil {
			return
		}
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			log.Printf("component relay: listen: %v", err)
			return
		}
		token := hex.EncodeToString(buf)
		srv := &http.Server{Handler: componentRelayHandler(token, base), ReadHeaderTimeout: 10 * time.Second}
		go func() { log.Printf("component relay: %v", srv.Serve(ln)) }()
		componentRelayURL = "http://" + ln.Addr().String() + "/" + token
	})
	if componentRelayURL == "" {
		return base
	}
	return componentRelayURL
}

func componentRelayHandler(token, base string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/"), "/")
		if r.Method != http.MethodGet || len(parts) != 3 || subtle.ConstantTimeCompare([]byte(parts[0]), []byte(token)) != 1 ||
			!componentRelayPart.MatchString(parts[1]) || !componentRelayPart.MatchString(parts[2]) {
			http.NotFound(w, r)
			return
		}
		req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, base+"/"+parts[1]+"/"+parts[2], nil)
		if err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		applyDownloadUA(req)
		if v := r.Header.Get("Range"); v != "" {
			req.Header.Set("Range", v)
		}
		resp, err := runtimeHTTPClient.Do(req)
		if err != nil {
			log.Printf("component relay: %s/%s: %s", parts[1], parts[2], logErr(err))
			http.Error(w, "download failed", http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"} {
			if v := resp.Header.Get(h); v != "" {
				w.Header().Set(h, v)
			}
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	})
}
