package app

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func desktopAssetName() string {
	osName, arch := runtimeOSArch()
	switch osName {
	case "darwin":
		return "qiao-darwin-" + arch + ".dmg"
	case "windows":
		return "qiao-windows-" + arch + ".zip"
	default:
		return "qiao-" + osName + "-" + arch
	}
}

// desktopReleaseMirrors returns the versioned release directories under the
// client channel: <base>/v<version>.
func desktopReleaseMirrors(version string) []string {
	tag := "v" + strings.TrimPrefix(strings.TrimSpace(version), "v")
	var out []string
	for _, base := range clientReleaseBases() {
		out = append(out, base+"/"+tag)
	}
	return out
}

func downloadDesktopUpdate(ctx context.Context, version string, onPrep PrepReporter) (string, error) {
	target := strings.TrimPrefix(strings.TrimSpace(version), "v")
	path, err := downloadDesktopVersion(ctx, target, onPrep)
	if err == nil {
		return path, nil
	}
	if latest := latestClientVersion(ctx); latest != "" && latest != target {
		log.Printf("desktop %s unavailable (%v); trying latest %s", target, err, latest)
		return downloadDesktopVersion(ctx, latest, onPrep)
	}
	return "", err
}

func downloadDesktopVersion(ctx context.Context, version string, onPrep PrepReporter) (string, error) {
	return downloadDesktopVersionTo(ctx, version, os.TempDir(), onPrep)
}

// downloadDesktopVersionTo downloads the client package for version into dir,
// checked against the release's SHA256SUMS, and returns its path.
func downloadDesktopVersionTo(ctx context.Context, version, dir string, onPrep PrepReporter) (string, error) {
	asset := desktopAssetName()
	bases := orderBySpeed(ctx, desktopReleaseMirrors(version), "SHA256SUMS")
	if len(bases) == 0 {
		return "", fmt.Errorf("no download mirrors")
	}
	dest := filepath.Join(dir, asset)
	var last error
	for i, base := range bases {
		reportPrep(onPrep, PrepProgress{
			Stage:   "update",
			Message: currentUI().Downloading,
		})
		if err := downloadReleaseAsset(ctx, base, asset, dest, onPrep); err != nil {
			last = err
			if i+1 < len(bases) {
				log.Printf("desktop download from %s failed: %v; trying fallback", base, err)
			}
			continue
		}
		return dest, nil
	}
	return "", last
}

func downloadReleaseAsset(ctx context.Context, base, asset, dest string, onPrep PrepReporter) error {
	onPrep = throttlePrep(onPrep, 150*time.Millisecond)
	body, total, err := openRemote(ctx, strings.TrimRight(base, "/")+"/"+asset)
	if err != nil {
		return fmt.Errorf("download %s: %w", asset, err)
	}
	defer body.Close()
	if total < 0 {
		total = 0
	}

	tmp, err := os.CreateTemp(filepath.Dir(dest), asset+".*.part")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)

	hash := sha256.New()
	pr := &progressReader{r: io.TeeReader(body, hash), total: total, fn: func(n, tot int64) {
		reportPrep(onPrep, PrepProgress{
			Stage:   "download",
			Message: currentUI().Downloading,
			Bytes:   n,
			Total:   tot,
		})
	}}
	if _, err := io.Copy(tmp, pr); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}

	sum := hex.EncodeToString(hash.Sum(nil))
	if want, ok, err := fetchChecksum(ctx, strings.TrimRight(base, "/")+"/SHA256SUMS", asset); err != nil {
		return err
	} else if ok && !strings.EqualFold(want, sum) {
		return fmt.Errorf("checksum mismatch for %s", asset)
	}

	_ = os.Remove(dest)
	if err := os.Rename(tmpName, dest); err != nil {
		return err
	}
	return nil
}

// swapClientExe puts the downloaded Windows client (src) where the running
// one (current) is, keeping the running one as backup. Windows lets a running
// exe be renamed, so the client does this itself, while it is still up.
//
// It used to be a .cmd script in %TEMP% that killed Qiao first and then moved
// the files. Whatever went wrong in that script left the user with no Qiao or
// with the old one and no word why: cmd reading a Chinese user name in the OEM
// code page (2026-11-16), a move that failed after the kill (2026-11-10), the
// script never running at all. Done here, a swap that fails is an error on
// screen with Qiao still running, and the paths never leave UTF-16.
//
// A file just written is often still open in a virus scanner, so a rename
// refused as busy is tried again for about 15 s (renameWhenFree, the budget
// the runtime tree gets); any other error returns at once. A failed second
// rename puts the old client back.
func swapClientExe(current, src, backup string) error {
	if err := renameWhenFree(current, backup); err != nil {
		return fmt.Errorf("move the running client aside: %w", err)
	}
	if err := renameWhenFree(src, current); err != nil {
		if back := renameWhenFree(backup, current); back != nil {
			return fmt.Errorf("put the new client in place: %w (and the old one is now at %s: %v)", err, backup, back)
		}
		return fmt.Errorf("put the new client in place: %w", err)
	}
	return nil
}

