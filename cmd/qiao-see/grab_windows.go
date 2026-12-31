//go:build windows

package main

import "time"

// Windows 上 op "region" 先回「这台电脑还不支持」（code unsupported），宿主退回整窗截图。
//
// 以后要做时的路子（纯 Go，syscall 调 user32 / gdi32，不用 cgo）：
//
//  1. 窗口号：dsh-cua 在 Windows 上给的 windowId 是 HWND（十进制）。窗口在不在：IsWindow；最小化了（IsIconic）
//     截不到内容，当窗口没了回。
//  2. 窗口里的点 → 像素：DPI 感知的进程（SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)，要在截图前设）里，
//     GetDpiForWindow(hwnd)/96 就是每点几像素。「窗口里」的原点按宿主的 bounds：DwmGetWindowAttribute
//     (DWMWA_EXTENDED_FRAME_BOUNDS) 是看得见的窗口框（不含阴影），和 GetWindowRect 差的是不可见的缩放边，要减掉。
//  3. 截：
//     - PrintWindow(hwnd, memDC, PW_RENDERFULLCONTENT=2)：让窗口自己画到内存位图里，被别的窗口挡着也截得到
//       （浏览器、硬件加速的窗口要 PW_RENDERFULLCONTENT，不然是黑的）。它只能整窗画：建一张整窗大小的
//       CreateDIBSection（32 位，自上而下：biHeight 取负），画完从里面按 rect 取那一块（DIB 的内存直接读，
//       BGRA，每行 4×宽 字节）。整窗画一遍比截一块慢，但不受遮挡。
//     - BitBlt(memDC, 0, 0, w, h, GetWindowDC(hwnd), x, y, SRCCOPY|CAPTUREBLT)：只拷 rect 那一块，快；
//       但拷的是屏幕上看得到的样子，窗口被挡住、在别的桌面上时截到的是挡着它的东西。适合先判断窗口在最前
//       （GetForegroundWindow == hwnd 且没有置顶窗口压在 rect 上）时用，不然退到 PrintWindow。
//     - 再好一点：Windows.Graphics.Capture（Win10 1903 起，WinRT，要 Direct3D11 设备），按窗口截、不受遮挡、
//       也截得到硬件加速的内容；接口多，纯 Go 调 WinRT 麻烦，放在最后。
//  4. 空图：整块全黑（PrintWindow 对某些窗口回成功但什么都没画）算空图，回 ok:false，宿主退回整窗截图。
//  5. 用完 DeleteObject(位图)、DeleteDC、ReleaseDC。

type winGrab struct{}

// sysGrab：Windows 还没做。
var sysGrab grabber = winGrab{}

func (winGrab) window(uint32) (winRect, error) { return winRect{}, errUnsupported }

func (winGrab) capture(uint32, winRect, [4]float64, time.Time) (*rgb, float64, error) {
	return nil, 0, errUnsupported
}

// sysLister：取窗口列表也还没做。
var sysLister lister = noList{}

type noList struct{}

func (noList) windows() ([]winInfo, error) { return nil, errUnsupported }

func (noList) bundleID(int32) (string, bool) { return "", false }

func (noList) frontPID() (int32, bool) { return 0, false }
