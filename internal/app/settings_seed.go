package app

import (
	"os"
	"path/filepath"
	"strings"
)

// profileDefault is a dsh setting Qiao starts users on instead of dsh's own
// default. It is written once into the web profile's patch, the same file the
// Settings page saves to, so a later choice there replaces it.
//
// It must not go in qiao.patch.yml: that file is a --patch overlay layered
// above the profile patch, and dsh's config editor refuses (and the Settings
// page snaps back on) any change an overlay would override.
type profileDefault struct {
	// Row is the loader entry id, Key the config field under it.
	Row, Key, Value string
}

var profileDefaults = []profileDefault{
	// Enter while the agent runs (设置 → 通用 → 繁忙时的发送行为): Steer (插话
	// 发送) instead of dsh's default Queue. A steered message reaches the
	// model at the next step boundary, after the running tool call ends, so
	// a running shell is not interrupted; Queue waits for the whole turn to
	// end. Cmd/Ctrl+Enter still sends the other way.
	{Row: "ui-conversation", Key: "busyEnter", Value: "steer"},
	// 设置 → 对话 → 收起后显示的回复 → 仅最终回答 (user 2026-12-03): a
	// finished turn folds its reasoning, tool groups AND the in-between
	// replies under the 「已完成，用时 N 秒」 header, so only the final answer
	// stays; expanding shows everything in order. With dsh's default (all)
	// the in-between replies stayed while the 「执行工具 N 次」 groups between
	// them vanished.
	//
	// 工作步骤展示 (transcriptView) needs no seed: dsh's web default "detailed"
	// is turned into Qiao's own 详细 (standard + running groups open) by
	// dsh-qiao-settings' watchTranscript (user 2026-12-03).
	{Row: "ui-chat", Key: "foldedReplies", Value: "final"},
}

// profileDefaultsMarker records, one "row.key" per line, the defaults already
// written to this home's profile, so each is offered only once even if dsh
// later drops the row (it does when a saved config equals the inherited one).
func profileDefaultsMarker(home string) string {
	return filepath.Join(webProfileDir(home), ".qiao-defaults")
}

// seedProfileDefaults writes each profileDefaults entry not yet seeded in
// home into its web profile patch: a new row, or the key added to the row the
// user already has (dsh writes rows for other fields, e.g. ui-chat's
// performanceUsage). A key the row already has is left alone (whatever they
// saved wins). Either way the entry is marked as seeded.
func seedProfileDefaults(home string) error {
	markerPath := profileDefaultsMarker(home)
	markerRaw, err := os.ReadFile(markerPath)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	seeded := map[string]bool{}
	for _, line := range strings.Split(string(markerRaw), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			seeded[line] = true
		}
	}
	var pending []profileDefault
	for _, d := range profileDefaults {
		if !seeded[d.Row+"."+d.Key] {
			pending = append(pending, d)
		}
	}
	if len(pending) == 0 {
		return nil
	}
	if err := os.MkdirAll(webProfileDir(home), 0o755); err != nil {
		return err
	}
	patchPath := webProfilePatchPath(home)
	raw, err := os.ReadFile(patchPath)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	text := string(raw)
	var block strings.Builder
	rows := map[string][]profileDefault{}
	var order []string
	for _, d := range pending {
		if patchHasRow(text, d.Row) {
			text = addRowConfigKey(text, d.Row, d.Key, d.Value)
			continue
		}
		if _, ok := rows[d.Row]; !ok {
			order = append(order, d.Row)
		}
		rows[d.Row] = append(rows[d.Row], d)
	}
	for _, row := range order {
		block.WriteString("- id: " + row + "\n  config:\n")
		for _, d := range rows[row] {
			block.WriteString("    " + d.Key + ": " + d.Value + "\n")
		}
	}
	if block.Len() > 0 {
		if err := appendPatchBlock(patchPath, text, block.String()); err != nil {
			return err
		}
	} else if text != string(raw) {
		if err := writeFileAtomic(patchPath, text, 0o600); err != nil {
			return err
		}
	}
	marker := strings.TrimRight(string(markerRaw), "\n")
	for _, d := range pending {
		if marker != "" {
			marker += "\n"
		}
		marker += d.Row + "." + d.Key
	}
	return writeFileAtomic(markerPath, marker+"\n", 0o644)
}

