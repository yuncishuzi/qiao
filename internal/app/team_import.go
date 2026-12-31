package app

// Bringing the personal workspace's local content into a team on the same
// computer (personal-to-team import design §5). dsh-qiao-backup stages it like
// a backup restore: <team home>.restore/home holds a copy of the personal home
// with its paths rewritten for the team home, and restore.json says mode
// "import". Here, right before the team's dsh starts, only what the team does
// not have yet goes in: each incoming unit (a session folder, a skill, a file,
// the whole Bot team) is skipped when something is already at its place, and
// the workspace list only gains entries. The Bot team goes in once: botMode
// "add" when the team had none, "replace" when it had only the empty one made
// on first open (moved into <home>.archived-<time>), "skip" otherwise.
//
// IM bindings move rather than copy (D5): when the team got a platform's
// configuration, the personal workspace's copy moves to
// integrations.moved/ there so the same bot is not connected twice. The
// personal dsh is not running at this point.

import (
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"
)

const (
	teamImportResultName = "qiao-import.json"
	imMovedDirName       = "integrations.moved"
)

type teamImportResult struct {
	At          string   `json:"at"`
	SourceOrgID string   `json:"sourceOrgId,omitempty"`
	BotMode     string   `json:"botMode"`
	Copied      int      `json:"copied"`
	Skipped     []string `json:"skipped,omitempty"`
	Failed      []string `json:"failed,omitempty"`
	IMMoved     []string `json:"imMoved,omitempty"`
	ArchivedTo  string   `json:"archivedTo,omitempty"`
	SourceHome  string   `json:"sourceHome,omitempty"`
	// ProfilesMerged: the personal plugins added to the team's profile
	// manifests (team_import_profile.go); present once that step ran.
	ProfilesMerged []string `json:"profilesMerged"`
	// KB is "pending" when the knowledge bases still have to be copied: that
	// needs the team's key, so the account menu does it once the team is open
	// and writes the outcome back here.
	KB string `json:"kb,omitempty"`
}

type imMovedNotice struct {
	At          string   `json:"at"`
	TargetOrgID string   `json:"targetOrgId"`
	Platforms   []string `json:"platforms"`
}

func applyImport(home, staged string, plan restorePlan, stamp string, now time.Time) error {
	stagedHome := filepath.Join(staged, "home")
	result := teamImportResult{At: now.Format(time.RFC3339), SourceOrgID: plan.SourceOrgID, SourceHome: plan.SourceHome, BotMode: plan.BotMode, ProfilesMerged: []string{}}
	if plan.KB {
		result.KB = "pending"
	}
	if err := os.MkdirAll(home, 0o755); err != nil {
		return err
	}
	bot := plan.BotMode == "add" || plan.BotMode == "replace"
	if bot {
		_, err := os.Stat(filepath.Join(home, "bot", "state.json"))
		switch {
		case err != nil:
			// Nothing there (any more): plain add.
		case plan.BotMode == "replace":
			archived := home + ".archived-" + stamp
			if err := os.MkdirAll(archived, 0o755); err == nil {
				err = os.Rename(filepath.Join(home, "bot"), filepath.Join(archived, "bot"))
				if err != nil {
					log.Printf("import: move the empty Bot team aside: %v", err)
					bot = false
				} else {
					result.ArchivedTo = archived
				}
			} else {
				bot = false
			}
		default:
			// The team made a Bot team after the import was staged: keep it.
			bot = false
		}
	}
	if !bot && plan.BotMode != "skip" {
		result.BotMode = "skip"
	}

	place := func(rel string) bool {
		from, ok := homePath(stagedHome, rel)
		to, ok2 := homePath(home, rel)
		if !ok || !ok2 {
			result.Failed = append(result.Failed, rel)
			return false
		}
		if _, err := os.Lstat(from); err != nil {
			return false
		}
		if _, err := os.Lstat(to); err == nil {
			result.Skipped = append(result.Skipped, rel)
			return false
		}
		err := os.MkdirAll(filepath.Dir(to), 0o755)
		if err == nil {
			err = os.Rename(from, to)
		}
		if err != nil {
			log.Printf("import: put %s in place: %v", rel, err)
			result.Failed = append(result.Failed, rel)
			return false
		}
		result.Copied++
		return true
	}
	for _, rel := range plan.Incoming {
		place(rel)
	}
	placed := map[string]bool{}
	if bot {
		for _, rel := range plan.BotIncoming {
			placed[rel] = place(rel)
		}
	}

	// The team's own profile manifest was skipped above; add the personal
	// plugins whose files just came in (team_import_profile.go).
	result.ProfilesMerged = append(result.ProfilesMerged, mergeImportedProfiles(home, stagedHome)...)

	registryPath := filepath.Join(home, "storages", "workspace.json")
	if err := mergeRegistryFile(registryPath, plan.Registry); err != nil {
		log.Printf("import: workspace list: %v", err)
		result.Failed = append(result.Failed, "storages/workspace.json")
	}
	if bot {
		if err := mergeRegistryFile(registryPath, plan.BotRegistry); err != nil {
			log.Printf("import: workspace list (Bot): %v", err)
		}
		result.IMMoved = moveIMAside(plan, placed, now)
	}

	if b, err := json.MarshalIndent(result, "", "  "); err == nil {
		if err := writeFileAtomic(filepath.Join(home, teamImportResultName), string(b), 0o600); err != nil {
			log.Printf("import: result: %v", err)
		}
	}
	if err := os.RemoveAll(staged); err != nil {
		log.Printf("import: clean up %s: %v", staged, err)
	}
	log.Printf("import: %d items from %s into %s (bot %s, %d skipped)", result.Copied, plan.SourceOrgID, home, result.BotMode, len(result.Skipped))
	return nil
}

