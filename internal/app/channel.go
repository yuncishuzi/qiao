package app

// The client channel decouples client releases from the update check: a fixed
// client-latest/client.json under UpdateBaseURL advertises the current client
// version. The dsh runtime is not channel-driven: each client build pins the
// runtime it was tested with (dsh.version, see pinnedDSHVersion) and fetches
// exactly that version, so an upstream dsh release never reaches users before
// it has been verified against Qiao's patch and plugins.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	// clientChannelFile sits under the fixed clientChannelTag of UpdateBaseURL
	// and advertises the current client version; releases live under
	// <base>/v<version>/. Both are
	// release tags of the GitHub repo.
	clientChannelTag  = "client-latest"
	clientChannelFile = "client.json"
	clientChannelPath = clientChannelTag + "/" + clientChannelFile
	clientChannelTTL  = 6 * time.Hour
)

type channelManifest struct {
	Version string `json:"version"`
}

// pinnedDSHVersion is the dsh runtime this build runs: dsh.version embedded at
// build time, or DSH_RUNTIME_VERSION when set (to try a candidate runtime
// before bumping the pin). It never consults the network.
func pinnedDSHVersion() string {
	if v := parseDSHVersion(os.Getenv("DSH_RUNTIME_VERSION")); v != "" {
		return v
	}
	return bundledDSHVersion()
}

func fetchChannelVersionFrom(ctx context.Context, url string) (string, error) {
	body, _, err := openRemote(ctx, url)
	if err != nil {
		return "", fmt.Errorf("fetch %s: %w", url, err)
	}
	defer body.Close()
	b, err := io.ReadAll(io.LimitReader(body, 64<<10))
	if err != nil {
		return "", err
	}
	var m channelManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return "", fmt.Errorf("parse %s: %w", url, err)
	}
	v := parseDSHVersion(m.Version)
	if v == "" {
		return "", fmt.Errorf("%s has no usable version", url)
	}
	return v, nil
}

// --- client channel ---------------------------------------------------------

var (
	clientMu  sync.Mutex
	clientVer string
	clientAt  time.Time
)

// clientReleaseBases returns the directory that hosts client-latest/client.json
// and the versioned releases: the
// build's UpdateBaseURL, or DSH_CLIENT_BASE_URL when set (mirroring
// DSH_RUNTIME_BASE_URL).
func clientReleaseBases() []string {
	u := strings.TrimSpace(os.Getenv("DSH_CLIENT_BASE_URL"))
	if u == "" {
		u = strings.TrimSpace(UpdateBaseURL)
	}
	if u == "" {
		return nil
	}
	return []string{strings.TrimRight(u, "/")}
}

// latestClientVersion reports the client version the channel advertises,
// memoised for clientChannelTTL. On failure it
// serves the last known answer, then "" (callers treat "" as "no channel
// information").
func latestClientVersion(ctx context.Context) string {
	clientMu.Lock()
	if clientVer != "" && time.Since(clientAt) < clientChannelTTL {
		v := clientVer
		clientMu.Unlock()
		return v
	}
	clientMu.Unlock()

	v, err := fetchClientChannelVersion(ctx)

	clientMu.Lock()
	defer clientMu.Unlock()
	if err != nil {
		log.Printf("client channel: %v", err)
		return clientVer
	}
	clientVer, clientAt = v, time.Now()
	return v
}

// rememberClientVersion stores a version the channel just answered, so the
// memo serves it like one latestClientVersion fetched itself.
func rememberClientVersion(v string) {
	clientMu.Lock()
	clientVer, clientAt = v, time.Now()
	clientMu.Unlock()
}

// refreshClientVersion asks the channel now instead of serving the memo,
// falling back to the last known answer like latestClientVersion.
func refreshClientVersion(ctx context.Context) string {
	clientMu.Lock()
	clientAt = time.Time{}
	clientMu.Unlock()
	return latestClientVersion(ctx)
}

func fetchClientChannelVersion(ctx context.Context) (string, error) {
	bases := orderBySpeed(ctx, clientReleaseBases(), clientChannelPath)
	if len(bases) == 0 {
		return "", errors.New("no client channel configured")
	}
	var last error
	for _, base := range bases {
		v, err := fetchClientChannelVersionFrom(ctx, base+"/"+clientChannelPath)
		if err != nil {
			last = err
			continue
		}
		return v, nil
	}
	return "", last
}

func fetchClientChannelVersionFrom(ctx context.Context, url string) (string, error) {
	body, _, err := openRemote(ctx, url)
	if err != nil {
		return "", fmt.Errorf("fetch %s: %w", url, err)
	}
	defer body.Close()
	b, err := io.ReadAll(io.LimitReader(body, 64<<10))
	if err != nil {
		return "", err
	}
	var m channelManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return "", fmt.Errorf("parse %s: %w", clientChannelFile, err)
	}
	v := parseDSHVersion(m.Version)
	if v == "" {
		return "", fmt.Errorf("%s has no usable version", clientChannelFile)
	}
	return v, nil
}
