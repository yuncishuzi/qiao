//go:build darwin

package main

import (
	"sync"

	"github.com/ebitengine/purego"
)

type macAsk struct{}

// sysAsker：Mac 上用 CGPreflightScreenCaptureAccess 查、CGRequestScreenCaptureAccess 请系统弹框（macOS 10.15 起有）。
var sysAsker asker = macAsk{}

var (
	askOnce    sync.Once
	askRequest func() bool
	askErr     error
)

func (macAsk) ask() (bool, bool, error) {
	m, err := loadMac()
	if err != nil {
		return false, false, err
	}
	if m.preflight() {
		return true, false, nil
	}
	askOnce.Do(func() {
		cg, err := purego.Dlopen(frameworkCoreGraphics, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			askErr = &grabErr{"unsupported", "这台电脑截不了：没有 CoreGraphics"}
			return
		}
		p, err := purego.Dlsym(cg, "CGRequestScreenCaptureAccess")
		if err != nil || p == 0 {
			askErr = &grabErr{"unsupported", "这台电脑截不了：没有 CGRequestScreenCaptureAccess"}
			return
		}
		purego.RegisterFunc(&askRequest, p)
	})
	if askErr != nil {
		return false, false, askErr
	}
	// 系统只在第一次（还没在列表里时）弹框，之后直接回 false；回 true 说明已经有了。
	return askRequest(), true, nil
}
