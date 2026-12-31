package app

import (
	"context"
	"os"
	"strconv"
	"strings"
	"time"
)

// QIAO_PREP_DEMO=<秒>：启动时先把准备页演一遍「下载、安装组件」（下载约七成时间、安装三成），不真的下载，
// 演完照常启动。用来看欢迎窗里「正在安装 N%」那一页（frontend/index.html），不用清掉组件重下。
// 不设或不是正数时什么都不做。
func prepDemoDuration() time.Duration {
	secs, err := strconv.Atoi(strings.TrimSpace(os.Getenv("QIAO_PREP_DEMO")))
	if err != nil || secs <= 0 {
		return 0
	}
	if secs > 600 {
		secs = 600
	}
	return time.Duration(secs) * time.Second
}

// runPrepDemo plays the download and unpack stages over d with the same
// labels a real install of the Agent component shows, then returns.
func runPrepDemo(ctx context.Context, emit func(PrepProgress), d time.Duration) {
	const total = 64 << 20
	ui := currentUI()
	download := d * 7 / 10
	unpack := d - download
	play := func(stage, message string, span time.Duration) bool {
		const step = 150 * time.Millisecond
		start := time.Now()
		for {
			done := time.Since(start)
			if done > span {
				done = span
			}
			emit(PrepProgress{Stage: stage, Message: message, Bytes: int64(float64(total) * float64(done) / float64(span)), Total: total})
			if done >= span {
				return true
			}
			select {
			case <-ctx.Done():
				return false
			case <-time.After(step):
			}
		}
	}
	if play("download", ui.DownloadingAgent, download) {
		play("unpack", ui.InstallingAgent, unpack)
	}
}
