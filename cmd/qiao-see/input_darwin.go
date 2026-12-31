//go:build darwin

package main

import (
	"math"
	"sync"

	"github.com/ebitengine/purego"
)

var (
	inputOnce sync.Once
	inputLast func(state int32, kind uint32) float64
)

// inputKinds：按键、左键、右键、别的键按下，滚动。只是动了动鼠标的不算：不会打出字，也不会换聊天。
var inputKinds = []uint32{10, 1, 3, 25, 22}

// sysSinceInput：CGEventSourceSecondsSinceLastEventType，只认真实的键盘鼠标（HID 那一份）。不要授权。
func sysSinceInput() (float64, bool) {
	inputOnce.Do(func() {
		cg, err := purego.Dlopen(frameworkCoreGraphics, purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		if p, err := purego.Dlsym(cg, "CGEventSourceSecondsSinceLastEventType"); err == nil && p != 0 {
			purego.RegisterFunc(&inputLast, p)
		}
	})
	if inputLast == nil {
		return 0, false
	}
	s := math.MaxFloat64
	for _, k := range inputKinds {
		s = min(s, inputLast(1, k))
	}
	return s, true
}
