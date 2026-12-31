package app

import (
	"encoding/binary"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Reading a shortcut's icon in Go, so a launch can tell whether any shortcut
// to qiao.exe still carries another icon (one pinned to the taskbar after the
// icon was picked has none) without starting PowerShell (appicon_windows.go).

// Shell link flags (MS-SHLLINK 2.1.1).
const (
	lnkHasIDList       = 0x1
	lnkHasLinkInfo     = 0x2
	lnkHasName         = 0x4
	lnkHasRelativePath = 0x8
	lnkHasWorkingDir   = 0x10
	lnkHasArguments    = 0x20
	lnkHasIconLocation = 0x40
	lnkIsUnicode       = 0x80
	lnkHasExpIcon      = 0x4000
)

// lnkIconLocation reads a shell link's icon: the IconEnvironmentDataBlock
// path when there is one (environment variables expanded), else
// StringData's ICON_LOCATION, and the header's IconIndex. has is false for
// a link with no icon of its own (Windows then shows the target's).
func lnkIconLocation(b []byte) (path string, index int, has bool, err error) {
	const headerSize = 0x4C
	if len(b) < headerSize || binary.LittleEndian.Uint32(b) != headerSize {
		return "", 0, false, errors.New("not a shell link")
	}
	flags := binary.LittleEndian.Uint32(b[0x14:])
	index = int(int32(binary.LittleEndian.Uint32(b[0x38:])))
	off := headerSize
	if flags&lnkHasIDList != 0 {
		if len(b) < off+2 {
			return "", 0, false, errors.New("short link")
		}
		off += 2 + int(binary.LittleEndian.Uint16(b[off:]))
	}
	if flags&lnkHasLinkInfo != 0 {
		if len(b) < off+4 {
			return "", 0, false, errors.New("short link info")
		}
		off += int(binary.LittleEndian.Uint32(b[off:]))
	}
	unit := 1
	if flags&lnkIsUnicode != 0 {
		unit = 2
	}
	for _, bit := range []uint32{lnkHasName, lnkHasRelativePath, lnkHasWorkingDir, lnkHasArguments, lnkHasIconLocation} {
		if flags&bit == 0 {
			continue
		}
		if off < 0 || len(b) < off+2 {
			return "", 0, false, errors.New("short string data")
		}
		n := int(binary.LittleEndian.Uint16(b[off:])) * unit
		off += 2
		if len(b) < off+n {
			return "", 0, false, errors.New("short string data")
		}
		if bit == lnkHasIconLocation {
			path, has = lnkString(b[off:off+n], unit == 2), true
		}
		off += n
	}
	if flags&lnkHasExpIcon != 0 {
		// ExtraData: blocks of BlockSize, BlockSignature; ends with a size < 4.
		for off >= 0 && len(b) >= off+8 {
			size := int(binary.LittleEndian.Uint32(b[off:]))
			if size < 8 || len(b) < off+size {
				break
			}
			if binary.LittleEndian.Uint32(b[off+4:]) == 0xA0000007 && size >= 0x314 {
				blk := b[off : off+size]
				p := lnkString(blk[8+260:8+260+520], true)
				if p == "" {
					p = lnkString(blk[8:8+260], false)
				}
				if p != "" {
					path, has = expandWinEnv(p), true
				}
				break
			}
			off += size
		}
	}
	return path, index, has, nil
}

// lnkString decodes a (possibly NUL-terminated) UTF-16LE or ANSI string; ANSI
// bytes past ASCII are kept as they are (paths Qiao writes are compared, and
// a mismatch only costs one PowerShell run).
func lnkString(b []byte, unicode bool) string {
	if !unicode {
		if i := strings.IndexByte(string(b), 0); i >= 0 {
			b = b[:i]
		}
		return string(b)
	}
	u := make([]uint16, 0, len(b)/2)
	for i := 0; i+1 < len(b); i += 2 {
		c := binary.LittleEndian.Uint16(b[i:])
		if c == 0 {
			break
		}
		u = append(u, c)
	}
	return string(utf16.Decode(u))
}

// expandWinEnv expands %NAME% (unknown names stay as they are).
func expandWinEnv(s string) string {
	var out strings.Builder
	for {
		i := strings.IndexByte(s, '%')
		if i < 0 {
			break
		}
		j := strings.IndexByte(s[i+1:], '%')
		if j < 0 {
			break
		}
		name := s[i+1 : i+1+j]
		out.WriteString(s[:i])
		if v, ok := os.LookupEnv(name); ok && name != "" {
			out.WriteString(v)
		} else {
			out.WriteString(s[i : i+2+j])
		}
		s = s[i+2+j:]
	}
	out.WriteString(s)
	return out.String()
}

// splitIconLocation splits "path,index" (IconLocation as WScript writes it).
func splitIconLocation(loc string) (string, int) {
	if i := strings.LastIndexByte(loc, ','); i >= 0 {
		if n, err := strconv.Atoi(strings.TrimSpace(loc[i+1:])); err == nil {
			return loc[:i], n
		}
	}
	return loc, 0
}

// sameWinPath compares Windows paths the way the file system does
// (case-insensitive, either slash).
func sameWinPath(a, b string) bool {
	norm := func(p string) string { return strings.ToLower(strings.ReplaceAll(strings.TrimSpace(p), "/", `\`)) }
	return norm(a) == norm(b)
}

// shortcutIconStale reports a link to exe whose icon is not loc. A link with
// no icon of its own shows the exe's, which is right only for exe,0. Links
// that cannot be read, or point elsewhere, are not stale.
func shortcutIconStale(b []byte, exe, loc string) bool {
	target, err := lnkTarget(b)
	if err != nil || !sameWinPath(target, exe) {
		return false
	}
	path, index, has, err := lnkIconLocation(b)
	if err != nil {
		return false
	}
	want, wantIndex := splitIconLocation(loc)
	if !has || path == "" {
		return !(sameWinPath(want, exe) && wantIndex == 0)
	}
	return !(sameWinPath(path, want) && index == wantIndex)
}

// staleShortcutIcons counts the links under dirs (recursively) to exe whose
// icon is not loc.
func staleShortcutIcons(exe, loc string, dirs []string) int {
	stale := 0
	for _, dir := range dirs {
		_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.EqualFold(filepath.Ext(p), ".lnk") {
				return nil
			}
			if info, err := d.Info(); err != nil || info.Size() > 1<<20 {
				return nil
			}
			if b, err := os.ReadFile(p); err == nil && shortcutIconStale(b, exe, loc) {
				stale++
			}
			return nil
		})
	}
	return stale
}