// patchHasRow reports whether the patch text has a top-level entry row
// (not an `insert:` row) with the given id, wherever `id:` sits in the item.
func patchHasRow(text, rowID string) bool {
	var id string
	insert := false
	found := false
	flush := func() {
		if id == rowID && !insert {
			found = true
		}
		id, insert = "", false
	}
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		indent := len(line) - len(strings.TrimLeft(line, " \t"))
		body := trimmed
		if indent == 0 {
			flush()
			if !strings.HasPrefix(trimmed, "- ") {
				continue
			}
			body = strings.TrimSpace(trimmed[2:])
		} else if indent != 2 {
			continue
		}
		key, _, _ := strings.Cut(body, ":")
		switch strings.TrimSpace(key) {
		case "id":
			if v, ok := parseYAMLID(body); ok {
				id = v
			}
		case "insert":
			insert = true
		}
	}
	flush()
	return found
}

// addRowConfigKey adds `key: value` to the config of the top-level (non
// insert) row rowID in the patch text, unless that config already has the key
// or is written in flow style (`config: {...}`), which is left alone.
func addRowConfigKey(text, rowID, key, value string) string {
	lines := strings.Split(text, "\n")
	type item struct{ start, end int } // [start, end) line indexes
	var items []item
	for i, line := range lines {
		if strings.HasPrefix(line, "- ") || line == "-" {
			if len(items) > 0 {
				items[len(items)-1].end = i
			}
			items = append(items, item{start: i, end: len(lines)})
		} else if len(items) > 0 && strings.TrimSpace(line) != "" && !strings.HasPrefix(line, " ") && !strings.HasPrefix(line, "#") {
			// another top-level token ends the item
			items[len(items)-1].end = i
		}
	}
	for _, it := range items {
		// body lines of the item at indent 2 (the "- " line counts as indent 2)
		bodyKey := func(i int) (string, string, bool) {
			line := lines[i]
			if i == it.start {
				line = "  " + strings.TrimPrefix(line, "- ")
			}
			if strings.TrimSpace(line) == "" || strings.HasPrefix(strings.TrimSpace(line), "#") {
				return "", "", false
			}
			indent := len(line) - len(strings.TrimLeft(line, " "))
			if indent != 2 {
				return "", "", false
			}
			k, v, ok := strings.Cut(strings.TrimSpace(line), ":")
			return strings.TrimSpace(k), strings.TrimSpace(v), ok
		}
		id, insert, configAt := "", false, -1
		for i := it.start; i < it.end; i++ {
			k, v, ok := bodyKey(i)
			if !ok {
				continue
			}
			switch k {
			case "id":
				id = strings.Trim(v, `"'`)
			case "insert":
				insert = true
			case "config":
				if v != "" {
					configAt = -2 // flow style or scalar: leave alone
				} else if configAt != -2 {
					configAt = i
				}
			}
		}
		if id != rowID || insert || configAt == -2 {
			continue
		}
		if configAt < 0 {
			// no config yet: append one after the item's last content line
			last := it.start
			for i := it.start; i < it.end; i++ {
				if strings.TrimSpace(lines[i]) != "" {
					last = i
				}
			}
			out := append([]string{}, lines[:last+1]...)
			out = append(out, "  config:", "    "+key+": "+value)
			return strings.Join(append(out, lines[last+1:]...), "\n")
		}
		childIndent := -1
		for i := configAt + 1; i < it.end; i++ {
			t := strings.TrimSpace(lines[i])
			if t == "" || strings.HasPrefix(t, "#") {
				continue
			}
			indent := len(lines[i]) - len(strings.TrimLeft(lines[i], " "))
			if indent <= 2 {
				break
			}
			if childIndent < 0 {
				childIndent = indent
				// config holding a list or a bare scalar: not a map we can add to.
				if k, _, ok := strings.Cut(t, ":"); strings.HasPrefix(t, "-") || !ok || strings.ContainsAny(strings.TrimSpace(k), " \t") {
					return text
				}
			}
			if indent == childIndent {
				if k, _, ok := strings.Cut(t, ":"); ok && strings.TrimSpace(k) == key {
					return text
				}
			}
		}
		if childIndent < 0 {
			childIndent = 4
		}
		out := append([]string{}, lines[:configAt+1]...)
		out = append(out, strings.Repeat(" ", childIndent)+key+": "+value)
		return strings.Join(append(out, lines[configAt+1:]...), "\n")
	}
	return text
}
