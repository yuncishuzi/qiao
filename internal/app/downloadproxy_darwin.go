//go:build darwin

package app

import (
	"context"
	"os/exec"
	"time"
)

func systemProxySettings() systemProxy {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/sbin/scutil", "--proxy").Output()
	if err != nil {
		return systemProxy{}
	}
	return parseScutilProxy(string(out))
}
