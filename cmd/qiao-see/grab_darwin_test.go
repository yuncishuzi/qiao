//go:build darwin

package main

import (
	"testing"

	"github.com/ebitengine/purego"
)

// 只查符号在不在（dlsym），不调用任何截图的函数。
func TestMacSymbols(t *testing.T) {
	cg, err := purego.Dlopen(frameworkCoreGraphics, purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range append([]string{"CGWindowListCreateImage"}, macSymbols...) {
		p, err := purego.Dlsym(cg, name)
		t.Logf("%-40s %v", name, err == nil && p != 0)
		if name != "CGWindowListCreateImage" && (err != nil || p == 0) {
			t.Errorf("没有 %s", name)
		}
	}
	kit, err := purego.Dlopen(frameworkCaptureKit, purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"OBJC_CLASS_$_SCScreenshotManager", "OBJC_CLASS_$_SCShareableContent", "OBJC_CLASS_$_SCContentFilter", "OBJC_CLASS_$_SCStreamConfiguration"} {
		p, err := purego.Dlsym(kit, name)
		t.Logf("%-40s %v", name, err == nil && p != 0)
		if err != nil || p == 0 {
			t.Errorf("没有 %s", name)
		}
	}
	// 加载（查符号、登记函数）也不截图。
	m, err := loadMac()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("CGWindowListCreateImage 可用：%v", m.createImage != nil)
}

// 取窗口列表要用的符号在不在（只查，不列窗口）。
func TestMacListSymbols(t *testing.T) {
	cg, _ := purego.Dlopen(frameworkCoreGraphics, purego.RTLD_NOW|purego.RTLD_GLOBAL)
	cf, _ := purego.Dlopen(frameworkCoreFoundation, purego.RTLD_NOW|purego.RTLD_GLOBAL)
	for _, name := range listSymbols {
		p1, e1 := purego.Dlsym(cg, name)
		p2, e2 := purego.Dlsym(cf, name)
		if (e1 != nil || p1 == 0) && (e2 != nil || p2 == 0) {
			t.Errorf("没有 %s", name)
		}
	}
	kit, err := purego.Dlopen(frameworkAppKit, purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"OBJC_CLASS_$_NSRunningApplication", "OBJC_CLASS_$_NSWorkspace"} {
		if p, err := purego.Dlsym(kit, name); err != nil || p == 0 {
			t.Errorf("没有 %s", name)
		}
	}
	// 加载（查符号、登记函数）不列窗口。
	if _, err := loadList(); err != nil {
		t.Fatal(err)
	}
}
