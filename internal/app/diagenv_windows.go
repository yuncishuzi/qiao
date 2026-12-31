package app

import (
	"fmt"
	"path/filepath"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func osVersionText() string {
	v := windows.RtlGetVersion()
	return fmt.Sprintf("windows %d.%d build %d", v.MajorVersion, v.MinorVersion, v.BuildNumber)
}

func freeDiskBytes(dir string) (uint64, bool) {
	p, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return 0, false
	}
	var free uint64
	if err := windows.GetDiskFreeSpaceEx(p, &free, nil, nil); err != nil {
		// The folder may not exist yet on a first start: ask its volume.
		if vol := filepath.VolumeName(dir); vol != "" {
			if q, err := windows.UTF16PtrFromString(vol + `\`); err == nil && windows.GetDiskFreeSpaceEx(q, &free, nil, nil) == nil {
				return free, true
			}
		}
		return 0, false
	}
	return free, true
}

// webView2Version reads the installed WebView2 Runtime's version where
// Microsoft documents it (EdgeUpdate's "pv" for the runtime's client id).
func webView2Version() string {
	const client = `Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`
	for _, k := range []struct {
		root registry.Key
		path string
	}{
		{registry.LOCAL_MACHINE, `SOFTWARE\WOW6432Node\` + client},
		{registry.LOCAL_MACHINE, `SOFTWARE\` + client},
		{registry.CURRENT_USER, `Software\` + client},
	} {
		key, err := registry.OpenKey(k.root, k.path, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		pv, _, err := key.GetStringValue("pv")
		key.Close()
		if err == nil && pv != "" && pv != "0.0.0.0" {
			return pv
		}
	}
	return "not found"
}
