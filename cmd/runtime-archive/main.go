// runtime-archive turns a runtime or component zip into the tar clients unpack
// since 2026-12-14 (internal/app/archive_zst.go), written to stdout for zstd:
//
//	go run -mod=mod ./cmd/runtime-archive dsh-runtime-darwin-arm64.zip | zstd -19 --long=27 -T0 -o dsh-runtime-darwin-arm64.tar.zst
//
// The tar is reproducible: members in name order, a fixed time, no owner, no
// extended attributes, so the same zip always gives the same bytes (the
// publish scripts refuse to replace a published file with different bytes).
// Members sit at the archive root: a single directory wrapping the whole zip
// is dropped, as the client does for a zip. Only files and directories: a
// symlink in the zip (dsh-go's runtime zips carry node_modules/.bin links)
// becomes a regular file holding the link's target, which is what the client
// has always made of it when unzipping, so the unpacked tree stays the same.
package main

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"time"
)

// mtime is every member's time: 2026-01-01, not the zip's.
var mtime = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: runtime-archive <in.zip>   (tar on stdout)")
		os.Exit(2)
	}
	w := bufio.NewWriterSize(os.Stdout, 1<<20)
	if err := run(os.Args[1], w); err != nil {
		fmt.Fprintln(os.Stderr, "runtime-archive:", err)
		os.Exit(1)
	}
	if err := w.Flush(); err != nil {
		fmt.Fprintln(os.Stderr, "runtime-archive:", err)
		os.Exit(1)
	}
}

// rootPrefix is the single directory wrapping every entry, "" when there is
// none or it is the runtime itself (node, VERSION, node_modules at the top),
// the same rule as the client's zipRootPrefix.
func rootPrefix(files []*zip.File) string {
	top := ""
	for _, f := range files {
		name := strings.TrimPrefix(f.Name, "./")
		first := strings.SplitN(name, "/", 2)[0]
		if first == "" {
			continue
		}
		if top == "" {
			top = first
		} else if first != top {
			return ""
		}
	}
	if top == "" {
		return ""
	}
	for _, keep := range []string{"node", "node.exe", "VERSION", "node_modules"} {
		if top == keep {
			return ""
		}
	}
	return top + "/"
}

func run(in string, out io.Writer) error {
	r, err := zip.OpenReader(in)
	if err != nil {
		return err
	}
	defer r.Close()
	prefix := rootPrefix(r.File)
	type member struct {
		name string
		f    *zip.File
	}
	var members []member
	dirs := map[string]bool{}
	for _, f := range r.File {
		name := strings.TrimPrefix(strings.TrimPrefix(f.Name, "./"), prefix)
		name = strings.TrimSuffix(name, "/")
		if name == "" || name == "." {
			continue
		}
		if strings.HasPrefix(name, "/") || strings.Contains("/"+name+"/", "/../") {
			return fmt.Errorf("illegal path %q", f.Name)
		}
		if f.FileInfo().IsDir() {
			dirs[name] = true
			continue
		}
		members = append(members, member{name, f})
		for d := path.Dir(name); d != "." && d != ""; d = path.Dir(d) {
			dirs[d] = true
		}
	}
	names := make([]string, 0, len(dirs))
	for d := range dirs {
		names = append(names, d)
	}
	sort.Strings(names)
	sort.Slice(members, func(i, j int) bool { return members[i].name < members[j].name })

	tw := tar.NewWriter(out)
	for _, d := range names {
		if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: d + "/", Mode: 0o755, ModTime: mtime, Format: tar.FormatPAX}); err != nil {
			return err
		}
	}
	for _, m := range members {
		mode := int64(m.f.Mode().Perm())
		if mode == 0 {
			mode = 0o644
		}
		if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: m.name, Mode: mode, Size: int64(m.f.UncompressedSize64), ModTime: mtime, Format: tar.FormatPAX}); err != nil {
			return err
		}
		rc, err := m.f.Open()
		if err != nil {
			return fmt.Errorf("%s: %w", m.f.Name, err)
		}
		_, err = io.Copy(tw, rc)
		rc.Close()
		if err != nil {
			return fmt.Errorf("%s: %w", m.f.Name, err)
		}
	}
	return tw.Close()
}
