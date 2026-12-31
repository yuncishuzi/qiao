package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"io/fs"
	"log"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"qiao/internal/rtslim"
)

// The startup pack (2026-11-30, knowledge-base
// 2026-11-30-qiao-windows-fast-start-design.md §1–3): dsh is an unbundled ESM
// runtime, and a start opened ~5,600 module files; Windows Defender scans each
// on its first open after a reboot, an update or a signature update, ~16 ms
// apiece, so a cold start took 70–200 s. 4,370 of those files were 46 nested
// copies of the same zod.
//
// scripts/startup-pack/record.mjs records, at release time, which modules a
// start loads and how each import resolved (startup-manifest.json, embedded).
// The client turns that into startup.pack beside the runtime: the bytes of
// every module, nested copies of one package served from one of them when they
// are the same bytes here. dsh then starts with `--import startup-hook.mjs`,
// which serves from the pack and sends anything else to disk.

//go:embed startup-manifest.json
var startupManifestJSON []byte

//go:embed startup-hook.mjs
var startupHookJS []byte

const (
	startupPackMagic  = "QIAOPACK"
	startupPackFormat = 1
	// startupPackFileName sits beside the runtime directory.
	startupPackFileName = "startup.pack"
	startupHookFileName = "startup-hook.mjs"
)

func startupPackPath() string {
	return filepath.Join(filepath.Dir(runtimeCacheDir()), startupPackFileName)
}

// startupHookPath is beside the plugins directory Qiao writes (in the install
// directory, also when dev plugins point pluginsDir at a working tree).
func startupHookPath() string {
	return installDirPath(startupHookFileName)
}

// startupPackBadPath marks a pack whose dsh did not come up while the same
// start without it did (markStartupPackBad).
func startupPackBadPath() string { return startupPackPath() + ".bad" }

// writeStartupHook puts the embedded hook on disk, only when it differs: a
// rewritten file is one more for Defender to scan.
func writeStartupHook() error {
	p := startupHookPath()
	if b, err := os.ReadFile(p); err == nil && bytes.Equal(b, startupHookJS) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(p, string(startupHookJS), 0o644)
}

// embeddedPluginsHash identifies the embedded plugins: every file, sorted by
// path as bytes, hashed as "path\0size\0" then the bytes. record.mjs computes
// the same over internal/app/plugins. The dev-only plugins (devPluginNames)
// are left out, so dev and release builds (which do not embed them) hash the
// same and the manifest recorded in either fits a release build.
var embeddedPluginsHash = sync.OnceValue(func() string {
	sub, err := fs.Sub(plugins, "plugins")
	if err != nil {
		return ""
	}
	sum, err := pluginsTreeHash(sub)
	if err != nil {
		return ""
	}
	return sum
})

