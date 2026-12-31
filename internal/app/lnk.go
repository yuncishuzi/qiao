package app

import (
	"encoding/binary"
	"errors"
	"os"
	"unicode/utf16"
)

// lnkTarget reads the local target path out of a Windows shell link (.lnk,
// MS-SHLLINK): LinkInfo's LocalBasePath (+ CommonPathSuffix), the Unicode
// copies when present. It fails on anything it cannot read for sure, an ANSI
// path that is not plain ASCII included (the code page is not known here);
// callers then leave the shortcut alone.
func lnkTarget(b []byte) (string, error) {
	const headerSize = 0x4C
	if len(b) < headerSize || binary.LittleEndian.Uint32(b) != headerSize {
		return "", errors.New("not a shell link")
	}
	flags := binary.LittleEndian.Uint32(b[0x14:])
	off := headerSize
	if flags&0x1 != 0 { // HasLinkTargetIDList
		if len(b) < off+2 {
			return "", errors.New("short link")
		}
		off += 2 + int(binary.LittleEndian.Uint16(b[off:]))
	}
	if flags&0x2 == 0 { // HasLinkInfo
		return "", errors.New("no link info")
	}
	if len(b) < off+0x1C {
		return "", errors.New("short link info")
	}
	li := b[off:]
	size := int(binary.LittleEndian.Uint32(li))
	hdr := int(binary.LittleEndian.Uint32(li[4:]))
	liFlags := binary.LittleEndian.Uint32(li[8:])
	if size > len(li) || hdr < 0x1C || hdr > size || liFlags&0x1 == 0 { // VolumeIDAndLocalBasePath
		return "", errors.New("no local path")
	}
	li = li[:size]
	if hdr >= 0x24 {
		base, err := utf16zAt(li, int(binary.LittleEndian.Uint32(li[0x1C:])))
		if err != nil {
			return "", err
		}
		suffix, _ := utf16zAt(li, int(binary.LittleEndian.Uint32(li[0x20:])))
		return base + suffix, nil
	}
	base, err := asciizAt(li, int(binary.LittleEndian.Uint32(li[0x10:])))
	if err != nil {
		return "", err
	}
	suffix, _ := asciizAt(li, int(binary.LittleEndian.Uint32(li[0x18:])))
	return base + suffix, nil
}

func asciizAt(b []byte, off int) (string, error) {
	if off <= 0 || off >= len(b) {
		return "", errors.New("bad offset")
	}
	for i := off; i < len(b); i++ {
		if b[i] == 0 {
			return string(b[off:i]), nil
		}
		if b[i] >= 0x80 {
			return "", errors.New("non-ASCII ANSI path")
		}
	}
	return "", errors.New("unterminated path")
}

func utf16zAt(b []byte, off int) (string, error) {
	if off <= 0 || off >= len(b) {
		return "", errors.New("bad offset")
	}
	var u []uint16
	for i := off; i+1 < len(b); i += 2 {
		c := binary.LittleEndian.Uint16(b[i:])
		if c == 0 {
			return string(utf16.Decode(u)), nil
		}
		u = append(u, c)
	}
	return "", errors.New("unterminated path")
}

// shortcutTargetMissing reports a shortcut whose target can be read and is
// gone (the old %APPDATA%\Qiao\qiao.exe after a migration, say). Unreadable
// or unparsable shortcuts are not touched.
func shortcutTargetMissing(lnkPath string, exists func(string) bool) bool {
	b, err := os.ReadFile(lnkPath)
	if err != nil {
		return false
	}
	target, err := lnkTarget(b)
	if err != nil || target == "" {
		return false
	}
	return !exists(target)
}