// updateFromPIDEnv tells a client started by an update which process it
// replaces: it waits for that one to exit before going on (waitForOldClient),
// or Wails' single-instance check would end the new client as a duplicate.
const updateFromPIDEnv = "QIAO_UPDATE_FROM_PID"

// updateResultPath is where the update script of clients up to 0.1.54 says
// how it went; an update from one of those still leaves it.
func updateResultPath() string {
	return filepath.Join(logDir(), "update.log")
}

// readUpdateResult copies what the last update script wrote into qiao.log and
// removes it: a failed install was invisible before (qiao.log only said
// "did not install last time").
func readUpdateResult() {
	b, err := os.ReadFile(updateResultPath())
	if err != nil {
		return
	}
	_ = os.Remove(updateResultPath())
	if text := strings.TrimSpace(string(b)); text != "" {
		log.Printf("client update result: %s", strings.ReplaceAll(text, "\r\n", " | "))
	}
}

func unpackDesktopExe(zipPath string) (string, error) {
	return unpackDesktopExeTo(zipPath, "")
}

// unpackDesktopExeTo extracts the client exe from the release zip into dir
// (the system temp directory when empty). The Windows install extracts next to
// the running client, so putting it in place is a rename on one volume.
func unpackDesktopExeTo(zipPath, dir string) (string, error) {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return "", err
	}
	defer r.Close()

	var chosen *zip.File
	for _, f := range r.File {
		if f.FileInfo().IsDir() {
			continue
		}
		base := filepath.Base(f.Name)
		if !strings.EqualFold(filepath.Ext(base), ".exe") {
			continue
		}
		if strings.EqualFold(base, "qiao.exe") {
			chosen = f
			break
		}
		if chosen == nil {
			chosen = f
		}
	}
	if chosen == nil {
		return "", fmt.Errorf("zip has no exe: %s", zipPath)
	}

	tmp, err := os.CreateTemp(dir, "qiao-update-*.exe")
	if err != nil {
		return "", err
	}
	tmpName := tmp.Name()
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return "", err
	}
	if err := extractZipFile(chosen, tmpName); err != nil {
		_ = os.Remove(tmpName)
		return "", err
	}
	return tmpName, nil
}

// appBundlePath walks up from a binary path and returns the enclosing .app
// bundle. Dev bundles (*.dev.app) and bare binaries return "".
func appBundlePath(exe string) string {
	if exe == "" {
		return ""
	}
	p := filepath.Clean(exe)
	for p != "" && filepath.Dir(p) != p {
		base := filepath.Base(p)
		lower := strings.ToLower(base)
		if strings.HasSuffix(lower, ".app") {
			if strings.HasSuffix(lower, ".dev.app") {
				return ""
			}
			return p
		}
		p = filepath.Dir(p)
	}
	return ""
}

// findAppInDir returns the first real .app directory in dir, skipping
// symlinks (the Applications shortcut on a release DMG).
func findAppInDir(dir string) (string, error) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	for _, e := range ents {
		name := e.Name()
		if !strings.HasSuffix(strings.ToLower(name), ".app") {
			continue
		}
		if e.Type()&os.ModeSymlink != 0 || !e.IsDir() {
			continue
		}
		return filepath.Join(dir, name), nil
	}
	return "", fmt.Errorf("dmg has no .app: %s", dir)
}

// darwinUpdateScript waits for the running client to exit, replaces its
// .app with the extracted bundle, relaunches, then deletes itself.
func darwinUpdateScript() string {
	return "" +
		"#!/bin/bash\n" +
		"PID=\"$1\"\n" +
		"DEST=\"$2\"\n" +
		"SRC=\"$3\"\n" +
		"BAK=\"${DEST}.updating\"\n" +
		"for i in $(seq 1 60); do\n" +
		"  if ! kill -0 \"$PID\" 2>/dev/null; then\n" +
		"    break\n" +
		"  fi\n" +
		"  sleep 0.5\n" +
		"done\n" +
		"if kill -0 \"$PID\" 2>/dev/null; then\n" +
		"  exit 1\n" +
		"fi\n" +
		"sleep 0.3\n" +
		"rm -rf \"$BAK\"\n" +
		"moved=0\n" +
		"for i in $(seq 1 30); do\n" +
		"  if mv \"$DEST\" \"$BAK\" 2>/dev/null; then\n" +
		"    moved=1\n" +
		"    break\n" +
		"  fi\n" +
		"  sleep 0.5\n" +
		"done\n" +
		"if [ \"$moved\" != 1 ]; then\n" +
		"  exit 1\n" +
		"fi\n" +
		"if ! ditto \"$SRC\" \"$DEST\"; then\n" +
		"  mv \"$BAK\" \"$DEST\" 2>/dev/null || true\n" +
		"  exit 1\n" +
		"fi\n" +
		"rm -rf \"$BAK\"\n" +
		"xattr -dr com.apple.quarantine \"$DEST\" 2>/dev/null || true\n" +
		"open \"$DEST\"\n" +
		"rm -rf \"$(dirname \"$SRC\")\"\n" +
		"rm -f -- \"$0\"\n"
}

// startedBefore reports a process that existed before this one started:
// the client that started it, not a program that got its pid afterwards.
func startedBefore(parent, self time.Time) bool {
	return !parent.IsZero() && !parent.After(self)
}
