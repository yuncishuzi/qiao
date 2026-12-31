//go:build !windows

package app

func platformLayout() dirLayout { return singleFolderLayout() }

// prepareLayout is the Windows folder migration (layout_windows.go); macOS
// and Linux keep their one folder.
func prepareLayout() bool { return false }

// firstInstallPending is the Windows first-install folder page.
func firstInstallPending() bool { return false }

func firstInstallEnv() installTargetEnv { return installTargetEnv{} }

func performFirstInstall(string) error { return nil }

func launchInstalledClient() error { return nil }

// noteInstallSizeChanged is for the Windows apps list (layout_windows.go).
func noteInstallSizeChanged() {}
