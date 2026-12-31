package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteLaunchPatchInstallsPlugins(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("APPDATA", home)
	t.Setenv("XDG_CONFIG_HOME", "")
	kb := filepath.Join(pluginsDir(), "dsh-qiao-skills")
	stale := filepath.Join(kb, "stale.js")
	if err := os.MkdirAll(kb, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stale, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(legacyKBPluginDir(), 0o755); err != nil {
		t.Fatal(err)
	}

	if err := writeLaunchPatch(); err != nil {
		t.Fatal(err)
	}

	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json", "lib/manage.js", "skills/skill-creator/SKILL.md"} {
		if _, err := os.Stat(filepath.Join(kb, name)); err != nil {
			t.Errorf("plugin file %s: %v", name, err)
		}
	}
	brand := filepath.Join(pluginsDir(), "dsh-qiao-brand")
	account := filepath.Join(pluginsDir(), "dsh-qiao-account")
	model := filepath.Join(pluginsDir(), "dsh-qiao-model")
	for _, dir := range []string{brand, account, model} {
		for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json"} {
			if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
				t.Errorf("plugin file %s: %v", filepath.Join(filepath.Base(dir), name), err)
			}
		}
	}
	connectors := filepath.Join(pluginsDir(), "dsh-qiao-connectors")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json", "lib/cli.js", "lib/tools.js", "lib/guides.js", "skills/dingtalk/SKILL.md", "skills/feishu/SKILL.md", "skills/wecom/SKILL.md", "skills/tencent-meeting/SKILL.md"} {
		if _, err := os.Stat(filepath.Join(connectors, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-connectors", name), err)
		}
	}
	logPlugin := filepath.Join(pluginsDir(), "dsh-qiao-log")
	for _, name := range []string{"index.js", "package.json", "lib/forward.js"} {
		if _, err := os.Stat(filepath.Join(logPlugin, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-log", name), err)
		}
	}
	skills := filepath.Join(pluginsDir(), "dsh-qiao-skills")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json", "lib/manage.js", "skills/skill-creator/SKILL.md"} {
		if _, err := os.Stat(filepath.Join(skills, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-skills", name), err)
		}
	}
	extensions := filepath.Join(pluginsDir(), "dsh-qiao-extensions")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json"} {
		if _, err := os.Stat(filepath.Join(extensions, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-extensions", name), err)
		}
	}
	annotate := filepath.Join(pluginsDir(), "dsh-qiao-annotate")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json"} {
		if _, err := os.Stat(filepath.Join(annotate, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-annotate", name), err)
		}
	}
	browser := filepath.Join(pluginsDir(), "dsh-qiao-browser")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json", "lib/tools.js", "skills/sidebar-browser/SKILL.md"} {
		if _, err := os.Stat(filepath.Join(browser, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-browser", name), err)
		}
	}
	im := filepath.Join(pluginsDir(), "qiao-im")
	for _, name := range []string{"lib/index.js", "lib/client.js", "package.json", "locale/zh.json", "LICENSE"} {
		if _, err := os.Stat(filepath.Join(im, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("qiao-im", name), err)
		}
	}
	qiaoBot := filepath.Join(pluginsDir(), "qiao-bot")
	for _, name := range []string{"index.js", "office.js", "src/office/skills/office/SKILL.md", "src/office/skills/office-tools/SKILL.md", "src/dsh/load.js", "vendor/deep-view/core/index.js", "package.json", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "README.md"} {
		if _, err := os.Stat(filepath.Join(qiaoBot, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("qiao-bot", name), err)
		}
	}
	bot := filepath.Join(pluginsDir(), "dsh-qiao-bot")
	for _, name := range []string{"index.js", "client.js", "package.json"} {
		if _, err := os.Stat(filepath.Join(bot, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-bot", name), err)
		}
	}
	video := filepath.Join(pluginsDir(), "dsh-qiao-video")
	for _, name := range []string{"index.js", "package.json", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "src/pipeline.js", "src/tool-defs.js", "src/sensevoice/engine.js", "src/sensevoice/worker.mjs"} {
		if _, err := os.Stat(filepath.Join(video, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-video", name), err)
		}
	}
	suggest := filepath.Join(pluginsDir(), "dsh-qiao-suggest")
	for _, name := range []string{"index.js", "core.js", "ideas.js", "client.js", "package.json", "locale/zh.json"} {
		if _, err := os.Stat(filepath.Join(suggest, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-suggest", name), err)
		}
	}
	move := filepath.Join(pluginsDir(), "dsh-qiao-move")
	for _, name := range []string{"index.js", "core.js", "client.js", "package.json", "locale/zh.json", "locale/en.json"} {
		if _, err := os.Stat(filepath.Join(move, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-move", name), err)
		}
	}
	settings := filepath.Join(pluginsDir(), "dsh-qiao-settings")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json", "locale/en.json"} {
		if _, err := os.Stat(filepath.Join(settings, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-settings", name), err)
		}
	}
	heatmap := filepath.Join(pluginsDir(), "dsh-qiao-heatmap")
	for _, name := range []string{"index.js", "core.js", "sync.js", "client.js", "package.json", "locale/zh.json"} {
		if _, err := os.Stat(filepath.Join(heatmap, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-heatmap", name), err)
		}
	}
	chat := filepath.Join(pluginsDir(), "dsh-qiao-chat")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json", "locale/en.json"} {
		if _, err := os.Stat(filepath.Join(chat, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-chat", name), err)
		}
	}
	composer := filepath.Join(pluginsDir(), "dsh-qiao-composer")
	for _, name := range []string{"index.js", "client.js", "package.json", "locale/zh.json", "locale/en.json"} {
		if _, err := os.Stat(filepath.Join(composer, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-composer", name), err)
		}
	}
	search := filepath.Join(pluginsDir(), "dsh-qiao-search")
	for _, name := range []string{"index.js", "core.js", "files.js", "client.js", "package.json", "locale/zh.json"} {
		if _, err := os.Stat(filepath.Join(search, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-search", name), err)
		}
	}
	deepView := filepath.Join(pluginsDir(), "dsh-qiao-deep-view")
	for _, name := range []string{"index.js", "client.js", "package.json", "LICENSE"} {
		if _, err := os.Stat(filepath.Join(deepView, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("dsh-qiao-deep-view", name), err)
		}
	}
	bsk := filepath.Join(pluginsDir(), "browser-skill")
	for _, name := range []string{"qiao-entry.mjs", "lib/index.mjs", "lib/skill-content.generated.mjs", "qiao-dsh.mjs", "qiao-browser.mjs", "package.json", "skill/SKILL.md", "LICENSE"} {
		if _, err := os.Stat(filepath.Join(bsk, name)); err != nil {
			t.Errorf("plugin file %s: %v", filepath.Join("browser-skill", name), err)
		}
	}
	// skill-office reads these through assetRoot, not from the runtime (whose
	// published zips may lack them).
	officeSkills := filepath.Join(pluginsDir(), "dsh-office-skills")
	for _, name := range []string{"office"} {
		if _, err := os.Stat(filepath.Join(officeSkills, name, "SKILL.md")); err != nil {
			t.Errorf("office skill %s: %v", name, err)
		}
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Errorf("stale plugin file kept: %v", err)
	}
	if _, err := os.Stat(legacyKBPluginDir()); !os.IsNotExist(err) {
		t.Errorf("legacy kb-plugin dir kept: %v", err)
	}
	patch, err := os.ReadFile(launchPatchPath())
	if err != nil {
		t.Fatal(err)
	}
	entry := filepath.ToSlash(filepath.Join(kb, "index.js"))
	if !strings.Contains(string(patch), "name: '"+entry+"'") {
		t.Errorf("patch does not load the skills plugin from %s", entry)
	}
	for _, entry := range []string{
		filepath.Join(brand, "index.js"),
		filepath.Join(account, "index.js"),
		filepath.Join(model, "index.js"),
		filepath.Join(connectors, "index.js"),
		filepath.Join(skills, "index.js"),
		filepath.Join(extensions, "index.js"),
		filepath.Join(im, "lib", "index.js"),
		filepath.Join(bsk, "qiao-entry.mjs"),
		filepath.Join(qiaoBot, "index.js"),
		filepath.Join(bot, "index.js"),
		filepath.Join(deepView, "index.js"),
	} {
		entry = filepath.ToSlash(entry)
		if !strings.Contains(string(patch), "name: '"+entry+"'") {
			t.Errorf("patch does not load %s", entry)
		}
	}
	if !strings.Contains(string(patch), "assetRoot: '"+filepath.ToSlash(officeSkills)+"'") {
		t.Errorf("patch does not point skill-office at %s", officeSkills)
	}
	if strings.Contains(string(patch), pluginsDirToken) {
		t.Error("placeholder left in patch")
	}
}

// The About page draws build/appicon.svg from a copy inside the brand plugin;
// a new icon has to be copied there too.
func TestBrandPluginCarriesAppIcon(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "build", "appicon.svg"))
	if err != nil {
		t.Fatal(err)
	}
	icon := string(src)
	icon = strings.TrimSpace(icon[strings.Index(icon, "<svg"):])
	var buf strings.Builder
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(icon); err != nil {
		t.Fatal(err)
	}
	quoted := strings.TrimSpace(buf.String())
	client, err := plugins.ReadFile("plugins/dsh-qiao-brand/client.js")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(client), "const APP_ICON = "+quoted+";") {
		t.Fatal("dsh-qiao-brand/client.js does not embed the current build/appicon.svg")
	}
}

// dsh's settings shell (ui-settings-general) is replaced by dsh-qiao-settings,
// and the DeepSeek "Preview Notice" is an onboarding step of ui-settings-models.
// Both rows must stay off: with ui-settings-models on, the notice would pop up
// at first start again (Qiao no longer marks it read: the field that did,
// ui-settings-general's welcomeNoticeVersion, went with dsh's shell), so turning
// it on means dealing with the notice again first.
func TestSettingsShellRowsOff(t *testing.T) {
	for _, row := range []string{"- id: ui-settings-general\n  disabled: true\n", "- id: ui-settings-models\n  disabled: true\n"} {
		if !strings.Contains(string(launchPatch), row) {
			t.Fatalf("patch lost %q", row)
		}
	}
}
