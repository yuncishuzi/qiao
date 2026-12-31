package app

import "syscall"

func osVersionText() string {
	ver, _ := syscall.Sysctl("kern.osproductversion")
	build, _ := syscall.Sysctl("kern.osversion")
	return "macOS " + ver + " build " + build
}

func freeDiskBytes(dir string) (uint64, bool) {
	return statfsFree(dir)
}

func webView2Version() string { return "" }
