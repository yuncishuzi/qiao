package rtslim

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"sort"
	"strings"
)

// Droppable says whether a runtime file (slash path from the runtime root) is
// left out of the slim zip: nothing at runtime loads or reads it. Checked
// against dsh 0.2.2-rc.3 (2026-12-01):
//
//   - TypeScript (.ts/.tsx/.mts/.cts, declarations too). Node does not run
//     TypeScript inside node_modules, and the runtime has no tsx/typescript.
//     dsh packages reach their src/*.ts only in a branch taken when the module
//     itself is a .ts file (development: `import.meta.url.endsWith(".ts")`,
//     or a built entry that is missing); third-party packages name .ts files
//     only under the "source"/"types" export conditions, which nothing passes.
//   - Source maps (*.js.map, *.css.map, …): only stack traces would read them.
//   - Markdown (README, CHANGELOG, docs) of packages that are not dsh plugin
//     packages (plugin is false), never SKILL.md. dsh's plugin detail page
//     reads a plugin package's README or its locale meta.detail Markdown.
//
// Anything under an assets/ directory is kept whatever its type: skills and
// the files they point the model at live there.
func Droppable(name string, plugin bool) bool {
	if !strings.HasPrefix(name, "node_modules/") {
		return false
	}
	segs := strings.Split(name, "/")
	for _, s := range segs[:len(segs)-1] {
		if s == "assets" {
			return false
		}
	}
	base := segs[len(segs)-1]
	lower := strings.ToLower(base)
	for _, ext := range []string{".ts", ".tsx", ".mts", ".cts"} {
		if strings.HasSuffix(lower, ext) && len(lower) > len(ext) {
			return true
		}
	}
	for _, ext := range []string{".js.map", ".mjs.map", ".cjs.map", ".css.map", ".ts.map"} {
		if strings.HasSuffix(lower, ext) {
			return true
		}
	}
	if (strings.HasSuffix(lower, ".md") || strings.HasSuffix(lower, ".markdown")) && base != "SKILL.md" {
		return !plugin && !strings.HasPrefix(name, "node_modules/@deepseek-ai/")
	}
	return false
}

// PackageRoot is the package directory a file is in: its last
// node_modules/<name> (scoped names too); "" outside node_modules.
func PackageRoot(name string) string {
	i := strings.LastIndex(name, "node_modules/")
	if i < 0 {
		return ""
	}
	rest := strings.SplitN(name[i+len("node_modules/"):], "/", 3)
	pkg := rest[0]
	if strings.HasPrefix(pkg, "@") && len(rest) > 2 {
		pkg += "/" + rest[1]
	}
	root := name[:i] + "node_modules/" + pkg
	if root == name {
		return ""
	}
	return root
}

// PluginPackages lists the package roots in files (file names, slash
// separated) that are dsh plugin packages: @deepseek-ai packages, packages
// whose package.json has a "dsh" field, and packages with locale/*.json (where
// a plugin's meta.detail lives). readPkg returns a package.json's bytes.
func PluginPackages(files []string, readPkg func(name string) ([]byte, error)) map[string]bool {
	out := map[string]bool{}
	for _, name := range files {
		root := PackageRoot(name)
		if root == "" || out[root] {
			continue
		}
		rel := name[len(root)+1:]
		switch {
		case strings.HasPrefix(root, "node_modules/@deepseek-ai/"):
			out[root] = true
		case strings.HasPrefix(rel, "locale/") && strings.HasSuffix(rel, ".json") && !strings.Contains(rel[len("locale/"):], "/"):
			out[root] = true
		case rel == "package.json":
			if b, err := readPkg(name); err == nil {
				var meta map[string]json.RawMessage
				if json.Unmarshal(b, &meta) == nil && meta["dsh"] != nil {
					out[root] = true
				}
			}
		}
	}
	return out
}

// Stats is what Slim did.
type Stats struct {
	FilesBefore, FilesAfter int
	BytesBefore, BytesAfter int64 // uncompressed
	Pruned                  int   // files Droppable left out
	Deduped                 int   // files of the copies made links
	Links                   int
	Groups                  []string // name@version ×copies
}

