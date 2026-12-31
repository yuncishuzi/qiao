package app

// Plugins the user installed into the personal workspace's dsh profile follow it
// into the team (远山 export 12-12, rule-packs design §20.3a-1).
//
// dsh loads a profile's plugins from its manifest, profiles/<name>/package.json:
// `dependencies` and the selected `dsh.profile.bundles`. The import places the
// personal home path by path and skips any path the team already has, so the
// plugin's files under node_modules arrived but the team's own package.json
// (written on the team's first start) stayed as it was: the plugin was on disk
// and never loaded, and its MCP tools were gone from every Session, Bots and
// plain chats alike, from the import on.
//
// mergeImportedProfiles adds to the team's manifest each third-party plugin the
// personal manifest selected whose package is now in the team's node_modules and
// that the team's manifest does not name at all (a plugin the team disabled is
// still in its dependencies and stays as it is). Official bundles follow the dsh
// version and are left alone.

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// mergeImportedProfiles merges the plugin selections of every profile under
// sourceHome/profiles into the same profile under home. It returns the plugin
// names it added.
func mergeImportedProfiles(home, sourceHome string) []string {
	entries, err := os.ReadDir(filepath.Join(sourceHome, "profiles"))
	if err != nil {
		return nil
	}
	var added []string
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		names, err := mergeProfilePlugins(
			filepath.Join(sourceHome, "profiles", e.Name()),
			filepath.Join(home, "profiles", e.Name()),
		)
		if err != nil {
			log.Printf("import: plugins of profile %s: %v", e.Name(), err)
			continue
		}
		added = append(added, names...)
	}
	return added
}

func readManifestParts(path string) (manifest, dsh, profile map[string]json.RawMessage, deps map[string]json.RawMessage, bundles []string, err error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	if err := json.Unmarshal(raw, &manifest); err != nil || manifest == nil {
		return nil, nil, nil, nil, nil, errors.New("profile manifest is not a JSON object")
	}
	dsh, profile, deps = map[string]json.RawMessage{}, map[string]json.RawMessage{}, map[string]json.RawMessage{}
	if r := manifest["dsh"]; r != nil && json.Unmarshal(r, &dsh) != nil {
		return nil, nil, nil, nil, nil, errors.New("profile manifest: dsh is not an object")
	}
	if r := dsh["profile"]; r != nil && json.Unmarshal(r, &profile) != nil {
		return nil, nil, nil, nil, nil, errors.New("profile manifest: dsh.profile is not an object")
	}
	if r := profile["bundles"]; r != nil && json.Unmarshal(r, &bundles) != nil {
		return nil, nil, nil, nil, nil, errors.New("profile manifest: bundles is not a list")
	}
	if r := manifest["dependencies"]; r != nil && json.Unmarshal(r, &deps) != nil {
		return nil, nil, nil, nil, nil, errors.New("profile manifest: dependencies is not an object")
	}
	if dsh == nil {
		dsh = map[string]json.RawMessage{}
	}
	if profile == nil {
		profile = map[string]json.RawMessage{}
	}
	if deps == nil {
		deps = map[string]json.RawMessage{}
	}
	return manifest, dsh, profile, deps, bundles, nil
}

