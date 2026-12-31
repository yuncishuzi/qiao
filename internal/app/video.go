package app

import (
	"os"
	"strings"
)

// dsh-qiao-video (plugins/dsh-qiao-video) downloads ffmpeg, ffprobe and yt-dlp
// itself the first time a video tool runs, from the same qiao-runtime repo as
// the dsh runtime and bsk: releases video-tools-v<FFMPEG_PACK>
// (scripts/publish-video-tools.sh) and the rolling yt-dlp-latest
// (scripts/publish-yt-dlp.sh). Unlike bsk nothing downloads at launch: most
// people never send a video, and ffmpeg is about 60MB. The shell only tells
// the plugin where the releases are.

// videoEnv hands the plugin the release root (QIAO_RUNTIME_BASE_URL). Dev
// builds have no RuntimeBaseURL and pass nothing, so the plugin falls back to
// an ffmpeg and yt-dlp it finds on the computer; QIAO_RUNTIME_BASE_URL in
// Qiao's own environment still reaches dsh for testing a download.
func videoEnv() []string {
	if strings.TrimSpace(os.Getenv("QIAO_RUNTIME_BASE_URL")) != "" {
		return nil
	}
	base := componentBase()
	if base == "" {
		return nil
	}
	return []string{"QIAO_RUNTIME_BASE_URL=" + base}
}
