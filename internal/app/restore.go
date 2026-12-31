package app

// Restoring a backup (dsh-qiao-backup). The plugin unpacks an uploaded backup
// into <home>.restore/ while dsh runs: home/ is the ready dsh home with paths
// already rewritten for this computer, files/<n>/ are Qiao's work folders, and
// restore.json says where each of those goes. The swap itself happens here,
// right before a dsh launch, when nothing holds the home open: the current home
// becomes <home>.archived-<time> (kept, so a bad restore can be undone by
// hand), the staged one takes its place, and each work folder replaces the
// folder at its target the same way. restore.json is written last by the
// plugin, so a half-staged restore is never applied.
//
// A backup of one part only (Agent sessions or the Bot team) is merged
// instead (mode "merge"): this computer's copy of that part moves into
// <home>.archived-<time>/ path by path, the backup's takes its place, and the
// workspace registry is edited against the registry as it is right now, so
// the other part — including sessions started after the restore was staged —
// stays exactly as it was.

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"
)

// localOnlyPaths never travel in a backup (secrets, IM bindings, browser
// sign-ins, this computer's device key and pairings, the owner file of an old
// shared home: dsh-qiao-backup skipped()). When this computer had them they come
// back out of the archive after the swap, so restoring keeps them.
var localOnlyPaths = []string{".credentials.yaml", "integrations", "bot/secrets.json", "bot/browser-profiles", "bot/browser-downloads", "remote", homeOwnerFile}

const (
	restoreDirSuffix = ".restore"
	// restoredNoticeName is left in the new home for the settings page to say
	// once that the data came from a backup and where the old data went.
	restoredNoticeName = ".qiao-restored.json"
)

type restoreMove struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type restorePlan struct {
	Version   int           `json:"version"`
	Mode      string        `json:"mode,omitempty"`
	Moves     []restoreMove `json:"moves"`
	Workspace string        `json:"workspace,omitempty"`
	CreatedAt string        `json:"backupCreatedAt,omitempty"`
	// ModelKeysMissing: keys of model services this computer does not have (never in a backup).
	ModelKeysMissing bool `json:"modelKeysMissing,omitempty"`
	// Mode "merge": paths relative to the home, slash-separated.
	Incoming []string        `json:"incoming,omitempty"`
	Replace  []string        `json:"replace,omitempty"`
	Registry registryChanges `json:"registry"`
	// Mode "import" (team_import.go): the personal workspace's content copied
	// into a team on the same computer.
	SourceHome  string          `json:"sourceHome,omitempty"`
	SourceOrgID string          `json:"sourceOrgId,omitempty"`
	TargetOrgID string          `json:"targetOrgId,omitempty"`
	BotMode     string          `json:"botMode,omitempty"`
	BotIncoming []string        `json:"botIncoming,omitempty"`
	IMMove      []string        `json:"imMove,omitempty"`
	BotRegistry registryChanges `json:"botRegistry"`
	KB          bool            `json:"kb,omitempty"`
}

// registryChanges edits dsh's workspace registry (storages/workspace.json).
type registryChanges struct {
	RemoveWorkspaceIDs []string                  `json:"removeWorkspaceIds"`
	RemoveSessionIDs   []string                  `json:"removeSessionIds"`
	AddWorkspaces      map[string]map[string]any `json:"addWorkspaces"`
	WorkspaceOrder     []string                  `json:"workspaceOrder"`
	ArchivedSessionIDs []string                  `json:"archivedSessionIds"`
	PinnedSessionIDs   []string                  `json:"pinnedSessionIds"`
}

type restoredNotice struct {
	At          string   `json:"at"`
	Workspace   string   `json:"workspace,omitempty"`
	BackupAt    string   `json:"backupCreatedAt,omitempty"`
	ArchivedTo  string   `json:"archivedTo,omitempty"`
	MovedAside  []string `json:"movedAside,omitempty"`
	FailedMoves []string `json:"failedMoves,omitempty"`
	// ModelKeysMissing: the page says once more to enter the model keys again.
	ModelKeysMissing bool `json:"modelKeysMissing,omitempty"`
}

