package app

import (
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"

	"qiao/internal/rtslim"
)

// A slim runtime (internal/rtslim) carries one copy of each set of identical
// nested packages; the others are directory links to it, listed in
// .qiao-links.json at the runtime root: junctions on Windows (no
// administrator rights needed, unlike symlinks), relative symlinks elsewhere.
//
// A junction holds an absolute path, so a tree renamed as a whole (a swap, a
// kept .prev copy put back) points into its old place until its links are
// set again: ensureRuntimeLinks does that before every launch.

// errLinks marks a link that could not be made; the full zip has none.
var errLinks = errors.New("运行时里的目录链接建不了")

// readRuntimeLinks reads root's link manifest; ok is false when it has none
// (a full runtime).
func readRuntimeLinks(root string) (links []rtslim.Link, ok bool, err error) {
	b, err := os.ReadFile(filepath.Join(root, rtslim.ManifestName))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	links, err = rtslim.ParseManifest(b)
	if err != nil {
		return nil, false, err
	}
	return links, true, nil
}

func linkPaths(root string, l rtslim.Link) (link, target string) {
	return filepath.Join(root, filepath.FromSlash(l.Link)), filepath.Join(root, filepath.FromSlash(l.Target))
}

// makeRuntimeLinks makes every link of a freshly unpacked tree.
func makeRuntimeLinks(root string, links []rtslim.Link) error {
	for _, l := range links {
		link, target := linkPaths(root, l)
		if err := placeDirLink(link, target); err != nil {
			return fmt.Errorf("%w: %s → %s: %w", errLinks, l.Link, l.Target, err)
		}
	}
	return nil
}

// ensureRuntimeLinks makes root's links point where they should, remaking any
// that do not (a renamed tree's junctions, a link lost to a crash). Nothing to
// do for a full runtime. An error means the runtime cannot be launched as it
// is.
func ensureRuntimeLinks(root string) error {
	links, ok, err := readRuntimeLinks(root)
	if err != nil || !ok {
		return err
	}
	var fixed int
	for _, l := range links {
		link, target := linkPaths(root, l)
		if dirLinkPointsTo(link, target) {
			continue
		}
		if err := placeDirLink(link, target); err != nil {
			return fmt.Errorf("%w: %s → %s: %w", errLinks, l.Link, l.Target, err)
		}
		fixed++
	}
	if fixed > 0 {
		log.Printf("runtime %s: set %d directory links again", root, fixed)
	}
	return nil
}

// placeDirLink puts a directory link at link to target: whatever link there
// is goes first, as does an empty directory (a junction a crash left half
// made); a directory with anything in it is never touched.
func placeDirLink(link, target string) error {
	if fi, err := os.Stat(filepath.Join(target, "package.json")); err != nil || fi.IsDir() {
		return fmt.Errorf("target %s is not a package", target)
	}
	fi, err := os.Lstat(link)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return err
	case isDirLink(fi):
		if err := os.Remove(link); err != nil {
			return err
		}
	case fi.IsDir():
		if err := os.Remove(link); err != nil {
			return fmt.Errorf("%s is a real directory: %w", link, err)
		}
	default:
		return fmt.Errorf("%s is a file", link)
	}
	if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
		return err
	}
	return makeDirLink(link, target)
}

// isDirLink: a symlink, or on Windows any name-surrogate reparse point (a
// junction reads as ModeIrregular since Go 1.23).
func isDirLink(fi fs.FileInfo) bool {
	return fi.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0
}