// isWorkspaceHome reports whether dir has the shape of a workspace home:
// workspaces/<org id> (old, shared) or accounts/<account id>/<org id>.
func isWorkspaceHome(dir string) bool {
	parent := filepath.Dir(dir)
	if !validOrgID(filepath.Base(dir)) {
		return false
	}
	return filepath.Base(parent) == "workspaces" ||
		validOrgID(filepath.Base(parent)) && filepath.Base(filepath.Dir(parent)) == "accounts"
}

// moveIMAside moves the personal workspace's IM platform configurations the
// team took over to integrations.moved/, and notes where they went.
func moveIMAside(plan restorePlan, placed map[string]bool, now time.Time) []string {
	if plan.SourceHome == "" || len(plan.IMMove) == 0 {
		return nil
	}
	source := filepath.Clean(plan.SourceHome)
	if !isWorkspaceHome(source) {
		log.Printf("import: unexpected personal home %q; IM bindings not moved", plan.SourceHome)
		return nil
	}
	movedDir := filepath.Join(source, imMovedDirName)
	moved := []string{}
	for _, rel := range plan.IMMove {
		if !placed[rel] {
			continue
		}
		from, ok := homePath(source, rel)
		if !ok {
			continue
		}
		if _, err := os.Lstat(from); err != nil {
			continue
		}
		to := filepath.Join(movedDir, filepath.Base(from))
		if _, err := os.Lstat(to); err == nil {
			to = fmt.Sprintf("%s.%s", to, now.Format("20060102-150405"))
		}
		err := os.MkdirAll(movedDir, 0o700)
		if err == nil {
			err = os.Rename(from, to)
		}
		if err != nil {
			log.Printf("import: move %s aside in the personal workspace: %v", rel, err)
			continue
		}
		moved = append(moved, filepath.Base(from))
	}
	if len(moved) > 0 {
		notice := imMovedNotice{At: now.Format(time.RFC3339), TargetOrgID: plan.TargetOrgID, Platforms: moved}
		if b, err := json.MarshalIndent(notice, "", "  "); err == nil {
			if err := writeFileAtomic(filepath.Join(movedDir, "moved.json"), string(b), 0o600); err != nil {
				log.Printf("import: IM notice: %v", err)
			}
		}
	}
	return moved
}

// stagedRestoreMessage is the prep screen's line while a staged restore or
// import goes in.
func stagedRestoreMessage(home string) string {
	raw, err := os.ReadFile(filepath.Join(home+restoreDirSuffix, "restore.json"))
	if err == nil {
		var plan struct {
			Mode string `json:"mode"`
		}
		if json.Unmarshal(raw, &plan) == nil && plan.Mode == "import" {
			return currentUI().ImportingContent
		}
	}
	return currentUI().RestoringBackup
}
