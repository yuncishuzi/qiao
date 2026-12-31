// slim-runtime turns a published dsh runtime zip into the slim one clients
// download first (internal/rtslim): without files dsh never loads, and with
// nested identical package copies replaced by a link manifest. The output is
// checked the way a client checks it before it is written out for good.
//
//	go run -mod=mod ./cmd/slim-runtime dsh-runtime-windows-amd64.zip dsh-runtime-windows-amd64-slim.zip
package main

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"qiao/internal/rtslim"
)

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: slim-runtime <runtime.zip> <slim.zip>")
		os.Exit(2)
	}
	if err := run(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, "slim-runtime:", err)
		os.Exit(1)
	}
}

func run(in, out string) error {
	r, err := zip.OpenReader(in)
	if err != nil {
		return err
	}
	defer r.Close()
	tmp := out + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	st, err := rtslim.Slim(&r.Reader, f)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = check(tmp, &r.Reader)
	}
	if err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, out); err != nil {
		return err
	}
	inSize, outSize := fileSize(in), fileSize(out)
	fmt.Printf("%s → %s\n", filepath.Base(in), filepath.Base(out))
	fmt.Printf("  files %d → %d (pruned %d, %d in %d linked copies)\n", st.FilesBefore, st.FilesAfter, st.Pruned, st.Deduped, st.Links)
	fmt.Printf("  unpacked %.1f MB → %.1f MB, zip %.1f MB → %.1f MB\n", mb(st.BytesBefore), mb(st.BytesAfter), mb(inSize), mb(outSize))
	for _, g := range st.Groups {
		fmt.Printf("  linked: %s\n", g)
	}
	return nil
}

// check reads the slim zip back: the manifest parses and fits, every kept
// file is the original's bytes (CRC), VERSION is the same; and nothing was
// lost: every file of the original is in the slim zip, or Droppable, or under
// a link whose target holds the same path with the same bytes.
func check(slim string, orig *zip.Reader) error {
	r, err := zip.OpenReader(slim)
	if err != nil {
		return err
	}
	defer r.Close()
	byName := map[string]*zip.File{}
	for _, f := range orig.File {
		byName[f.Name] = f
	}
	names := map[string]bool{}
	var links []rtslim.Link
	for _, f := range r.File {
		name := strings.TrimSuffix(f.Name, "/")
		names[name] = true
		for d := filepath.ToSlash(filepath.Dir(name)); d != "."; d = filepath.ToSlash(filepath.Dir(d)) {
			names[d] = true
		}
		if name == rtslim.ManifestName {
			b, err := readAll(f)
			if err != nil {
				return err
			}
			if links, err = rtslim.ParseManifest(b); err != nil {
				return err
			}
			continue
		}
		o := byName[f.Name]
		if o == nil || o.CRC32 != f.CRC32 || o.UncompressedSize64 != f.UncompressedSize64 {
			return fmt.Errorf("%s differs from the original", f.Name)
		}
		if !f.FileInfo().IsDir() {
			if _, err := readAll(f); err != nil {
				return fmt.Errorf("%s: %w", f.Name, err)
			}
		}
	}
	if !names["VERSION"] {
		return fmt.Errorf("no VERSION")
	}
	if err := rtslim.CheckAgainst(links, names); err != nil {
		return err
	}
	return checkNothingLost(orig, names, links)
}

func checkNothingLost(orig *zip.Reader, slimNames map[string]bool, links []rtslim.Link) error {
	files := map[string]*zip.File{}
	var all []string
	for _, f := range orig.File {
		if f.FileInfo().IsDir() {
			continue
		}
		name := strings.TrimPrefix(f.Name, "./")
		files[name] = f
		all = append(all, name)
	}
	plugins := rtslim.PluginPackages(all, func(name string) ([]byte, error) { return readAll(files[name]) })
	sums := map[string][32]byte{}
	sum := func(name string) ([32]byte, error) {
		if s, ok := sums[name]; ok {
			return s, nil
		}
		b, err := readAll(files[name])
		if err != nil {
			return [32]byte{}, err
		}
		s := sha256.Sum256(b)
		sums[name] = s
		return s, nil
	}
	for _, name := range all {
		if slimNames[name] {
			continue
		}
		if real := rtslim.Resolve(links, name); real != name {
			o, t := files[name], files[real]
			// The target file itself is checked on its own turn (kept
			// or Droppable).
			if t == nil || o.UncompressedSize64 != t.UncompressedSize64 || o.CRC32 != t.CRC32 || o.Mode() != t.Mode() {
				return fmt.Errorf("%s is linked to %s, which differs or is missing", name, real)
			}
			a, err := sum(name)
			if err != nil {
				return err
			}
			b, err := sum(real)
			if err != nil {
				return err
			}
			if a != b {
				return fmt.Errorf("%s is linked to %s, whose bytes differ", name, real)
			}
			continue
		}
		if rtslim.Droppable(name, plugins[rtslim.PackageRoot(name)]) {
			continue
		}
		return fmt.Errorf("%s is missing from the slim zip", name)
	}
	return nil
}

func readAll(f *zip.File) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

func fileSize(p string) int64 {
	fi, err := os.Stat(p)
	if err != nil {
		return 0
	}
	return fi.Size()
}

func mb(n int64) float64 { return float64(n) / (1 << 20) }