// hasStagedRestore reports whether a restore is staged for home.
func hasStagedRestore(home string) bool {
	_, err := os.Stat(filepath.Join(home+restoreDirSuffix, "restore.json"))
	return err == nil
}

// applyStagedRestore swaps a staged restore in for home. It returns false when
// nothing was staged. On an error before the new home is in place the old one
// is put back, so dsh still starts with the user's data.
func applyStagedRestore(home string, now time.Time) (bool, error) {
	staged := home + restoreDirSuffix
	raw, err := os.ReadFile(filepath.Join(staged, "restore.json"))
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var plan restorePlan
	if err := json.Unmarshal(raw, &plan); err != nil || plan.Version != 1 {
		// An unreadable plan cannot be applied safely; leave everything as is.
		return false, fmt.Errorf("restore plan in %s is unreadable", staged)
	}
	stagedHome := filepath.Join(staged, "home")
	if fi, err := os.Stat(stagedHome); err != nil || !fi.IsDir() {
		return false, fmt.Errorf("staged restore has no home: %s", stagedHome)
	}
	stamp := now.Format("20060102-150405")
	if plan.Mode == "merge" {
		return true, applyMerge(home, staged, plan, stamp, now)
	}
	if plan.Mode == "import" {
		return true, applyImport(home, staged, plan, stamp, now)
	}
	archived := ""
	if _, err := os.Stat(home); err == nil {
		archived = home + ".archived-" + stamp
		if err := os.Rename(home, archived); err != nil {
			return false, fmt.Errorf("move the current data aside: %w", err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(home), 0o755); err != nil {
		rollbackRestore(home, archived)
		return false, err
	}
	if err := os.Rename(stagedHome, home); err != nil {
		rollbackRestore(home, archived)
		return false, fmt.Errorf("put the restored data in place: %w", err)
	}
	notice := restoredNotice{At: now.Format(time.RFC3339), Workspace: plan.Workspace, BackupAt: plan.CreatedAt, ArchivedTo: archived, ModelKeysMissing: plan.ModelKeysMissing}
	keepLocalOnly(home, archived)
	applyMoves(staged, plan, stamp, &notice)
	if b, err := json.MarshalIndent(notice, "", "  "); err == nil {
		if err := writeFileAtomic(filepath.Join(home, restoredNoticeName), string(b), 0o600); err != nil {
			log.Printf("restore: notice: %v", err)
		}
	}
	if err := os.RemoveAll(staged); err != nil {
		log.Printf("restore: clean up %s: %v", staged, err)
	}
	log.Printf("restore: applied backup into %s (old data in %s)", home, archived)
	return true, nil
}

func rollbackRestore(home, archived string) {
	if archived == "" {
		return
	}
	if _, err := os.Stat(home); err == nil {
		return
	}
	if err := os.Rename(archived, home); err != nil {
		log.Printf("restore: put the old data back: %v", err)
	}
}

func withinDir(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != "." && rel != ".." && !filepath.IsAbs(rel) && !startsWithParent(rel)
}

func startsWithParent(rel string) bool {
	return len(rel) >= 3 && rel[:2] == ".." && os.IsPathSeparator(rel[2])
}

// applyMerge swaps one part in: paths of this computer's copy move into the
// archive, the backup's take their place, the registry is merged.
func applyMerge(home, staged string, plan restorePlan, stamp string, now time.Time) error {
	archived := home + ".archived-" + stamp
	notice := restoredNotice{At: now.Format(time.RFC3339), Workspace: plan.Workspace, BackupAt: plan.CreatedAt, ArchivedTo: archived, ModelKeysMissing: plan.ModelKeysMissing}
	if err := os.MkdirAll(home, 0o755); err != nil {
		return err
	}
	aside := func(rel string) error {
		from, ok := homePath(home, rel)
		if !ok {
			return fmt.Errorf("unsafe path %q", rel)
		}
		if _, err := os.Lstat(from); err != nil {
			return nil
		}
		to := filepath.Join(archived, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			return err
		}
		return os.Rename(from, to)
	}
	for _, rel := range plan.Replace {
		if err := aside(rel); err != nil {
			log.Printf("restore: move %s aside: %v", rel, err)
		}
	}
	for _, rel := range plan.Incoming {
		from, ok := homePath(filepath.Join(staged, "home"), rel)
		to, ok2 := homePath(home, rel)
		if !ok || !ok2 {
			notice.FailedMoves = append(notice.FailedMoves, rel)
			continue
		}
		if _, err := os.Lstat(from); err != nil {
			continue
		}
		// Something by that name appeared after staging: keep it in the archive.
		if err := aside(rel); err != nil {
			log.Printf("restore: move %s aside: %v", rel, err)
		}
		err := os.MkdirAll(filepath.Dir(to), 0o755)
		if err == nil {
			err = os.Rename(from, to)
		}
		if err != nil {
			log.Printf("restore: put %s in place: %v", rel, err)
			notice.FailedMoves = append(notice.FailedMoves, rel)
		}
	}
	keepLocalOnly(home, archived)
	registryPath := filepath.Join(home, "storages", "workspace.json")
	if err := mergeRegistryFile(registryPath, plan.Registry); err != nil {
		log.Printf("restore: workspace list: %v", err)
		notice.FailedMoves = append(notice.FailedMoves, "storages/workspace.json")
	}
	applyMoves(staged, plan, stamp, &notice)
	if b, err := json.MarshalIndent(notice, "", "  "); err == nil {
		if err := writeFileAtomic(filepath.Join(home, restoredNoticeName), string(b), 0o600); err != nil {
			log.Printf("restore: notice: %v", err)
		}
	}
	if err := os.RemoveAll(staged); err != nil {
		log.Printf("restore: clean up %s: %v", staged, err)
	}
	log.Printf("restore: merged backup into %s (replaced data in %s)", home, archived)
	return nil
}

// homePath resolves a slash-separated path relative to base, refusing any that
// would leave it.
func homePath(base, rel string) (string, bool) {
	if rel == "" || filepath.IsAbs(rel) {
		return "", false
	}
	p := filepath.Join(base, filepath.FromSlash(rel))
	return p, withinDir(base, p)
}

// mergeRegistryFile applies registry changes to dsh's workspace list on disk.
func mergeRegistryFile(path string, c registryChanges) error {
	reg := map[string]any{}
	if b, err := os.ReadFile(path); err == nil {
		if err := json.Unmarshal(b, &reg); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	mergeRegistry(reg, c)
	b, err := json.MarshalIndent(reg, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, string(b), 0o600)
}

// mergeRegistry removes one part's sessions and workspaces (a workspace that
// still holds the other part's sessions stays) and adds the backup's; a
// workspace with the same id or the same path takes the union of sessions.
func mergeRegistry(reg map[string]any, c registryChanges) {
	if _, ok := reg["unit"]; !ok {
		reg["unit"] = map[string]any{"name": "workspace", "version": 2}
	}
	global := childMap(reg, "global")
	if _, ok := global["initialized"]; !ok {
		global["initialized"] = true
	}
	tables := childMap(reg, "tables")
	workspaces := childMap(tables, "workspaces")
	removedSessions := setOf(c.RemoveSessionIDs)
	removeWorkspace := setOf(c.RemoveWorkspaceIDs)
	for id, raw := range workspaces {
		entry, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		left := withoutIDs(stringList(entry["sessionIds"]), removedSessions)
		entry["sessionIds"] = left
		if removeWorkspace[id] && len(left) == 0 {
			delete(workspaces, id)
		}
	}
	order := withoutIDs(stringList(global["workspaceIds"]), map[string]bool{})
	kept := []string{}
	for _, id := range order {
		if _, ok := workspaces[id]; ok {
			kept = append(kept, id)
		}
	}
	order = kept
	global["archivedSessionIds"] = withoutIDs(stringList(global["archivedSessionIds"]), removedSessions)
	global["pinnedSessionIds"] = withoutIDs(stringList(global["pinnedSessionIds"]), removedSessions)

	byPath := map[string]string{}
	for id, raw := range workspaces {
		if entry, ok := raw.(map[string]any); ok {
			if p, ok := entry["path"].(string); ok && p != "" {
				byPath[p] = id
			}
		}
	}
	addIDs := make([]string, 0, len(c.AddWorkspaces))
	addIDs = append(addIDs, c.WorkspaceOrder...)
	for id := range c.AddWorkspaces {
		if !hasID(addIDs, id) {
			addIDs = append(addIDs, id)
		}
	}
	for _, id := range addIDs {
		entry, ok := c.AddWorkspaces[id]
		if !ok {
			continue
		}
		target := id
		if _, exists := workspaces[id]; !exists {
			if p, ok := entry["path"].(string); ok {
				if other, ok := byPath[p]; ok {
					target = other
				}
			}
		}
		incoming := stringList(entry["sessionIds"])
		if existing, ok := workspaces[target].(map[string]any); ok {
			existing["sessionIds"] = unionIDs(stringList(existing["sessionIds"]), incoming)
			continue
		}
		copied := map[string]any{}
		for k, v := range entry {
			copied[k] = v
		}
		copied["sessionIds"] = incoming
		workspaces[target] = copied
		if p, ok := copied["path"].(string); ok && p != "" {
			byPath[p] = target
		}
		if !hasID(order, target) {
			order = append(order, target)
		}
	}
	global["workspaceIds"] = order
	global["archivedSessionIds"] = unionIDs(stringList(global["archivedSessionIds"]), c.ArchivedSessionIDs)
	global["pinnedSessionIds"] = unionIDs(stringList(global["pinnedSessionIds"]), c.PinnedSessionIDs)
}

func childMap(parent map[string]any, key string) map[string]any {
	if m, ok := parent[key].(map[string]any); ok {
		return m
	}
	m := map[string]any{}
	parent[key] = m
	return m
}

func stringList(v any) []string {
	out := []string{}
	list, _ := v.([]any)
	for _, item := range list {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	if typed, ok := v.([]string); ok {
		out = append(out, typed...)
	}
	return out
}

func setOf(list []string) map[string]bool {
	m := make(map[string]bool, len(list))
	for _, s := range list {
		m[s] = true
	}
	return m
}

func withoutIDs(list []string, drop map[string]bool) []string {
	out := []string{}
	for _, s := range list {
		if !drop[s] {
			out = append(out, s)
		}
	}
	return out
}

func unionIDs(a, b []string) []string {
	out := append([]string{}, a...)
	for _, s := range b {
		if !hasID(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func hasID(list []string, s string) bool {
	for _, item := range list {
		if item == s {
			return true
		}
	}
	return false
}

// applyMoves puts the backup's work folders in place, moving a folder already
// at a target aside first.
func applyMoves(staged string, plan restorePlan, stamp string, notice *restoredNotice) {
	for _, m := range plan.Moves {
		from := filepath.Join(staged, filepath.FromSlash(m.From))
		if !filepath.IsAbs(m.To) || !withinDir(staged, from) {
			notice.FailedMoves = append(notice.FailedMoves, m.To)
			continue
		}
		if _, err := os.Stat(m.To); err == nil {
			aside := m.To + ".archived-" + stamp
			if err := os.Rename(m.To, aside); err != nil {
				log.Printf("restore: move %s aside: %v", m.To, err)
				notice.FailedMoves = append(notice.FailedMoves, m.To)
				continue
			}
			notice.MovedAside = append(notice.MovedAside, aside)
		}
		err := os.MkdirAll(filepath.Dir(m.To), 0o755)
		if err == nil {
			err = os.Rename(from, m.To)
		}
		if err != nil {
			log.Printf("restore: put %s in place: %v", m.To, err)
			notice.FailedMoves = append(notice.FailedMoves, m.To)
		}
	}
}

// keepLocalOnly moves this computer's secrets, IM bindings and browser data
// back from the archive into the restored home, where the backup had none.
func keepLocalOnly(home, archived string) {
	if archived == "" {
		return
	}
	for _, rel := range localOnlyPaths {
		from := filepath.Join(archived, filepath.FromSlash(rel))
		to := filepath.Join(home, filepath.FromSlash(rel))
		if _, err := os.Lstat(from); err != nil {
			continue
		}
		if _, err := os.Lstat(to); err == nil {
			continue
		}
		err := os.MkdirAll(filepath.Dir(to), 0o755)
		if err == nil {
			err = os.Rename(from, to)
		}
		if err != nil {
			log.Printf("restore: keep %s: %v", rel, err)
		}
	}
}
