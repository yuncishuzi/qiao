package app

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
)

// dsh keeps each workspace's folder in <home>/storages/workspace.json as the
// fs.realpath it had when the workspace was made, and attaches a new Session
// only when the realpath of the Session's cwd is that exact string
// (dsh-workspace entity.attachSession). After the Windows move a workspace
// made under %APPDATA%\Qiao\workspaces still says so; the old place is a
// junction now, so the cwd resolves into %LOCALAPPDATA%\Qiao and no new
// Session can join that workspace: no new Bot, no new chat in the team
// workspace (2026-12-05, fbk_uSYHcrZJK_XbHsLYf4Awe). Sessions already in it
// keep running, but dsh also drops them from the workspace's list while
// their cwd no longer matches; the rewrite brings them back.
const workspaceStorageFile = "workspace.json"

// movedHomeEntries are the folders of dsh homes (homeEntries) that the
// migration moved out of st.From, so a junction stands in their old place.
func movedHomeEntries(st *layoutState) []string {
	if st == nil || st.From == "" {
		return nil
	}
	var names []string
	for _, name := range homeEntries {
		if st.Kept[name] != "" || (name != "workspaces" && st.Steps[name] != stepMoved) {
			continue
		}
		names = append(names, name)
	}
	return names
}

// homeStorageDirs lists the storages folder of every dsh home under one
// moved entry: workspaces/<org> (the old shared homes) and
// accounts/<account>/<org> (workspace.go resolveHome).
func homeStorageDirs(local, name string) []string {
	pattern := filepath.Join(local, name, "*", "storages")
	if name == "accounts" {
		pattern = filepath.Join(local, name, "*", "*", "storages")
	}
	dirs, _ := filepath.Glob(pattern)
	return dirs
}

// repointWorkspaceRecords rewrites, in every moved dsh home, the workspace
// folders that still name the old place to the same folder in the new one.
// It runs before dsh starts (dsh holds the file in memory and writes it
// back) and on every start after the move, so a computer moved by a client
// without it is healed too. A record is left alone when its folder is not
// in a moved entry, when the new folder does not exist, or when another
// record already names that folder (dsh keeps one record per folder).
func repointWorkspaceRecords(st *layoutState) {
	for _, name := range movedHomeEntries(st) {
		oldRoot := filepath.Join(st.From, name)
		newRoot := filepath.Join(st.Local, name)
		if sameFilePath(oldRoot, newRoot) {
			continue
		}
		for _, dir := range homeStorageDirs(st.Local, name) {
			file := filepath.Join(dir, workspaceStorageFile)
			n, err := repointWorkspaceFile(file, oldRoot, newRoot)
			if err != nil {
				log.Printf("layout: workspace records in %s: %v", file, err)
			} else if n > 0 {
				log.Printf("layout: %d workspace folder(s) in %s now point into %s", n, file, newRoot)
			}
		}
	}
}

// repointWorkspaceFile rewrites one workspace.json and reports how many
// records it changed. Only the path fields change; everything else is
// carried over as it was read.
func repointWorkspaceFile(file, oldRoot, newRoot string) (int, error) {
	body, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(body, &doc); err != nil {
		return 0, err
	}
	var tables map[string]json.RawMessage
	if raw, ok := doc["tables"]; !ok || json.Unmarshal(raw, &tables) != nil {
		return 0, nil
	}
	var records map[string]map[string]json.RawMessage
	if raw, ok := tables["workspaces"]; !ok || json.Unmarshal(raw, &records) != nil {
		return 0, nil
	}
	pathOf := func(rec map[string]json.RawMessage) (string, bool) {
		var p string
		if raw, ok := rec["path"]; !ok || json.Unmarshal(raw, &p) != nil {
			return "", false
		}
		return p, true
	}
	taken := map[string]bool{}
	for _, rec := range records {
		if p, ok := pathOf(rec); ok {
			taken[filepath.Clean(p)] = true
		}
	}
	changed := 0
	for id, rec := range records {
		p, ok := pathOf(rec)
		if !ok || !pathUnderDir(p, oldRoot) {
			continue
		}
		// pathUnderDir matches the old root ignoring case (Windows paths), so
		// the rest is taken by length.
		next := filepath.Join(newRoot, filepath.Clean(p)[len(filepath.Clean(oldRoot)):])
		if info, err := os.Stat(next); err != nil || !info.IsDir() {
			continue
		}
		if taken[next] {
			log.Printf("layout: workspace %s names %s, which another record already names; left as it is", id, p)
			continue
		}
		raw, err := json.Marshal(next)
		if err != nil {
			return 0, err
		}
		rec["path"] = raw
		records[id] = rec
		delete(taken, filepath.Clean(p))
		taken[next] = true
		changed++
	}
	if changed == 0 {
		return 0, nil
	}
	if tables["workspaces"], err = json.Marshal(records); err != nil {
		return 0, err
	}
	if doc["tables"], err = json.Marshal(tables); err != nil {
		return 0, err
	}
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return 0, err
	}
	info, err := os.Stat(file)
	if err != nil {
		return 0, err
	}
	if err := writeFileAtomic(file, string(out)+"\n", info.Mode().Perm()); err != nil {
		return 0, err
	}
	return changed, nil
}
