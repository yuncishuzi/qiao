// Package rtslim is the slim dsh runtime zip (2026-12-01, fast install): a
// published runtime zip without the files dsh never loads and with nested
// byte-identical copies of one package@version (zod: 67 copies, 26k of the
// runtime's 43k files) left out. The left-out copies are listed in a link
// manifest inside the zip; the client unpacks the one copy that is kept and
// makes each left-out one a directory link to it (a junction on Windows, a
// relative symlink elsewhere). Node resolves through a link to the real path,
// which is how npm itself lays out linked packages.
//
// The publish side (Slim, cmd/slim-runtime) and the client (internal/app)
// share the manifest format and its checks here.
package rtslim

import (
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"sort"
	"strings"
)

// ManifestName is the link manifest, at the runtime root.
const ManifestName = ".qiao-links.json"

// ManifestFormat is the only manifest format a client reads.
const ManifestFormat = 1

// Link makes the directory Link (relative to the runtime root, slash
// separated) the same as the directory Target.
type Link struct {
	Link   string `json:"link"`
	Target string `json:"target"`
}

// Manifest is the JSON in ManifestName.
type Manifest struct {
	Format int    `json:"format"`
	Links  []Link `json:"links"`
}

// MarshalManifest is the manifest file for links, sorted.
func MarshalManifest(links []Link) ([]byte, error) {
	out := append([]Link(nil), links...)
	sort.Slice(out, func(i, j int) bool { return out[i].Link < out[j].Link })
	if err := checkLinks(out); err != nil {
		return nil, err
	}
	return json.MarshalIndent(Manifest{Format: ManifestFormat, Links: out}, "", " ")
}

// ParseManifest reads a manifest and checks its shape: every path a clean
// relative path inside node_modules, no link inside another link or a target,
// no target inside a link. What is on disk or in the zip is checked by the
// caller (CheckAgainst).
func ParseManifest(b []byte) ([]Link, error) {
	var m Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("link manifest: %w", err)
	}
	if m.Format != ManifestFormat {
		return nil, fmt.Errorf("link manifest: format %d, this client reads %d", m.Format, ManifestFormat)
	}
	if err := checkLinks(m.Links); err != nil {
		return nil, err
	}
	return m.Links, nil
}

func cleanRel(p string) bool {
	if p == "" || strings.HasPrefix(p, "/") || strings.Contains(p, `\`) || strings.Contains(p, ":") || strings.Contains(p, "\x00") {
		return false
	}
	if path.Clean(p) != p {
		return false
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "." || seg == ".." || seg == "" {
			return false
		}
	}
	return true
}

// under reports whether p is dir or inside it.
func under(p, dir string) bool {
	return p == dir || strings.HasPrefix(p, dir+"/")
}

// packageDir reports whether p names a package directory:
// .../node_modules/<name> or .../node_modules/@scope/<name>.
func packageDir(p string) bool {
	segs := strings.Split(p, "/")
	n := len(segs)
	if n >= 2 && segs[n-2] == "node_modules" && !strings.HasPrefix(segs[n-1], "@") {
		return true
	}
	return n >= 3 && segs[n-3] == "node_modules" && strings.HasPrefix(segs[n-2], "@") && !strings.HasPrefix(segs[n-1], "@")
}

func checkLinks(links []Link) error {
	seen := map[string]bool{}
	for _, l := range links {
		if !cleanRel(l.Link) || !cleanRel(l.Target) {
			return fmt.Errorf("link manifest: bad path in %q → %q", l.Link, l.Target)
		}
		if !packageDir(l.Link) || !packageDir(l.Target) {
			return fmt.Errorf("link manifest: %q → %q is not a package directory", l.Link, l.Target)
		}
		if path.Base(l.Link) != path.Base(l.Target) {
			return fmt.Errorf("link manifest: %q → %q names another package", l.Link, l.Target)
		}
		if under(l.Target, l.Link) || under(l.Link, l.Target) {
			return fmt.Errorf("link manifest: %q and %q overlap", l.Link, l.Target)
		}
		if seen[l.Link] {
			return fmt.Errorf("link manifest: %q twice", l.Link)
		}
		seen[l.Link] = true
	}
	for _, a := range links {
		for _, b := range links {
			if a.Link != b.Link && under(a.Link, b.Link) {
				return fmt.Errorf("link manifest: %q is inside the link %q", a.Link, b.Link)
			}
			if under(a.Target, b.Link) {
				return fmt.Errorf("link manifest: target %q is inside the link %q", a.Target, b.Link)
			}
			// One pass of Resolve must land on real files.
			if under(a.Link, b.Target) {
				return fmt.Errorf("link manifest: %q is inside the target %q", a.Link, b.Target)
			}
		}
	}
	return nil
}

// Resolve maps a slash path relative to the runtime root through the links:
// a path inside a link becomes the same path inside its target.
func Resolve(links []Link, rel string) string {
	for _, l := range links {
		if under(rel, l.Link) {
			return l.Target + rel[len(l.Link):]
		}
	}
	return rel
}

// ErrLinks marks a manifest that does not fit the tree it came with.
var ErrLinks = errors.New("link manifest does not fit the runtime")

// CheckAgainst checks links against the entries of the tree they come with:
// every target is a package (its package.json is a file there) and nothing
// lies at or inside a link. names lists every file and directory, slash
// separated, without a trailing slash.
func CheckAgainst(links []Link, names map[string]bool) error {
	if len(links) == 0 {
		return nil
	}
	for _, l := range links {
		if !names[l.Target+"/package.json"] {
			return fmt.Errorf("%w: %s has no package.json", ErrLinks, l.Target)
		}
	}
	byTop := map[string][]Link{}
	for _, l := range links {
		byTop[strings.SplitN(l.Link, "/", 2)[0]] = append(byTop[strings.SplitN(l.Link, "/", 2)[0]], l)
	}
	for n := range names {
		for _, l := range byTop[strings.SplitN(n, "/", 2)[0]] {
			if under(n, l.Link) {
				return fmt.Errorf("%w: %s is in the zip and also a link", ErrLinks, n)
			}
		}
	}
	return nil
}
