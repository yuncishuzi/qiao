package app

import "strings"

// Flavor is the build variant. Empty (the default) is the release Qiao and
// changes nothing. "test" is the side-by-side test build
// (-X qiao/internal/app.Flavor=test, build/darwin/Taskfile.yml FLAVOR=test):
// its own name, bundle id, single-instance lock, data folder and keychain
// entries, so it installs next to the release app instead of replacing it and
// both can run at once. A test build never updates itself (applyFlavor), but
// fetches the dsh runtime and components from RuntimeBaseURL like a release.
var Flavor string

// FlavorBuild tells one test package from another, since they all keep the
// same version: the date and the commit, "12-22.a5ba7164e" (no space, it goes
// through -ldflags; build/darwin/Taskfile.yml FLAVOR_BUILD). Shown after
// 「测试版」 (flavorLabel); the names, ids and folders never carry it.
var FlavorBuild string

const flavorTest = "test"

func init() { applyFlavor() }

// applyFlavor clears UpdateBaseURL in a test build: the release channel
// would offer the release app and replace the test one with it.
func applyFlavor() {
	if isTestFlavor() {
		UpdateBaseURL = ""
	}
}

func isTestFlavor() bool { return flavorIsTest(Flavor) }

func flavorIsTest(f string) bool { return strings.TrimSpace(f) == flavorTest }

// appDisplayName: the name in window titles, the menu and the tray (the Dock
// and the app menu read CFBundleName from Info.plist, set by the Taskfile).
func appDisplayName() string { return flavorDisplayName(Flavor) }

func flavorDisplayName(f string) string {
	if flavorIsTest(f) {
		return productDisplayName + " " + flavorLabelFor(f)
	}
	return productDisplayName
}

// flavorLabel is what the About page, the welcome page, the logs and feedback
// add after the version, 「测试版 12-22 a5ba7164e」: "" for the release app.
func flavorLabel() string {
	l := flavorLabelFor(Flavor)
	if b := strings.TrimSpace(strings.Replace(FlavorBuild, ".", " ", 1)); l != "" && b != "" {
		l += " " + b
	}
	return l
}

// versionText is the version for people reading a log: with flavorLabel after
// it. Anything that compares versions uses shellVersion.
func versionText() string {
	if l := flavorLabel(); l != "" {
		return shellVersion() + " " + l
	}
	return shellVersion()
}

func flavorLabelFor(f string) string {
	if flavorIsTest(f) {
		return "测试版"
	}
	return ""
}

// appBundleID is the bundle id (build/darwin/Info.plist, the Taskfile changes
// it for a test build), and with it the single-instance lock and the keychain
// service names.
func appBundleID() string { return flavorBundleID(Flavor) }

func flavorBundleID(f string) string {
	if flavorIsTest(f) {
		return "app.qiao.community.test"
	}
	return "app.qiao.community"
}

// appDataDirName is the folder under the user config dir
// (~/Library/Application Support/<name> on macOS) holding all of Qiao's data.
func appDataDirName() string { return flavorDataDirName(Flavor) }

func flavorDataDirName(f string) string {
	if flavorIsTest(f) {
		return productDisplayName + " Test"
	}
	return productDisplayName
}
