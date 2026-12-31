package app

import (
	"encoding/binary"
	"unicode/utf16"
)

// ioReparseTagMountPoint is IO_REPARSE_TAG_MOUNT_POINT, a directory junction.
const ioReparseTagMountPoint = 0xA0000003

// mountPointReparseData is the REPARSE_DATA_BUFFER that makes a directory a
// junction to target (an absolute path like C:\Users\a\AppData\Local\Qiao\workspaces).
func mountPointReparseData(target string) []byte {
	subst := utf16.Encode([]rune(`\??\` + target))
	printName := utf16.Encode([]rune(target))
	// Path buffer: substitute name, NUL, print name, NUL.
	pathBuf := make([]uint16, 0, len(subst)+len(printName)+2)
	pathBuf = append(pathBuf, subst...)
	pathBuf = append(pathBuf, 0)
	pathBuf = append(pathBuf, printName...)
	pathBuf = append(pathBuf, 0)
	dataLen := 8 + 2*len(pathBuf)
	b := make([]byte, 8+dataLen)
	binary.LittleEndian.PutUint32(b[0:], ioReparseTagMountPoint)
	binary.LittleEndian.PutUint16(b[4:], uint16(dataLen))
	// b[6:8] reserved
	binary.LittleEndian.PutUint16(b[8:], 0)                         // SubstituteNameOffset
	binary.LittleEndian.PutUint16(b[10:], uint16(2*len(subst)))     // SubstituteNameLength
	binary.LittleEndian.PutUint16(b[12:], uint16(2*(len(subst)+1))) // PrintNameOffset
	binary.LittleEndian.PutUint16(b[14:], uint16(2*len(printName))) // PrintNameLength
	for i, u := range pathBuf {
		binary.LittleEndian.PutUint16(b[16+2*i:], u)
	}
	return b
}
