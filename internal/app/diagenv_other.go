//go:build !windows && !darwin

package app

import "runtime"

func osVersionText() string { return runtime.GOOS }

func freeDiskBytes(dir string) (uint64, bool) { return statfsFree(dir) }

func webView2Version() string { return "" }
