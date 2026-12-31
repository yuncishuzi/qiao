//go:build !darwin && !windows

package main

import "time"

type noGrab struct{}

// sysGrab：别的系统不截（qiao-see 只在 Mac、Windows 上用）。
var sysGrab grabber = noGrab{}

func (noGrab) window(uint32) (winRect, error) { return winRect{}, errUnsupported }

func (noGrab) capture(uint32, winRect, [4]float64, time.Time) (*rgb, float64, error) {
	return nil, 0, errUnsupported
}

type noList struct{}

// sysLister：别的系统不取窗口列表。
var sysLister lister = noList{}

func (noList) windows() ([]winInfo, error) { return nil, errUnsupported }

func (noList) bundleID(int32) (string, bool) { return "", false }

func (noList) frontPID() (int32, bool) { return 0, false }