func mergeProfilePlugins(sourceDir, targetDir string) ([]string, error) {
	targetPath := filepath.Join(targetDir, "package.json")
	_, _, _, srcDeps, srcBundles, err := readManifestParts(filepath.Join(sourceDir, "package.json"))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	manifest, dsh, profile, deps, bundles, err := readManifestParts(targetPath)
	// No bundles list in the team's profile: dsh takes its defaults then, and a list
	// holding only the plugin would turn the official ones off. Only the dependency
	// goes in (review 12-12).
	_, hasBundles := profile["bundles"]
	if err != nil {
		// No manifest in the team: the import placed the personal one whole.
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var added []string
	for _, name := range srcBundles {
		if name == "" || isOfficialPlugin(name) {
			continue
		}
		if _, declared := srcDeps[name]; !declared {
			continue
		}
		if _, has := deps[name]; has {
			continue
		}
		pkgDir, ok := homePath(filepath.Join(targetDir, "node_modules"), filepath.ToSlash(name))
		if !ok {
			continue
		}
		spec, ok := importedSpec(targetDir, name, pkgDir, srcDeps[name])
		if !ok {
			continue
		}
		deps[name] = spec
		if hasBundles {
			bundles = append(bundles, name)
		}
		added = append(added, name)
	}
	if len(added) == 0 {
		return nil, nil
	}
	manifest["dependencies"], _ = json.Marshal(deps)
	if hasBundles {
		profile["bundles"], _ = json.Marshal(bundles)
		dsh["profile"], _ = json.Marshal(profile)
		manifest["dsh"], _ = json.Marshal(dsh)
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, err
	}
	mode := os.FileMode(0o600)
	if info, err := os.Stat(targetPath); err == nil {
		mode = info.Mode().Perm()
	}
	if err := writeFileAtomic(targetPath, string(data)+"\n", mode); err != nil {
		return nil, err
	}
	return added, nil
}

// importSourceHome finds the personal home an import came from: next to the
// team home, or in the old shared workspaces/ folder.
func importSourceHome(home, recorded, orgID string) string {
	var candidates []string
	if recorded != "" {
		candidates = append(candidates, filepath.Clean(recorded))
	}
	if validOrgID(orgID) {
		candidates = append(candidates, filepath.Join(filepath.Dir(home), orgID))
		parent := filepath.Dir(home)
		if validOrgID(filepath.Base(parent)) && filepath.Base(filepath.Dir(parent)) == "accounts" {
			candidates = append(candidates, filepath.Join(filepath.Dir(filepath.Dir(parent)), "workspaces", orgID))
		}
	}
	for _, c := range candidates {
		if c == filepath.Clean(home) || !isWorkspaceHome(c) {
			continue
		}
		if fi, err := os.Stat(c); err == nil && fi.IsDir() {
			return c
		}
	}
	return ""
}

// repairImportedProfiles fixes a team imported by an older Qiao, which left the
// personal plugins out of the team's manifest. It runs once per import: the
// result file records that it ran.
func repairImportedProfiles(home string, now time.Time) {
	path := filepath.Join(home, teamImportResultName)
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var doc map[string]json.RawMessage
	if json.Unmarshal(raw, &doc) != nil || doc == nil {
		return
	}
	if _, done := doc["profilesMerged"]; done {
		return
	}
	var sourceOrg, sourceHome string
	_ = json.Unmarshal(doc["sourceOrgId"], &sourceOrg)
	_ = json.Unmarshal(doc["sourceHome"], &sourceHome)
	added := []string{}
	if src := importSourceHome(home, sourceHome, sourceOrg); src != "" {
		added = append(added, mergeImportedProfiles(home, src)...)
	}
	doc["profilesMerged"], _ = json.Marshal(added)
	if len(added) > 0 {
		log.Printf("import: brought the personal plugins %v into %s (%s)", added, home, now.Format(time.RFC3339))
	}
	if b, err := json.MarshalIndent(doc, "", "  "); err == nil {
		if err := writeFileAtomic(path, string(b), 0o600); err != nil {
			log.Printf("import: result: %v", err)
		}
	}
}

// importedSpec is the dependency spec the team's manifest gets for a plugin that
// came in with the import (review 12-12, tried with pnpm on the Mac). A registry
// spec becomes the version that is installed. A local one (file:…tgz in the
// personal workspace's attachments) cannot stay: that file may go with the
// personal workspace, and a bare version of a package that is on no registry
// makes pnpm fail on the team's next plugin install. So the installed package
// is copied into the team's profile and named by its own path there.
func importedSpec(profileDir, name, pkgDir string, personal json.RawMessage) (json.RawMessage, bool) {
	version := packageJSONVersion(filepath.Join(pkgDir, "package.json"))
	if version == "" {
		return nil, false
	}
	var spec string
	_ = json.Unmarshal(personal, &spec)
	local := strings.HasPrefix(spec, "file:") || strings.HasPrefix(spec, "link:") || strings.HasPrefix(spec, ".") || strings.HasPrefix(spec, "/") || filepath.IsAbs(spec) || strings.HasSuffix(spec, ".tgz")
	if !local {
		raw, _ := json.Marshal(version)
		return raw, true
	}
	real, err := filepath.EvalSymlinks(pkgDir)
	if err != nil {
		return nil, false
	}
	rel := importedDirName + "/" + strings.ReplaceAll(strings.TrimPrefix(name, "@"), "/", "+") + "-" + version
	dest, ok := homePath(profileDir, rel)
	if !ok {
		return nil, false
	}
	if _, err := os.Lstat(dest); err != nil {
		if err := copyTree(real, dest); err != nil {
			log.Printf("import: keep a copy of %s: %v", name, err)
			_ = os.RemoveAll(dest)
			return nil, false
		}
	}
	raw, _ := json.Marshal("file:./" + rel)
	return raw, true
}

// importedDirName holds, inside a profile, the plugins an import brought in from
// a local file.
const importedDirName = ".qiao-imported"

// copyTree copies a package folder: regular files and folders, symbolic links
// left out (a package's own node_modules links point into the store).
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		to := filepath.Join(dst, rel)
		switch {
		case d.IsDir():
			if d.Name() == "node_modules" && path != src {
				return filepath.SkipDir
			}
			return os.MkdirAll(to, 0o755)
		case d.Type().IsRegular():
			return copyFile(path, to)
		default:
			return nil
		}
	})
}

// packageJSONVersion is the version an installed package's package.json names (not installedVersion: install_windows.go has that name).
func packageJSONVersion(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(raw, &pkg) != nil {
		return ""
	}
	return strings.TrimSpace(pkg.Version)
}
