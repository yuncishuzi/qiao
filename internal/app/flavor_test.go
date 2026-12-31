package app

import (
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func setFlavor(t *testing.T, f string) {
	t.Helper()
	old, oldBuild := Flavor, FlavorBuild
	t.Cleanup(func() { Flavor, FlavorBuild = old, oldBuild })
	Flavor, FlavorBuild = f, ""
}

// Test packages share one version: the date and commit tell them apart
// wherever the version is shown, and never reach the names or ids. A release
// build shows neither.
func TestFlavorBuildLabel(t *testing.T) {
	old := Version
	t.Cleanup(func() { Version = old })
	Version = "0.2.16"
	setFlavor(t, "test")
	FlavorBuild = "12-22.a5ba7164e"
	if got := flavorLabel(); got != "测试版 12-22 a5ba7164e" {
		t.Fatalf("label %q", got)
	}
	if got := versionText(); got != "0.2.16 测试版 12-22 a5ba7164e" {
		t.Fatalf("version text %q", got)
	}
	if got := environmentLine(); !strings.HasPrefix(got, "environment: Qiao 0.2.16 测试版 12-22 a5ba7164e;") {
		t.Fatalf("environment line %q", got)
	}
	if shellVersion() != "0.2.16" || appDisplayName() != productDisplayName+" 测试版" || appBundleID() != "app.qiao.community.test" || appDataDirName() != productDisplayName+" Test" {
		t.Fatalf("the build must not reach the version or names: %q %q %q %q", shellVersion(), appDisplayName(), appBundleID(), appDataDirName())
	}
	Flavor = ""
	if flavorLabel() != "" || versionText() != "0.2.16" {
		t.Fatalf("release build: %q %q", flavorLabel(), versionText())
	}
}

// The release build (no Flavor) keeps every name it always had.
func TestFlavorEmptyIsRelease(t *testing.T) {
	setFlavor(t, "")
	if isTestFlavor() {
		t.Fatal("empty Flavor is the release build")
	}
	if got := appBundleID(); got != "app.qiao.community" {
		t.Fatalf("bundle id %q", got)
	}
	if got := appDisplayName(); got != productDisplayName {
		t.Fatalf("name %q", got)
	}
	if got := appDataDirName(); got != productDisplayName {
		t.Fatalf("data dir %q", got)
	}
	if got := flavorLabel(); got != "" {
		t.Fatalf("label %q", got)
	}
	cfg, err := os.UserConfigDir()
	if err != nil {
		t.Skip(err)
	}
	if got := dshGoDir(); got != filepath.Join(cfg, productDisplayName) {
		t.Fatalf("dshGoDir %q", got)
	}
	if !reflect.DeepEqual(flavorWebKitBundleIDs(""), []string{"app.qiao.community", "app.qiao.community.dev"}) {
		t.Fatal("release cookie jars changed")
	}
	// The package-level names are the release ones in this (release) test binary.
	if siteKeyringService != "app.qiao.community.sites" || uninstallerID != "app.qiao.community.uninstall" {
		t.Fatalf("keychain/lock names %q %q", siteKeyringService, uninstallerID)
	}
	old := UpdateBaseURL
	t.Cleanup(func() { UpdateBaseURL = old })
	UpdateBaseURL = "https://updates.test"
	applyFlavor()
	if UpdateBaseURL != "https://updates.test" {
		t.Fatal("a release build keeps its update channel")
	}
}

func TestFlavorTest(t *testing.T) {
	setFlavor(t, "test")
	if !isTestFlavor() {
		t.Fatal("Flavor=test")
	}
	if got := appBundleID(); got != "app.qiao.community.test" {
		t.Fatalf("bundle id (single-instance lock) %q", got)
	}
	if got := appDisplayName(); got != productDisplayName+" 测试版" {
		t.Fatalf("name %q", got)
	}
	if got := appDataDirName(); got != productDisplayName+" Test" {
		t.Fatalf("data dir %q", got)
	}
	cfg, err := os.UserConfigDir()
	if err == nil {
		if got := dshGoDir(); got != filepath.Join(cfg, productDisplayName+" Test") {
			t.Fatalf("dshGoDir %q", got)
		}
	}
	if got := flavorWebKitBundleIDs("test"); !reflect.DeepEqual(got, []string{"app.qiao.community.test"}) {
		t.Fatalf("a test build must clear only its own cookie jar, got %v", got)
	}
	old := UpdateBaseURL
	t.Cleanup(func() { UpdateBaseURL = old })
	UpdateBaseURL = "https://updates.test"
	applyFlavor()
	if UpdateBaseURL != "" {
		t.Fatalf("a test build has no update channel, got %q", UpdateBaseURL)
	}
}

func TestFlavorTestPrepPageVersion(t *testing.T) {
	resetLocaleState(t)
	writeLocalePreference(t, "en")
	setFlavor(t, "test")
	old := Version
	t.Cleanup(func() { Version = old })
	Version = "0.2.16"
	u, err := url.Parse(prepPageURL())
	if err != nil {
		t.Fatal(err)
	}
	if got := u.Query().Get("v"); got != "0.2.16 测试版" {
		t.Fatalf("v %q", got)
	}
}

// The Taskfile writes the test build's Info.plist; flavor.go has the same
// names for the shell. The two must agree, and the Info.plist
// carries "Qiao", the name computer use knows its own app by.
func TestFlavorNamesMatchTaskfile(t *testing.T) {
	task, err := os.ReadFile(filepath.Join("..", "..", "build", "darwin", "Taskfile.yml"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"Set :CFBundleIdentifier " + flavorBundleID("test") + `"`,
		"Set :CFBundleName " + flavorDisplayName("test") + `"`,
		"Set :CFBundleDisplayName " + flavorDisplayName("test") + `"`,
		"-X qiao/internal/app.Flavor={{.FLAVOR}}",
		"-X qiao/internal/app.FlavorBuild={{.FLAVOR_BUILD}}",
	} {
		if !strings.Contains(string(task), want) {
			t.Errorf("build/darwin/Taskfile.yml lacks %s", want)
		}
	}
	plist, err := os.ReadFile(filepath.Join("..", "..", "build", "darwin", "Info.plist"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"<key>CFBundleIdentifier</key>\n\t\t<string>" + flavorBundleID("") + "</string>",
		"<key>CFBundleName</key>\n\t\t<string>" + flavorDisplayName("") + "</string>",
		"<key>CFBundleDisplayName</key>\n\t\t<string>" + flavorDisplayName("") + "</string>",
	} {
		if !strings.Contains(string(plist), want) {
			t.Errorf("build/darwin/Info.plist lacks %q", want)
		}
	}
}

// launchEnv tells dsh the test build's label and name, and nothing (not even
// an inherited value) in a release build.
func TestLaunchEnvFlavorVars(t *testing.T) {
	t.Setenv("DSH_SKIP_LOGIN_PATH", "1")
	t.Setenv("QIAO_FLAVOR_LABEL", "inherited")
	t.Setenv("QIAO_APP_NAME", "inherited")
	pick := func(env []string) []string {
		var out []string
		for _, e := range env {
			if strings.HasPrefix(e, "QIAO_FLAVOR_LABEL=") || strings.HasPrefix(e, "QIAO_APP_NAME=") {
				out = append(out, e)
			}
		}
		return out
	}
	setFlavor(t, "")
	if got := pick(launchEnv("/tmp/dsh-home", resolvedDSH{Kind: sourceManual})); len(got) != 0 {
		t.Fatalf("release build: %v", got)
	}
	setFlavor(t, "test")
	got := pick(launchEnv("/tmp/dsh-home", resolvedDSH{Kind: sourceManual}))
	want := []string{"QIAO_FLAVOR_LABEL=测试版", "QIAO_APP_NAME=" + productDisplayName + " 测试版"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("test build: %v, want %v", got, want)
	}
}

// Every UniqueID in the shell goes through appBundleID (or the uninstaller's
// own lock): a literal would make the test build and the release app one
// instance.
func TestSingleInstanceIDsFollowFlavor(t *testing.T) {
	for _, f := range []string{"app.go", "firstinstall.go"} {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(b), "UniqueID: appBundleID()") {
			t.Errorf("%s: UniqueID must be appBundleID()", f)
		}
		if strings.Contains(string(b), `UniqueID: "`) {
			t.Errorf("%s: literal UniqueID", f)
		}
	}
}
