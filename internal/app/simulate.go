//go:build !production

package app

// Dev-only update simulation. The real updater is disabled without an
// UpdateBaseURL, so these env hooks are the only way to exercise the prep-page
// offer in `wails3 task build DEV=true`:
//
//	DSH_SIMULATE_UPDATE=9.9.9          client offer on the load screen
//	DSH_SIMULATE_DSH_UPDATE=9.9.9      runtime offer on the load screen
//
// Applying a client offer downloads from UpdateBaseURL (or DSH_CLIENT_BASE_URL).
// A runtime offer always switches to the pinned runtime (pinnedDSHVersion):
// the simulated number only labels the offer, since runtimes are fetched by
// exact version and a made-up one does not exist.

import (
	"log"
	"os"
	"strings"
)

func updateSimulationActive() bool {
	return strings.TrimSpace(os.Getenv("DSH_SIMULATE_UPDATE")) != "" ||
		strings.TrimSpace(os.Getenv("DSH_SIMULATE_DSH_UPDATE")) != ""
}

func simulateUpdates(offer *updateCapsule) {
	if offer == nil {
		return
	}
	dshVer := strings.TrimSpace(os.Getenv("DSH_SIMULATE_DSH_UPDATE"))
	shellVer := strings.TrimSpace(os.Getenv("DSH_SIMULATE_UPDATE"))
	if dshVer == "" && shellVer == "" {
		return
	}
	if shellVer != "" {
		log.Printf("simulating shell update: %s", shellVer)
		// Notes come from DSH_CLIENT_BASE_URL/client-latest/client-notes.json
		// (a file:// directory works), so the offer UI can show them in dev.
		prefetchUpdateNotes(shellVer)
		offer.stashApp(shellVer)
	}
	if dshVer != "" {
		log.Printf("simulating dsh update: %s (applies the pinned %s)", dshVer, pinnedDSHVersion())
		offer.showDSH(pinnedDSHVersion())
	}
}
