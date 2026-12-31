//go:build !darwin && !windows

package app

func systemProxySettings() systemProxy { return systemProxy{} }