func entryName(f *zip.File) string {
	return strings.TrimSuffix(strings.TrimPrefix(f.Name, "./"), "/")
}

// Slim writes the slim zip of the runtime zip r to w. r must be a runtime
// with VERSION at its root (no wrapping directory). Entries are copied as
// they are (compressed bytes, modes, times); the link manifest is added when
// there are links.
func Slim(r *zip.Reader, w io.Writer) (Stats, error) {
	var st Stats
	files := map[string]*zip.File{}
	var order []*zip.File
	for _, f := range r.File {
		name := entryName(f)
		if name == "" {
			continue
		}
		if !cleanRel(name) {
			return st, fmt.Errorf("bad entry name %q", f.Name)
		}
		if name == ManifestName {
			return st, errors.New("the zip already has a link manifest (slim already?)")
		}
		order = append(order, f)
		if !f.FileInfo().IsDir() {
			files[name] = f
			st.FilesBefore++
			st.BytesBefore += int64(f.UncompressedSize64)
		}
	}
	if files["VERSION"] == nil {
		return st, errors.New("no VERSION at the zip root")
	}

	links, groups, err := planLinks(files)
	if err != nil {
		return st, err
	}
	st.Links, st.Groups = len(links), groups

	inLink := func(name string) bool {
		for _, l := range links {
			if under(name, l.Link) {
				return true
			}
		}
		return false
	}
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	plugins := PluginPackages(names, func(name string) ([]byte, error) { return readAll(files[name]) })
	keep := map[string]bool{}
	hasFiles := map[string]bool{} // directories with any file under them, before
	keptUnder := map[string]bool{}
	for name := range files {
		for d := path.Dir(name); d != "."; d = path.Dir(d) {
			hasFiles[d] = true
		}
		switch {
		case inLink(name):
			st.Deduped++
		case Droppable(name, plugins[PackageRoot(name)]):
			st.Pruned++
		default:
			keep[name] = true
			for d := path.Dir(name); d != "."; d = path.Dir(d) {
				keptUnder[d] = true
			}
		}
	}

	zw := zip.NewWriter(w)
	for _, f := range order {
		name := entryName(f)
		if f.FileInfo().IsDir() {
			// Directories that only held dropped files go too; ones that
			// were empty to begin with stay.
			if inLink(name) || (hasFiles[name] && !keptUnder[name]) {
				continue
			}
		} else if !keep[name] {
			continue
		} else {
			st.FilesAfter++
			st.BytesAfter += int64(f.UncompressedSize64)
		}
		if err := zw.Copy(f); err != nil {
			return st, fmt.Errorf("copy %s: %w", f.Name, err)
		}
	}
	if len(links) > 0 {
		b, err := MarshalManifest(links)
		if err != nil {
			return st, err
		}
		hdr := &zip.FileHeader{Name: ManifestName, Method: zip.Deflate, Modified: files["VERSION"].Modified}
		hdr.SetMode(0o644)
		fw, err := zw.CreateHeader(hdr)
		if err != nil {
			return st, err
		}
		if _, err := fw.Write(b); err != nil {
			return st, err
		}
		st.FilesAfter++
		st.BytesAfter += int64(len(b))
	}
	return st, zw.Close()
}

type pkgInfo struct {
	root string
	key  string // name@version
}

