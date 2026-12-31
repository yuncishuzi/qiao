package app

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"slices"
)

// Project folders (「管理项目目录」) used to come from the multi-root workspace
// plugin, @dsh-electron/dsh-plugin-multi-root-workspace, which Qiao installed
// into each workspace's web profile for the 0.2.2-rc.5 runtime. It replaces
// dsh's fs and sandbox providers and so loads only on the dsh releases it lists
// (not 0.3.0); a profile that disabled some of its rows lost fs and sandbox
// altogether (12-09). dsh-qiao-workspaces now keeps the folders itself and
// grants them through dsh's own sandboxPolicy.registerWritableRoot, reading the
// plugin's storages/multi_root_workspace.json once to carry existing projects
// over. dropMultiRootBundle takes the plugin out of the web profile on every
// start, before dsh reads it: from dsh.profile.bundles, from the dependencies,
// and its package directory. Its data file stays.

const (
	multiRootBundle     = "@dsh-electron/dsh-plugin-multi-root-workspace"
	multiRootPackageDir = "node_modules/" + multiRootBundle
)

func dropMultiRootBundle(home string) error {
	dir := webProfileDir(home)
	if _, err := os.Stat(dir); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	defer lockInstall(dir)()
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := root.RemoveAll(multiRootPackageDir); err != nil {
		return err
	}
	manifest, dsh, profile, bundles, mode, err := readMultiRootProfile(root)
	if err != nil || manifest == nil {
		return err
	}
	changed := false
	if i := slices.Index(bundles, multiRootBundle); i >= 0 {
		profile["bundles"], _ = json.Marshal(slices.Delete(bundles, i, i+1))
		dsh["profile"], _ = json.Marshal(profile)
		manifest["dsh"], _ = json.Marshal(dsh)
		changed = true
	}
	if raw := manifest["dependencies"]; raw != nil {
		dependencies := map[string]json.RawMessage{}
		if err := json.Unmarshal(raw, &dependencies); err != nil {
			return err
		}
		if _, ok := dependencies[multiRootBundle]; ok {
			delete(dependencies, multiRootBundle)
			manifest["dependencies"], _ = json.Marshal(dependencies)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	return writeMultiRootProfile(root, append(data, '\n'), mode)
}

// readMultiRootProfile reads the web profile manifest; a missing one is nil
// (dsh writes its own on first start).
func readMultiRootProfile(root *os.Root) (manifest, dsh, profile map[string]json.RawMessage, bundles []string, mode fs.FileMode, err error) {
	const file = "package.json"
	info, err := root.Lstat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil, nil, nil, 0, nil
	}
	if err != nil {
		return nil, nil, nil, nil, 0, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, nil, nil, 0, errors.New("web profile manifest is not a regular file")
	}
	data, err := root.ReadFile(file)
	if err != nil {
		return nil, nil, nil, nil, 0, err
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		return nil, nil, nil, nil, 0, err
	}
	if json.Unmarshal(manifest["dsh"], &dsh) != nil || json.Unmarshal(dsh["profile"], &profile) != nil ||
		json.Unmarshal(profile["bundles"], &bundles) != nil || bundles == nil {
		return nil, nil, nil, nil, 0, errors.New("dsh web profile has no bundle configuration")
	}
	return manifest, dsh, profile, bundles, info.Mode().Perm(), nil
}

func writeMultiRootProfile(root *os.Root, data []byte, mode fs.FileMode) error {
	tmp := ".qiao-multi-root-manifest-" + rand.Text()
	file, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	_, err = file.Write(data)
	if err := errors.Join(err, file.Close()); err != nil {
		return err
	}
	return root.Rename(tmp, "package.json")
}