func pluginsTreeHash(fsys fs.FS) (string, error) {
	var files []string
	err := fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && slices.Contains(devPluginNames, p) {
			return fs.SkipDir
		}
		if d.Type().IsRegular() {
			files = append(files, p)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	sort.Strings(files)
	h := sha256.New()
	for _, f := range files {
		b, err := fs.ReadFile(fsys, f)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(h, "%s\x00%d\x00", f, len(b))
		h.Write(b)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func startupManifestHash() string {
	s := sha256.Sum256(startupManifestJSON)
	return hex.EncodeToString(s[:])
}

// startupManifest is startup-manifest.json. Paths are "rt:<path>" under the
// runtime root or "pl:<path>" under the plugins directory, URL-encoded the way
// a file: URL spells them (what the hook compares against).
type startupManifest struct {
	Format      int        `json:"format"`
	DSHVersion  string     `json:"dshVersion"`
	PluginsHash string     `json:"pluginsHash"`
	Paths       []string   `json:"paths"`
	Conds       []string   `json:"conds"`
	Files       [][]any    `json:"files"`    // [path index, format]
	Resolves    [][]any    `json:"resolves"` // [parent index, specifier, conds index, target index, format]
	Dedupe      [][]string `json:"dedupe"`   // [name@version, root, root, ...]
}

func parseStartupManifest(b []byte) (*startupManifest, error) {
	var m startupManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	if m.Format != 1 {
		return nil, fmt.Errorf("manifest format %d", m.Format)
	}
	return &m, nil
}

func (m *startupManifest) path(v any) (string, bool) {
	f, ok := v.(float64)
	if !ok || f < 0 || int(f) >= len(m.Paths) {
		return "", false
	}
	return m.Paths[int(f)], true
}

func (m *startupManifest) cond(v any) (string, bool) {
	f, ok := v.(float64)
	if !ok || f < 0 || int(f) >= len(m.Conds) {
		return "", false
	}
	return m.Conds[int(f)], true
}

func formatOf(v any) string {
	s, _ := v.(string)
	return s
}

// packableFormat: what the hook may hand node as source text. "" is a file
// require() loaded with no format decided (node leaves CommonJS-or-ESM to its
// CJS loader, which then decides on the source the hook hands it, as it does
// on the source from disk): .js and .cjs only, never an addon.
func packableFormat(f, p string) bool {
	switch f {
	case "module", "commonjs", "json":
		return true
	case "":
		return strings.HasSuffix(p, ".js") || strings.HasSuffix(p, ".cjs")
	}
	return false
}

// runtimeStamp tells one unpacked runtime tree from another with the same
// version: unpacking writes these files anew, a rename keeps them. "" when
// the tree is not there.
func runtimeStamp(root string) string {
	var b strings.Builder
	for _, rel := range []string{"VERSION", "node_modules/@deepseek-ai/dsh/package.json"} {
		fi, err := os.Stat(filepath.Join(root, filepath.FromSlash(rel)))
		if err != nil {
			return ""
		}
		fmt.Fprintf(&b, "%s:%d:%d;", rel, fi.Size(), fi.ModTime().UnixNano())
	}
	return b.String()
}

// startupPackHeader is the JSON after the fixed part of the file: magic (8),
// format (u32 LE), header length (u32 LE). The body is the index JSON
// (indexLen bytes) and then the module bytes; bodyCrc is its CRC-32 (IEEE,
// node's zlib.crc32), which the hook checks before using anything.
type startupPackHeader struct {
	Manifest string `json:"manifest"`
	DSH      string `json:"dsh"`
	Plugins  string `json:"plugins"`
	Runtime  string `json:"runtime"`
	IndexLen int64  `json:"indexLen"`
	BodyLen  int64  `json:"bodyLen"`
	BodyCrc  uint32 `json:"bodyCrc"`
	Files    int    `json:"files"`
	Resolves int    `json:"resolves"`
	Dedupe   int    `json:"dedupe"`
	// Builder is the revision of the code that built the pack
	// (startupPackBuilder); PlFiles how many plugin modules it holds.
	Builder int `json:"builder,omitempty"`
	PlFiles int `json:"plFiles,omitempty"`
}

// startupPackBuilder is bumped when the build makes a better pack from the
// same inputs, so packs from before are rebuilt (quickly: the runtime part is
// reused). 2: plugin modules kept when the plugins changed since the
// manifest was recorded; packs from 1 (no field) may hold none of them.
const startupPackBuilder = 2

// identity is what a pack was built for; it must equal wantIdentity to be used.
func (h startupPackHeader) identity() string {
	return strings.Join([]string{h.Manifest, h.DSH, h.Plugins, h.Runtime}, "|")
}

func wantStartupPackIdentity(root string) string {
	return strings.Join([]string{startupManifestHash(), readRuntimeVersion(root), embeddedPluginsHash(), runtimeStamp(root)}, "|")
}

// startupPackIndex is the index JSON the hook reads. R: "<parent>\0<spec>\0<conds>"
// → [target, format]; F: path → [offset in the data, length, format]. D: the
// nested copies checked equal to their canonical copy, kept so a rebuild for
// the same runtime tree need not read them again.
type startupPackIndex struct {
	R map[string][2]string `json:"r"`
	F map[string][3]any    `json:"f"`
	D map[string]string    `json:"d"`
}

func readStartupPackHeader(p string) (startupPackHeader, error) {
	f, err := os.Open(p)
	if err != nil {
		return startupPackHeader{}, err
	}
	defer f.Close()
	var fixed [16]byte
	if _, err := io.ReadFull(f, fixed[:]); err != nil {
		return startupPackHeader{}, fmt.Errorf("short pack: %w", err)
	}
	if string(fixed[:8]) != startupPackMagic {
		return startupPackHeader{}, errors.New("not a startup pack")
	}
	if v := binary.LittleEndian.Uint32(fixed[8:12]); v != startupPackFormat {
		return startupPackHeader{}, fmt.Errorf("pack format %d", v)
	}
	n := binary.LittleEndian.Uint32(fixed[12:16])
	if n > 1<<20 {
		return startupPackHeader{}, errors.New("pack header too long")
	}
	hb := make([]byte, n)
	if _, err := io.ReadFull(f, hb); err != nil {
		return startupPackHeader{}, fmt.Errorf("short pack header: %w", err)
	}
	var h startupPackHeader
	if err := json.Unmarshal(hb, &h); err != nil {
		return startupPackHeader{}, err
	}
	fi, err := f.Stat()
	if err != nil {
		return startupPackHeader{}, err
	}
	// The header is outside the body's CRC: every length read from it is
	// checked before anything slices with it (review 2026-11-30: a bad indexLen
	// panicked the background rebuild, and Qiao with it, on every start).
	if h.BodyLen < 0 || h.IndexLen < 0 || h.IndexLen > h.BodyLen {
		return startupPackHeader{}, fmt.Errorf("pack header lengths out of range (index %d, body %d)", h.IndexLen, h.BodyLen)
	}
	if fi.Size() != 16+int64(n)+h.BodyLen {
		return startupPackHeader{}, fmt.Errorf("pack is %d bytes, header says %d", fi.Size(), 16+int64(n)+h.BodyLen)
	}
	return h, nil
}

// readStartupPack reads a whole pack and checks its body, for reusing what an
// older pack holds.
func readStartupPack(p string) (startupPackHeader, *startupPackIndex, []byte, error) {
	h, err := readStartupPackHeader(p)
	if err != nil {
		return h, nil, nil, err
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return h, nil, nil, err
	}
	body := b[int64(len(b))-h.BodyLen:]
	if crc32.ChecksumIEEE(body) != h.BodyCrc {
		return h, nil, nil, errors.New("pack checksum mismatch")
	}
	var idx startupPackIndex
	if err := json.Unmarshal(body[:h.IndexLen], &idx); err != nil {
		return h, nil, nil, err
	}
	return h, &idx, body[h.IndexLen:], nil
}

// packSource reads the runtime tree a pack is built for: the zip being
// installed (no file read back from disk) or the unpacked directory.
// Paths are slash paths relative to the runtime root, decoded.
type packSource interface {
	read(rel string) ([]byte, error)
	isFile(rel string) bool
	isDir(rel string) bool
	// tree lists the files under dir: path below dir → size and, when the
	// source knows it cheaply, CRC-32 (0 when not).
	tree(dir string) (map[string][2]uint64, error)
	// real is rel with the slim runtime's links followed (rtslim): the path
	// node loads a linked package's files from. rel when nothing links it.
	real(rel string) string
}

// A slim runtime's links (rtslim) are followed by every packSource method: a
// linked copy reads as the copy it links to, so the manifest's dedupe groups
// hold and the pack serves the real path node resolves the link to.

type zipPackSource struct {
	files map[string]*zip.File
	dirs  map[string]bool
	links []rtslim.Link
}

func newZipPackSource(r *zip.Reader) *zipPackSource {
	prefix := zipRootPrefix(r.File)
	s := &zipPackSource{files: map[string]*zip.File{}, dirs: map[string]bool{"": true}}
	for _, f := range r.File {
		name, ok := unzipEntryName(f.Name, prefix)
		if !ok || name == "" {
			continue
		}
		name = strings.TrimPrefix(name, "./")
		if f.FileInfo().IsDir() {
			name = strings.TrimSuffix(name, "/")
		} else {
			s.files[name] = f
			name = path.Dir(name)
		}
		for name != "." && name != "" && !s.dirs[name] {
			s.dirs[name] = true
			name = path.Dir(name)
		}
	}
	// A manifest that does not parse fails the install before this runs.
	if f, ok := s.files[rtslim.ManifestName]; ok {
		if b, err := readZipEntry(f); err == nil {
			s.links, _ = rtslim.ParseManifest(b)
		}
	}
	return s
}

func readZipEntry(f *zip.File) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

func (s *zipPackSource) real(rel string) string { return rtslim.Resolve(s.links, rel) }

func (s *zipPackSource) read(rel string) ([]byte, error) {
	f, ok := s.files[s.real(rel)]
	if !ok {
		return nil, fs.ErrNotExist
	}
	return readZipEntry(f)
}

func (s *zipPackSource) isFile(rel string) bool { _, ok := s.files[s.real(rel)]; return ok }
func (s *zipPackSource) isDir(rel string) bool  { return s.dirs[s.real(rel)] }

func (s *zipPackSource) tree(dir string) (map[string][2]uint64, error) {
	dir = s.real(dir)
	out := map[string][2]uint64{}
	for name, f := range s.files {
		if rest, ok := strings.CutPrefix(name, dir+"/"); ok {
			out[rest] = [2]uint64{f.UncompressedSize64, uint64(f.CRC32)}
		}
	}
	return out, nil
}

type dirPackSource struct {
	root  string
	links []rtslim.Link
}

// newDirPackSource is the unpacked runtime at root, with its links.
func newDirPackSource(root string) dirPackSource {
	links, _, _ := readRuntimeLinks(root)
	return dirPackSource{root: root, links: links}
}

func (s dirPackSource) real(rel string) string { return rtslim.Resolve(s.links, rel) }

func (s dirPackSource) abs(rel string) string {
	return filepath.Join(s.root, filepath.FromSlash(s.real(rel)))
}

func (s dirPackSource) read(rel string) ([]byte, error) { return os.ReadFile(s.abs(rel)) }

func (s dirPackSource) isFile(rel string) bool {
	fi, err := os.Stat(s.abs(rel))
	return err == nil && fi.Mode().IsRegular()
}

func (s dirPackSource) isDir(rel string) bool {
	fi, err := os.Stat(s.abs(rel))
	return err == nil && fi.IsDir()
}

func (s dirPackSource) tree(dir string) (map[string][2]uint64, error) {
	out := map[string][2]uint64{}
	base := s.abs(dir)
	err := filepath.WalkDir(base, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("%s is not a regular file", p)
		}
		fi, err := d.Info()
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(base, p)
		if err != nil {
			return err
		}
		out[filepath.ToSlash(rel)] = [2]uint64{uint64(fi.Size()), 0}
		return nil
	})
	return out, err
}

// pluginPackSource is the embedded plugins: what writePlugins puts on disk.
type pluginPackSource struct{ fsys fs.FS }

func (s pluginPackSource) read(rel string) ([]byte, error) { return fs.ReadFile(s.fsys, rel) }

func (s pluginPackSource) isFile(rel string) bool {
	fi, err := fs.Stat(s.fsys, rel)
	return err == nil && fi.Mode().IsRegular()
}

func (s pluginPackSource) isDir(rel string) bool {
	if rel == "" {
		return true
	}
	fi, err := fs.Stat(s.fsys, rel)
	return err == nil && fi.IsDir()
}

func (s pluginPackSource) real(rel string) string { return rel }

func (s pluginPackSource) tree(string) (map[string][2]uint64, error) {
	return nil, errors.New("not used for plugins")
}

// startupPackInput is everything one build needs.
type startupPackInput struct {
	manifest   *startupManifest
	manifestID string
	rt         packSource
	rtVersion  string
	rtStamp    string
	pl         packSource
	plHash     string // the hash of pl; the manifest's pl: entries are used only when it matches
	// From an older pack for the same runtime tree: module bytes by path and
	// the nested copies already checked.
	oldFiles  map[string][]byte
	oldDedupe map[string]string
}

type startupPackStats struct {
	files, resolves, dedupe, dropped int
	bytes                            int64
	plFiles                          int
	// plLoose: the plugins are not the ones the manifest was recorded with;
	// their entries were checked one by one.
	plLoose bool
}

// plLooseFile: a plugin module the manifest recorded is still one to serve
// from the embedded plugins: it is there, and node would load it in the
// format recorded (decided by its extension and nearest package.json, as
// node does). Its bytes are this build's, whatever they were at recording.
func plLooseFile(src packSource, rel, format string) bool {
	if !src.isFile(rel) {
		return false
	}
	want := ""
	switch path.Ext(rel) {
	case ".mjs":
		want = "module"
	case ".cjs":
		want = "commonjs"
	case ".json":
		want = "json"
	case ".js":
		want = "commonjs"
		for dir := path.Dir(rel); ; dir = path.Dir(dir) {
			pj := path.Join(dir, "package.json")
			if dir == "." {
				pj = "package.json"
			}
			if b, err := src.read(pj); err == nil {
				var pkg struct {
					Type string `json:"type"`
				}
				if json.Unmarshal(b, &pkg) != nil {
					return false
				}
				if pkg.Type == "module" {
					want = "module"
				}
				break
			}
			if dir == "." {
				break
			}
		}
	default:
		return false
	}
	return format == want
}

// plLooseResolve: a resolve between two plugin modules still holds when it is
// a plain relative ESM import (no query, fragment or escapes), which node
// resolves by the path alone: the target is the specifier joined to the
// importing file's folder. Bare and other specifiers are left to node.
func plLooseResolve(parentRel, spec, targetRel string) bool {
	if !strings.HasPrefix(spec, "./") && !strings.HasPrefix(spec, "../") {
		return false
	}
	if strings.ContainsAny(spec, "?#%\\") {
		return false
	}
	return path.Join(path.Dir(parentRel), spec) == targetRel
}

// splitPackPath splits "rt:a/b%20c.js" into the namespace and the decoded path.
func splitPackPath(p string) (ns, rel string, ok bool) {
	ns, enc, found := strings.Cut(p, ":")
	if !found || (ns != "rt" && ns != "pl") {
		return "", "", false
	}
	rel, err := url.PathUnescape(enc)
	if err != nil || rel == "" || strings.HasPrefix(rel, "/") || strings.Contains("/"+rel+"/", "/../") {
		return "", "", false
	}
	return ns, rel, true
}

// packageRootOf is the last node_modules/<name> (scoped names too) a path is in.
func packageRootOf(p string) (string, bool) {
	i := strings.LastIndex(p, "node_modules/")
	if i < 0 {
		return "", false
	}
	rest := strings.SplitN(p[i+len("node_modules/"):], "/", 3)
	name := rest[0]
	if strings.HasPrefix(name, "@") && len(rest) > 1 {
		name += "/" + rest[1]
	}
	if name == "" || name == "@" {
		return "", false
	}
	return p[:i] + "node_modules/" + name, true
}

// bareName is the package a bare specifier names, "" for relative, absolute,
// URL and #imports specifiers.
func bareName(spec string) string {
	if spec == "" || strings.HasPrefix(spec, ".") || strings.HasPrefix(spec, "/") || strings.HasPrefix(spec, "#") || strings.HasPrefix(spec, `\`) || strings.Contains(spec, ":") {
		return ""
	}
	parts := strings.SplitN(spec, "/", 3)
	if strings.HasPrefix(spec, "@") {
		if len(parts) < 2 {
			return ""
		}
		return parts[0] + "/" + parts[1]
	}
	return parts[0]
}

// bareLookupAgrees replays node's node_modules lookup for a bare specifier on
// this tree: the first <dir>/node_modules/<name> going up from the importing
// file must be the package the manifest's target is in. The manifest is
// recorded on a Mac; a Windows tree can be laid out a little differently
// (platform packages), and a resolve that would land elsewhere here is
// dropped rather than served.
func bareLookupAgrees(src packSource, parent, target, name string) bool {
	dir := path.Dir(parent)
	for {
		cand := "node_modules/" + name
		if dir != "." && dir != "" {
			cand = dir + "/" + cand
		}
		if src.isDir(cand) {
			return strings.HasPrefix(target, cand+"/")
		}
		if dir == "." || dir == "" {
			return false
		}
		dir = path.Dir(dir)
	}
}

// buildStartupPack writes the pack for in to w.
func buildStartupPack(in startupPackInput, w io.Writer) (startupPackStats, error) {
	var st startupPackStats
	m := in.manifest
	if m.DSHVersion != in.rtVersion {
		return st, fmt.Errorf("the manifest is for dsh %s, the runtime is %s", m.DSHVersion, in.rtVersion)
	}
	// The plugins the manifest was recorded with are this build's: its pl:
	// entries are taken as they are. Otherwise (plugins changed after the
	// last recording, as on a test branch: 2026-12-01 a first install got
	// 1,420 of 1,700 modules, every plugin module missing, and the pack was
	// still stamped for these plugins) each pl: entry is checked against the
	// embedded plugins and kept only when it still holds (plLooseFile,
	// plLooseResolve); anything else loads from disk.
	plExact := in.plHash != "" && m.PluginsHash == in.plHash
	st.plLoose = !plExact && in.pl != nil
	srcOf := func(ns string) packSource {
		if ns == "rt" {
			return in.rt
		}
		return in.pl
	}

	// Which files the manifest loads, by package root: what a nested copy must
	// match byte for byte.
	loadedUnder := map[string][]string{}
	for _, f := range m.Files {
		if len(f) < 1 {
			continue
		}
		p, ok := m.path(f[0])
		if !ok {
			continue
		}
		if root, ok := packageRootOf(p); ok {
			loadedUnder[root] = append(loadedUnder[root], p)
		}
	}
	remap := verifyDedupe(in, loadedUnder)
	mapped := func(p string) string {
		root, ok := packageRootOf(p)
		if !ok {
			return p
		}
		if canon, ok := remap[root]; ok {
			return canon + p[len(root):]
		}
		return p
	}

	idx := startupPackIndex{R: map[string][2]string{}, F: map[string][3]any{}, D: remap}
	var data bytes.Buffer
	for _, f := range m.Files {
		if len(f) < 2 {
			continue
		}
		p, ok := m.path(f[0])
		format := formatOf(f[1])
		if !ok || !packableFormat(format, p) {
			continue
		}
		p = mapped(p)
		if _, done := idx.F[p]; done {
			continue
		}
		ns, rel, ok := splitPackPath(p)
		src := srcOf(ns)
		if !ok || src == nil {
			continue
		}
		if ns == "pl" && !plExact && !plLooseFile(src, rel, format) {
			st.dropped++
			continue
		}
		b, ok := in.oldFiles[p]
		if !ok {
			var err error
			b, err = src.read(rel)
			if err != nil {
				// Not on this platform's runtime: it loads from disk, if at all.
				st.dropped++
				continue
			}
		}
		idx.F[p] = [3]any{data.Len(), len(b), format}
		data.Write(b)
		if ns == "pl" {
			st.plFiles++
		}
	}

	conflicted := map[string]bool{}
	for _, r := range m.Resolves {
		if len(r) < 5 {
			continue
		}
		parent, ok1 := m.path(r[0])
		spec, _ := r[1].(string)
		conds, ok2 := m.cond(r[2])
		target, ok3 := m.path(r[3])
		if !ok1 || !ok2 || !ok3 || spec == "" {
			continue
		}
		pns, prel, okP := splitPackPath(parent)
		tns, trel, okT := splitPackPath(target)
		if !okP || !okT || srcOf(pns) == nil || srcOf(tns) == nil {
			continue
		}
		if (pns == "pl" || tns == "pl") && !plExact {
			// The resolve hands node the recorded format (and short-circuits):
			// kept only with its target packed in that same format, or node
			// would read the file from disk with a format it no longer has.
			e, kept := idx.F[mapped(target)]
			if !(pns == "pl" && tns == "pl" && plLooseResolve(prel, spec, trel) && kept && e[2] == formatOf(r[4])) {
				st.dropped++
				continue
			}
		}
		if !srcOf(tns).isFile(trel) {
			st.dropped++
			continue
		}
		if name := bareName(spec); name != "" {
			if pns != tns || !bareLookupAgrees(srcOf(pns), prel, trel, name) {
				st.dropped++
				continue
			}
		}
		key := mapped(parent) + "\x00" + spec + "\x00" + conds
		val := [2]string{mapped(target), formatOf(r[4])}
		if old, seen := idx.R[key]; seen && old != val {
			conflicted[key] = true
		}
		idx.R[key] = val
	}
	for k := range conflicted {
		delete(idx.R, k)
	}

	ib, err := json.Marshal(idx)
	if err != nil {
		return st, err
	}
	crc := crc32.NewIEEE()
	crc.Write(ib)
	crc.Write(data.Bytes())
	h := startupPackHeader{
		Manifest: in.manifestID,
		DSH:      in.rtVersion,
		Plugins:  in.plHash,
		Runtime:  in.rtStamp,
		IndexLen: int64(len(ib)),
		BodyLen:  int64(len(ib) + data.Len()),
		BodyCrc:  crc.Sum32(),
		Files:    len(idx.F),
		Resolves: len(idx.R),
		Dedupe:   len(remap),
		Builder:  startupPackBuilder,
		PlFiles:  st.plFiles,
	}
	hb, err := json.Marshal(h)
	if err != nil {
		return st, err
	}
	var fixed [16]byte
	copy(fixed[:8], startupPackMagic)
	binary.LittleEndian.PutUint32(fixed[8:12], startupPackFormat)
	binary.LittleEndian.PutUint32(fixed[12:16], uint32(len(hb)))
	for _, part := range [][]byte{fixed[:], hb, ib, data.Bytes()} {
		if _, err := w.Write(part); err != nil {
			return st, err
		}
	}
	st.files, st.resolves, st.dedupe, st.bytes = len(idx.F), len(idx.R), len(remap), int64(16+len(hb)+len(ib)+data.Len())
	return st, nil
}

// verifyDedupe returns nested copy root → canonical root for the manifest's
// groups that hold here: the same file names and sizes (and CRC-32 where the
// zip has it) under both, and the same SHA-256 for every file the manifest
// loads from the copy. Anything else is served from its own copy.
func verifyDedupe(in startupPackInput, loadedUnder map[string][]string) map[string]string {
	out := map[string]string{}
	for _, g := range in.manifest.Dedupe {
		if len(g) < 3 {
			continue
		}
		var roots []string
		for _, r := range g[1:] {
			ns, rel, ok := splitPackPath(r)
			if ok && ns == "rt" && in.rt.isFile(rel+"/package.json") {
				roots = append(roots, r)
			}
		}
		if len(roots) < 2 {
			continue
		}
		canon := roots[0]
		_, canonRel, _ := splitPackPath(canon)
		dups := roots[1:]
		// In a slim runtime the first copy may itself be a link: serve the
		// copy it links to, the path node loads from, so a module the pack
		// does not hold is still the same module as the one it does.
		if real := in.rt.real(canonRel); real != canonRel && plainPackPath(real) {
			canon, canonRel, dups = "rt:"+real, real, roots
		}
		var canonTree map[string][2]uint64
		canonHash := map[string][32]byte{}
		for _, dup := range dups {
			if dup == canon {
				continue
			}
			if in.oldDedupe[dup] == canon {
				out[dup] = canon
				continue
			}
			if canonTree == nil {
				t, err := in.rt.tree(canonRel)
				if err != nil {
					break
				}
				canonTree = t
			}
			_, dupRel, _ := splitPackPath(dup)
			if sameDedupeCopy(in.rt, canonRel, dupRel, canonTree, canonHash, loadedUnder[dup], dup) {
				out[dup] = canon
			}
		}
	}
	return out
}

// plainPackPath is a path that is its own pack spelling: package names only
// (no character the manifest would have escaped).
func plainPackPath(p string) bool {
	for _, c := range p {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("@._/-", c)) {
			return false
		}
	}
	return p != ""
}

func sameDedupeCopy(src packSource, canonRel, dupRel string, canonTree map[string][2]uint64, canonHash map[string][32]byte, loaded []string, dupRoot string) bool {
	t, err := src.tree(dupRel)
	if err != nil || len(t) != len(canonTree) {
		return false
	}
	for k, v := range t {
		if c, ok := canonTree[k]; !ok || c != v {
			return false
		}
	}
	for _, p := range loaded {
		_, rel, ok := splitPackPath(p)
		if !ok {
			return false
		}
		below := strings.TrimPrefix(rel, dupRel+"/")
		ch, ok := canonHash[below]
		if !ok {
			b, err := src.read(canonRel + "/" + below)
			if err != nil {
				return false
			}
			ch = sha256.Sum256(b)
			canonHash[below] = ch
		}
		b, err := src.read(rel)
		if err != nil || sha256.Sum256(b) != ch {
			return false
		}
	}
	return true
}

// startupPackEnabled is off in this package's tests (TestMain) unless a test
// turns it on with its own directories: a test launching a fake runtime must
// not build or replace the pack in the machine's real Qiao directory.
var startupPackEnabled = true

// startupPackMu keeps builds (an install's and a background one) apart.
var startupPackMu sync.Mutex

// writeStartupPack builds into startup.pack.tmp and renames it over the pack,
// unless the runtime tree changed meanwhile (stillFor).
func writeStartupPack(in startupPackInput, stillFor func() bool) (startupPackStats, error) {
	dst := startupPackPath()
	tmp := dst + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return startupPackStats{}, err
	}
	st, err := buildStartupPack(in, f)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil && stillFor != nil && !stillFor() {
		err = errors.New("the runtime changed while the pack was built")
	}
	if err != nil {
		_ = os.Remove(tmp)
		return st, err
	}
	if err := os.Rename(tmp, dst); err != nil {
		// Windows: an old pack still open (by an earlier dsh's hook) cannot be
		// replaced; it is invalid anyway, so out of the way with it.
		_ = os.Remove(dst)
		if err := os.Rename(tmp, dst); err != nil {
			_ = os.Remove(tmp)
			return st, err
		}
	}
	return st, nil
}

func pluginsPackSource() (pluginPackSource, error) {
	sub, err := fs.Sub(plugins, "plugins")
	return pluginPackSource{sub}, err
}

// buildStartupPackFromZip builds the pack while a runtime is installed, from
// the zip's bytes (security software scans what is unpacked; reading the zip
// does not open those files again). dest is the unpacked tree, in place.
func buildStartupPackFromZip(zipPath, dest string) {
	if !startupPackEnabled {
		return
	}
	began := time.Now()
	startupPackMu.Lock()
	defer startupPackMu.Unlock()
	err := func() error {
		m, err := parseStartupManifest(startupManifestJSON)
		if err != nil {
			return err
		}
		ver := readRuntimeVersion(dest)
		if ver != m.DSHVersion {
			return fmt.Errorf("the manifest is for dsh %s, the runtime is %s", m.DSHVersion, ver)
		}
		r, err := zip.OpenReader(zipPath)
		if err != nil {
			return err
		}
		defer r.Close()
		pl, err := pluginsPackSource()
		if err != nil {
			return err
		}
		stamp := runtimeStamp(dest)
		rt := newZipPackSource(&r.Reader)
		st, err := writeStartupPack(startupPackInput{
			manifest: m, manifestID: startupManifestHash(),
			rt: rt, rtVersion: ver, rtStamp: stamp,
			pl: pl, plHash: embeddedPluginsHash(),
		}, func() bool { return runtimeStamp(dest) == stamp })
		if err != nil {
			return err
		}
		logStartupPackBuilt("from the runtime zip", st, began)
		return nil
	}()
	if err != nil {
		log.Printf("startup pack: not built from the runtime zip: %v", err)
	}
}

func logStartupPackBuilt(how string, st startupPackStats, began time.Time) {
	log.Printf("startup pack: built %s in %s: %d modules (%d of the plugins), %d resolves, %d nested copies served once, %d skipped, %.1f MB",
		how, time.Since(began).Round(time.Millisecond), st.files, st.plFiles, st.resolves, st.dedupe, st.dropped, float64(st.bytes)/(1<<20))
	if st.plLoose {
		log.Printf("startup pack: the plugins differ from the ones startup-manifest.json was recorded with (re-record it for the release); plugin modules were checked one by one")
	}
}

// buildStartupPackFromDir rebuilds the pack for the runtime at root from its
// files, reusing what a pack for the same tree already holds (after a client
// update only the plugins changed, so the runtime's files are not read again).
func buildStartupPackFromDir(root string) error {
	began := time.Now()
	startupPackMu.Lock()
	defer startupPackMu.Unlock()
	switch err := startupPackUsable(root); {
	case err == nil:
		return nil
	case errors.Is(err, errStartupPackBad):
		// The same inputs would build the same pack.
		return err
	}
	m, err := parseStartupManifest(startupManifestJSON)
	if err != nil {
		return err
	}
	ver := readRuntimeVersion(root)
	if ver != m.DSHVersion {
		return fmt.Errorf("the manifest is for dsh %s, the runtime is %s", m.DSHVersion, ver)
	}
	pl, err := pluginsPackSource()
	if err != nil {
		return err
	}
	stamp := runtimeStamp(root)
	if stamp == "" {
		return errors.New("no runtime stamp")
	}
	in := startupPackInput{
		manifest: m, manifestID: startupManifestHash(),
		rt: newDirPackSource(root), rtVersion: ver, rtStamp: stamp,
		pl: pl, plHash: embeddedPluginsHash(),
	}
	how := "from the runtime's files"
	if h, idx, data, err := readStartupPack(startupPackPath()); err == nil && h.DSH == ver && h.Runtime == stamp {
		in.oldFiles = map[string][]byte{}
		for p, e := range idx.F {
			if !strings.HasPrefix(p, "rt:") {
				continue
			}
			off, ok1 := e[0].(float64)
			n, ok2 := e[1].(float64)
			if ok1 && ok2 && off >= 0 && n >= 0 && int(off+n) <= len(data) {
				in.oldFiles[p] = data[int(off):int(off+n)]
			}
		}
		in.oldDedupe = idx.D
		how = "reusing the last pack's runtime part"
	}
	st, err := writeStartupPack(in, func() bool { return runtimeStamp(root) == stamp })
	if err != nil {
		return err
	}
	logStartupPackBuilt(how, st, began)
	return nil
}

// startupPackUsable says why the pack cannot be used with the runtime at
// root, nil when it can: built from this client's manifest and plugins for
// this very runtime tree, whole (the hook checks the body's CRC itself), and
// not marked bad.
func startupPackUsable(root string) error {
	h, err := readStartupPackHeader(startupPackPath())
	if err != nil {
		return err
	}
	want := wantStartupPackIdentity(root)
	if h.identity() != want {
		return errors.New("built for another runtime, plugins or manifest")
	}
	if startupPackMarkedBad(want) {
		return errStartupPackBad
	}
	if h.Builder < startupPackBuilder {
		return errors.New("built by an older Qiao (it may lack the plugin modules)")
	}
	return nil
}

var errStartupPackBad = errors.New("dsh did not come up with this pack before")

func startupPackMarkedBad(identity string) bool {
	b, err := os.ReadFile(startupPackBadPath())
	return err == nil && strings.TrimSpace(string(b)) == startupPackBadKey(identity)
}

// startupPackBadKey is what a bad mark holds: the identity and the builder
// revision, so a pack marked bad is tried again once a newer builder makes a
// different pack from the same inputs.
func startupPackBadKey(identity string) string {
	return fmt.Sprintf("%s|builder=%d", identity, startupPackBuilder)
}

// startupPackBuilding: one background build at a time.
var startupPackBuilding atomic.Bool

// buildStartupPackFn is the build startStartupPackBuild runs (tests swap it).
var buildStartupPackFn = buildStartupPackFromDir

func rebuildStartupPackInBackground(root string) {
	startStartupPackBuild(root)
}

// startStartupPackBuild starts a build off the calling goroutine and returns
// a channel that gets its outcome once; ok is false when a build is already
// running (nothing is started then).
func startStartupPackBuild(root string) (done <-chan error, ok bool) {
	if !startupPackBuilding.CompareAndSwap(false, true) {
		return nil, false
	}
	ch := make(chan error, 1)
	go func() {
		var err error
		defer func() {
			// Whatever is wrong with an old pack on disk must not take Qiao
			// down: a panic here, off the main goroutine, would end the process.
			if r := recover(); r != nil {
				err = fmt.Errorf("build failed: %v", r)
			}
			if err != nil {
				log.Printf("startup pack: not built: %v", err)
			}
			startupPackBuilding.Store(false)
			ch <- err
		}()
		err = buildStartupPackFn(root)
	}()
	return ch, true
}

// startupPackWaitCap is how long a start waits for a quick rebuild
// (startupPackQuickRebuild) before it goes on without the pack; the build
// carries on in the background for the next start.
var startupPackWaitCap = 5 * time.Second

// startupPackQuickRebuild says whether the pack on disk can be rebuilt for
// the runtime at root without reading the runtime's files: it was built for
// this very runtime tree, so only the plugins or the manifest changed (a
// client update) and the rebuild takes its runtime part from it — 866 ms on
// a Windows machine where the start without the pack took 48 s instead of
// 6. A pack for another runtime tree, or none, means a full rebuild that
// reads every module from disk: that stays in the background.
func startupPackQuickRebuild(root string) bool {
	h, err := readStartupPackHeader(startupPackPath())
	if err != nil {
		return false
	}
	stamp := runtimeStamp(root)
	if stamp == "" || h.Runtime != stamp {
		return false
	}
	ver := readRuntimeVersion(root)
	if ver == "" || h.DSH != ver {
		return false
	}
	m, err := parseStartupManifest(startupManifestJSON)
	if err != nil || m.DSHVersion != ver {
		return false
	}
	// A pack for these same inputs was already marked bad: building it again
	// before the start would only delay a start that goes without it.
	return !startupPackMarkedBad(wantStartupPackIdentity(root))
}

// startupPackDecision is what withStartupPack does about a pack that cannot
// be used as it is.
type startupPackDecision int

const (
	packSkip       startupPackDecision = iota // marked bad: start without, build nothing
	packBuildFirst                            // quick rebuild, waited for up to startupPackWaitCap
	packBuildLater                            // start without, build in the background
)

func decideStartupPack(usable error, quick bool) startupPackDecision {
	switch {
	case errors.Is(usable, errStartupPackBad):
		return packSkip
	case quick:
		return packBuildFirst
	default:
		return packBuildLater
	}
}

// rebuildStartupPackBeforeStart runs the quick rebuild and waits for it up to
// startupPackWaitCap. True when a pack usable for root is there afterwards;
// false leaves the start to go on without it (a build past the cap keeps
// going in the background).
func rebuildStartupPackBeforeStart(ctx context.Context, root string) bool {
	began := time.Now()
	done, ok := startStartupPackBuild(root)
	if !ok {
		log.Printf("startup pack: not used this start (a build is already running in the background)")
		return false
	}
	timer := time.NewTimer(startupPackWaitCap)
	defer timer.Stop()
	select {
	case err := <-done:
		if err != nil {
			log.Printf("startup pack: not used this start (rebuild failed: %v)", err)
			return false
		}
		if err := startupPackUsable(root); err != nil {
			log.Printf("startup pack: not used this start (rebuilt, but %v)", err)
			return false
		}
		log.Printf("startup pack: rebuilt before dsh's start in %s", fmtStepDuration(time.Since(began)))
		return true
	case <-timer.C:
		log.Printf("startup pack: not used this start (rebuild not done in %s); it goes on in the background", startupPackWaitCap)
		return false
	case <-ctx.Done():
		// Qiao is quitting or signing out: no start to wait for. The build
		// goes on (its result is checked again at the next start).
		return false
	}
}

// withStartupPack puts `--import <hook>` in front of dsh's bin.js when a
// usable pack is there, and returns the variables that tell the hook where it
// and the two roots are. Never through NODE_OPTIONS: dsh's own node children
// would inherit that. No pack, or one for something else: dsh starts as
// before and a new pack is built in the background for the next start.
func withStartupPack(ctx context.Context, argv []string, src resolvedDSH) ([]string, []string, string) {
	if !startupPackEnabled || (src.Kind != sourceCache && src.Kind != sourceBundled) {
		return argv, nil, ""
	}
	root := src.Path
	if root == "" || len(argv) < 2 || argv[1] != dshBinJS(root) {
		return argv, nil, ""
	}
	hook := startupHookPath()
	if b, err := os.ReadFile(hook); err != nil || !bytes.Equal(b, startupHookJS) {
		return argv, nil, ""
	}
	// The pack holds this build's plugins; a directory writePlugins could not
	// replace this start (files held on Windows) holds another build's.
	if !pluginsDirCurrent() {
		log.Printf("startup pack: not used: the plugins directory is not this build's")
		return argv, nil, ""
	}
	if err := startupPackUsable(root); err != nil {
		switch decideStartupPack(err, !errors.Is(err, errStartupPackBad) && startupPackQuickRebuild(root)) {
		case packSkip:
			log.Printf("startup pack: not used: %v", err)
			return argv, nil, ""
		case packBuildFirst:
			// Only the plugins or the manifest changed (a client update):
			// the rebuild reuses the runtime part, so the start waits for it.
			if !rebuildStartupPackBeforeStart(ctx, root) {
				return argv, nil, ""
			}
		default:
			log.Printf("startup pack: not used this start (%v); building one in the background", err)
			rebuildStartupPackInBackground(root)
			return argv, nil, ""
		}
	}
	out := append([]string{argv[0], "--import", fileURLOf(hook)}, argv[1:]...)
	env := []string{
		"QIAO_STARTUP_PACK=" + startupPackPath(),
		"QIAO_STARTUP_RT=" + root,
		"QIAO_STARTUP_PL=" + pluginsDir(),
	}
	return out, env, wantStartupPackIdentity(root)
}

// fileURLOf spells an absolute path as a file: URL, the one form --import
// takes on every platform (C:\… would read as a URL scheme "c:"); spaces,
// Chinese and the like are percent-encoded.
func fileURLOf(p string) string {
	p = filepath.ToSlash(p)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p // C:/… → /C:/…
	}
	return (&url.URL{Scheme: "file", Path: p}).String()
}

// markStartupPackBad records that dsh did not come up with the pack built for
// identity while it did without: it is not used, nor rebuilt the same, again.
// A new client (manifest, plugins) or runtime makes a new identity.
func markStartupPackBad(identity string) {
	if err := os.WriteFile(startupPackBadPath(), []byte(startupPackBadKey(identity)+"\n"), 0o644); err != nil {
		log.Printf("startup pack: cannot mark the pack bad: %v", err)
	}
}

// startupPackLogLine: the hook's own lines ("[qiao-log] qiao-startup-pack: …",
// which dshLogForwarder keeps for qiao.log by their [qiao-log] prefix).
func startupPackLogLine(line string) bool {
	return strings.Contains(line, "qiao-startup-pack:")
}
