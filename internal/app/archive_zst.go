package app

import (
	"archive/tar"
	"bytes"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/klauspost/compress/zstd"

	"qiao/internal/rtslim"
)

// Since 2026-12-14 the dsh runtime and the Office component on qiao-runtime are
// .tar.zst (zstd -19 --long=27) instead of .zip: on darwin-arm64 the runtime
// went 188 → 125 MB and the Office component 72 → 38 MB, and they unpack about
// twice as fast. A client pins its runtime and Office versions, so a client
// downloads only the format its own pins were published in; the zip code stays
// for those older pins, QIAO_RUNTIME_ZIP and tests.

// archiveZstSuffix ends every asset published as tar + zstd.
const archiveZstSuffix = ".tar.zst"

// zstWindow is the largest window the publish side uses (--long=27).
const zstWindow = 1 << 27

// zstInlineMax is the largest file handed to the writers in memory; a bigger
// one (node, a Python library) is written while it is read, so memory stays
// bounded. A variable for tests.
var zstInlineMax int64 = 8 << 20

var zstdMagic = []byte{0x28, 0xb5, 0x2f, 0xfd}

// isZstArchive reports whether the file at p starts with zstd's magic number
// (a downloaded asset sits at dest.part, without its extension).
func isZstArchive(p string) bool {
	f, err := os.Open(p)
	if err != nil {
		return false
	}
	defer f.Close()
	head := make([]byte, len(zstdMagic))
	if _, err := io.ReadFull(f, head); err != nil {
		return false
	}
	return bytes.Equal(head, zstdMagic)
}

// unpackArchive unpacks a runtime or component archive into dest, whichever
// format it is in.
func unpackArchive(archivePath, dest string, onProg func(n, total int64)) error {
	if isZstArchive(archivePath) {
		return untarZstRuntime(archivePath, dest, onProg)
	}
	return unzipRuntime(archivePath, dest, onProg)
}

// tarEntryName is a tar member's path below the archive root ("./node" →
// "node"); "" for the root itself.
func tarEntryName(name string) string {
	name = strings.TrimPrefix(filepath.ToSlash(name), "./")
	return strings.TrimSuffix(name, "/")
}

// untarZstRuntime unpacks a .tar.zst into dest (a directory that exists), as
// unzipRuntime does a zip: directories as they come, files unzipWorkers at a
// time (security software scans every new file on Windows), then the slim
// runtime's links, checked against what was unpacked. Members are at the
// archive root ("./node", "node_modules/…"). Links and other special members
// are refused: the publish side dereferences them, and a link could point out
// of dest. Progress counts the compressed bytes read.
func untarZstRuntime(archivePath, dest string, onProg func(n, total int64)) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()
	var total int64
	if fi, err := f.Stat(); err == nil {
		total = fi.Size()
	}
	var mu sync.Mutex
	var last int64
	emit := func(n int64) {
		if onProg == nil || total <= 0 {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if n > total {
			n = total
		}
		if n < last {
			return
		}
		last = n
		onProg(n, total)
	}
	emit(0)
	read := &progressReader{r: f, total: total, fn: func(n, _ int64) { emit(n) }}
	dec, err := zstd.NewReader(read, zstd.WithDecoderMaxWindow(zstWindow), zstd.WithDecoderConcurrency(1))
	if err != nil {
		return zipBroken(err)
	}
	defer dec.Close()
	tr := tar.NewReader(dec)

	dest = filepath.Clean(dest)
	st := &unzipStats{began: time.Now()}
	type job struct {
		target string
		mode   os.FileMode
		data   []byte
	}
	var failed atomic.Bool
	var firstErr error
	var errOnce sync.Once
	fail := func(err error) {
		failed.Store(true)
		errOnce.Do(func() { firstErr = err })
	}
	next := make(chan job, unzipWorkers*2)
	var wg sync.WaitGroup
	for range unzipWorkers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range next {
				if failed.Load() {
					continue
				}
				if err := writeUnpackedFile(j.target, j.mode, bytes.NewReader(j.data), st); err != nil {
					fail(err)
				}
			}
		}()
	}

	names := map[string]bool{}
	made := map[string]bool{dest: true}
	mkdir := func(dir string) error {
		if made[dir] {
			return nil
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		for d := dir; d != dest && !made[d]; d = filepath.Dir(d) {
			made[d] = true
		}
		return nil
	}
	var manifest []byte
	var files, dirs int
	var bytesOut int64
	var readErr error
	for !failed.Load() {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			readErr = zipBroken(err)
			break
		}
		name := tarEntryName(hdr.Name)
		if name == "" || name == "." {
			continue
		}
		target, err := safeJoin(dest, name)
		if err != nil {
			readErr = fmt.Errorf("%w: %w", errZipBroken, err)
			break
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := mkdir(target); err != nil {
				readErr = err
			}
			// Directories count for the link check too, as in a zip: one
			// where a link must go would make that link fail.
			names[name] = true
			dirs++
			continue
		case tar.TypeReg, '\x00':
		case tar.TypeXGlobalHeader:
			continue
		default:
			readErr = fmt.Errorf("%w: %s is not a regular file or directory (tar type %q)", errZipBroken, name, hdr.Typeflag)
		}
		if readErr != nil {
			break
		}
		if err := mkdir(filepath.Dir(target)); err != nil {
			readErr = err
			break
		}
		names[name] = true
		mode := os.FileMode(hdr.Mode).Perm()
		if mode == 0 {
			mode = 0o644
		}
		files++
		bytesOut += hdr.Size
		if name == rtslim.ManifestName || hdr.Size <= zstInlineMax {
			data, err := io.ReadAll(tarEntryReader{tr})
			if err != nil {
				readErr = err
				break
			}
			if name == rtslim.ManifestName {
				manifest = data
			}
			next <- job{target, mode, data}
			continue
		}
		if err := writeUnpackedFile(target, mode, tarEntryReader{tr}, st); err != nil {
			readErr = err
			break
		}
	}
	close(next)
	wg.Wait()
	st.filesDone = time.Now()
	st.dirsDone = st.began
	if readErr != nil {
		return readErr
	}
	if firstErr != nil {
		return firstErr
	}
	var links []rtslim.Link
	if manifest != nil {
		if links, err = rtslim.ParseManifest(manifest); err != nil {
			return fmt.Errorf("%w: %w", errZipBroken, err)
		}
		if err := rtslim.CheckAgainst(links, names); err != nil {
			return fmt.Errorf("%w: %w", errZipBroken, err)
		}
		if err := makeRuntimeLinksHook(dest, links); err != nil {
			return err
		}
	}
	st.linksDone = time.Now()
	log.Printf("untar %s: %s", filepath.Base(dest), st.line(dirs, files, bytesOut, len(links), dest))
	emit(total)
	return nil
}

// writeUnpackedFile writes one file, adding its create, write and close times
// to st. A read error is the archive's (errZipBroken); a write error is this
// computer's and keeps the download.
func writeUnpackedFile(target string, mode os.FileMode, src io.Reader, st *unzipStats) error {
	t0 := time.Now()
	out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	t1 := time.Now()
	_, copyErr := io.Copy(out, src)
	t2 := time.Now()
	closeErr := out.Close()
	st.file(target, t1.Sub(t0), t2.Sub(t1), time.Since(t2))
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

// tarEntryReader marks a read error inside the archive as the archive's.
type tarEntryReader struct{ r io.Reader }

func (t tarEntryReader) Read(b []byte) (int, error) {
	n, err := t.r.Read(b)
	if err != nil && err != io.EOF && !errors.Is(err, errZipBroken) {
		err = zipBroken(err)
	}
	return n, err
}
