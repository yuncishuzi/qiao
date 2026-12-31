//go:build windows

package app

import (
	"errors"
	"os"

	"golang.org/x/sys/windows/registry"
)

type windowsAutostart struct{}

func autostartPlatform() autostartBackend { return windowsAutostart{} }

// available: a release build with an installed qiao.exe. The Run value
// always names the installed exe (installExePath), whichever qiao.exe runs:
// the first install and the layout migration write it before they start
// that one. A dev build never touches the Run key.
func (windowsAutostart) available() bool {
	return !skipSelfInstall() && pathExists(installExePath())
}

func (windowsAutostart) facts() (autostartFacts, error) {
	var (
		value     string
		runExists bool
		approved  []byte
	)
	if k, err := registry.OpenKey(registry.CURRENT_USER, autostartRunKey, registry.QUERY_VALUE); err == nil {
		v, _, err := k.GetStringValue(autostartValueName)
		k.Close()
		switch {
		case err == nil:
			value, runExists = v, true
		case errors.Is(err, registry.ErrNotExist):
		default:
			// Some other type under our name: there, and not ours to read.
			runExists = true
		}
	}
	if k, err := registry.OpenKey(registry.CURRENT_USER, autostartApprovedKey, registry.QUERY_VALUE); err == nil {
		if b, _, err := k.GetBinaryValue(autostartValueName); err == nil {
			approved = b
		}
		k.Close()
	}
	return windowsAutostartFacts(value, runExists, approved, autostartRunCommand(installExePath())), nil
}

// register writes the Run value for the installed exe and drops a disabled
// mark Task Manager left: the user just turned it on in Qiao.
func (windowsAutostart) register() error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, autostartRunKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	err = k.SetStringValue(autostartValueName, autostartRunCommand(installExePath()))
	k.Close()
	if err != nil {
		return err
	}
	return deleteHKCUValue(autostartApprovedKey, autostartValueName)
}

func (windowsAutostart) unregister() error {
	err := deleteHKCUValue(autostartRunKey, autostartValueName)
	if err2 := deleteHKCUValue(autostartApprovedKey, autostartValueName); err == nil {
		err = err2
	}
	return err
}

// deleteHKCUValue removes one value; a key or value that is not there is not
// an error.
func deleteHKCUValue(key, name string) error {
	k, err := registry.OpenKey(registry.CURRENT_USER, key, registry.SET_VALUE)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) || os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer k.Close()
	if err := k.DeleteValue(name); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return err
	}
	return nil
}

func (windowsAutostart) needsApproval() {}

// watchLaunchVerdict: only macOS tells a login launch apart afterwards; on
// Windows the Run value passes backgroundArg.
func watchLaunchVerdict(func(loginItem, known bool)) bool { return false }