// planLinks finds nested copies that may be links: packages with no
// dependencies of their own (what they import resolves the same from any
// copy, as with the startup pack's dedupe, scripts/startup-pack/record.mjs),
// without symlinks or a node_modules inside, with the same files byte for
// byte. The shortest path (then the first by name) is the copy kept, as the
// startup manifest's dedupe picks it.
func planLinks(files map[string]*zip.File) ([]Link, []string, error) {
	var pkgs []pkgInfo
	for name, f := range files {
		if path.Base(name) != "package.json" {
			continue
		}
		root := path.Dir(name)
		if !packageDir(root) {
			continue
		}
		b, err := readAll(f)
		if err != nil {
			return nil, nil, fmt.Errorf("read %s: %w", name, err)
		}
		var meta struct {
			Name         string         `json:"name"`
			Version      string         `json:"version"`
			Deps         map[string]any `json:"dependencies"`
			Peer         map[string]any `json:"peerDependencies"`
			Optional     map[string]any `json:"optionalDependencies"`
			Bundled      any            `json:"bundledDependencies"`
			BundleLegacy any            `json:"bundleDependencies"`
		}
		if json.Unmarshal(b, &meta) != nil || meta.Name == "" || meta.Version == "" {
			continue
		}
		if len(meta.Deps)+len(meta.Peer)+len(meta.Optional) > 0 || meta.Bundled != nil || meta.BundleLegacy != nil {
			continue
		}
		if !strings.HasSuffix(root, "node_modules/"+meta.Name) {
			continue
		}
		pkgs = append(pkgs, pkgInfo{root: root, key: meta.Name + "@" + meta.Version})
	}
	byKey := map[string][]string{}
	for _, p := range pkgs {
		byKey[p.key] = append(byKey[p.key], p.root)
	}
	// Files under each candidate root.
	cand := map[string]bool{}
	for _, roots := range byKey {
		if len(roots) > 1 {
			for _, r := range roots {
				cand[r] = true
			}
		}
	}
	if len(cand) == 0 {
		return nil, nil, nil
	}
	under := map[string][]string{}
	for name := range files {
		for d := path.Dir(name); d != "."; d = path.Dir(d) {
			if cand[d] {
				under[d] = append(under[d], name)
			}
		}
	}
	// A candidate inside another candidate is left alone (and the outer one
	// then has a node_modules inside, so it is not linked either).
	for r := range cand {
		for d := path.Dir(r); d != "."; d = path.Dir(d) {
			if cand[d] {
				delete(cand, r)
				break
			}
		}
	}
	hashes := map[string][32]byte{}
	fingerprint := func(root string) (string, bool) {
		names := under[root]
		sort.Strings(names)
		h := sha256.New()
		for _, n := range names {
			f := files[n]
			rel := n[len(root)+1:]
			if strings.Contains("/"+rel, "/node_modules/") || f.Mode()&fs.ModeSymlink != 0 {
				return "", false
			}
			sum, ok := hashes[n]
			if !ok {
				b, err := readAll(f)
				if err != nil {
					return "", false
				}
				sum = sha256.Sum256(b)
				hashes[n] = sum
			}
			fmt.Fprintf(h, "%s\x00%d\x00%o\x00%x\n", rel, f.UncompressedSize64, f.Mode().Perm(), sum)
		}
		return fmt.Sprintf("%x", h.Sum(nil)), true
	}
	var links []Link
	var groups []string
	keys := make([]string, 0, len(byKey))
	for k := range byKey {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, key := range keys {
		same := map[string][]string{}
		for _, r := range byKey[key] {
			if !cand[r] {
				continue
			}
			if fp, ok := fingerprint(r); ok {
				same[fp] = append(same[fp], r)
			}
		}
		fps := make([]string, 0, len(same))
		for fp := range same {
			fps = append(fps, fp)
		}
		sort.Strings(fps)
		for _, fp := range fps {
			roots := same[fp]
			if len(roots) < 2 {
				continue
			}
			sort.Slice(roots, func(i, j int) bool {
				if len(roots[i]) != len(roots[j]) {
					return len(roots[i]) < len(roots[j])
				}
				return roots[i] < roots[j]
			})
			for _, r := range roots[1:] {
				links = append(links, Link{Link: r, Target: roots[0]})
			}
			groups = append(groups, fmt.Sprintf("%s ×%d (%d files each)", key, len(roots), len(under[roots[0]])))
		}
	}
	sort.Slice(links, func(i, j int) bool { return links[i].Link < links[j].Link })
	if err := checkLinks(links); err != nil {
		return nil, nil, err
	}
	return links, groups, nil
}

func readAll(f *zip.File) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}
