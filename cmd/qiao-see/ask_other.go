//go:build !darwin

package main

type noAsk struct{}

// sysAsker：Windows 和别的系统不用申请录屏权限，回 unsupported。
var sysAsker asker = noAsk{}

func (noAsk) ask() (bool, bool, error) { return false, false, errUnsupported }
