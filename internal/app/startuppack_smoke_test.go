package app

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

// TestStartupPackRealDSH boots the real dsh web profile with Qiao's patch and
// plugins, without and with the startup pack, and with a corrupt one. Opt-in:
// QIAO_STARTUP_SMOKE_RT is a runtime of dsh.version (a copy whose path has a
// space and Chinese in it is the point), e.g.
//
//	QIAO_STARTUP_SMOKE_RT="/tmp/运行 时/dsh-runtime" go test -mod=mod -run TestStartupPackRealDSH -v ./internal/app/
//
// The pack, plugins and hook go under a temp config dir named the same way.
// Any output line saying a module or plugin failed to load fails the test;
// QIAO_STARTUP_SMOKE_OUT=<dir> keeps each boot's output there.
func TestStartupPackRealDSH(t *testing.T) {
	root := os.Getenv("QIAO_STARTUP_SMOKE_RT")
	if root == "" {
		t.Skip("set QIAO_STARTUP_SMOKE_RT to a dsh runtime")
	}
	base := filepath.Join(t.TempDir(), "配置 目录")
	t.Setenv("HOME", base)
	t.Setenv("APPDATA", base)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(base, "config"))
	t.Setenv("DSH_RUNTIME_DIR", root)
	old := startupPackEnabled
	startupPackEnabled = true
	t.Cleanup(func() { startupPackEnabled = old })
	_ = os.Remove(startupPackPath())
	_ = os.Remove(startupPackBadPath())

	if err := writeLaunchPatch(); err != nil {
		t.Fatal(err)
	}
	began := time.Now()
	if err := buildStartupPackFromDir(root); err != nil {
		t.Fatal(err)
	}
	t.Logf("pack built in %s", time.Since(began).Round(time.Millisecond))
	src := resolvedDSH{Kind: sourceCache, Path: root}
	ready := regexp.MustCompile(`dsh web: \S+`)
	loadFailure := regexp.MustCompile(`(?i)failed to load|cannot find module|ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED|ENOENT`)
	boot := func(name string, pack bool) (time.Duration, string) {
		t.Helper()
		argv := runtimeNodeCommand(root)
		var packEnv []string
		if pack {
			var id string
			argv, packEnv, id = withStartupPack(context.Background(), argv, src)
			if id == "" {
				t.Fatalf("%s: pack not used", name)
			}
		}
		home := filepath.Join(base, "dsh home "+strings.ReplaceAll(name, " ", "-"))
		if err := os.MkdirAll(home, 0o755); err != nil {
			t.Fatal(err)
		}
		env := []string{}
		for _, e := range withoutNodeOptions(os.Environ()) {
			k, _, _ := strings.Cut(e, "=")
			if strings.HasPrefix(k, "DSH_") || strings.HasPrefix(k, "QIAO_") || strings.HasPrefix(k, "KB_") {
				continue
			}
			env = append(env, e)
		}
		env = append(env, "DSH_HOME="+home, "KB_BASE_URL=http://127.0.0.1:9", "KB_API_KEY=kb_live_demo", "QIAO_VERSION=0.0.0-smoke")
		env = append(env, packEnv...)
		cmd := exec.Command(argv[0], argv[1:]...)
		cmd.Env = env
		cmd.Dir = base
		pr, pw, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		cmd.Stdout, cmd.Stderr = pw, pw
		start := time.Now()
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		pw.Close()
		defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
		lines := make(chan string, 1024)
		go func() {
			sc := bufio.NewScanner(pr)
			sc.Buffer(make([]byte, 64*1024), 1<<20)
			for sc.Scan() {
				lines <- sc.Text()
			}
			close(lines)
		}()
		var out *os.File
		if dir := os.Getenv("QIAO_STARTUP_SMOKE_OUT"); dir != "" {
			if out, err = os.Create(filepath.Join(dir, strings.ReplaceAll(name, " ", "-")+".log")); err != nil {
				t.Fatal(err)
			}
			defer out.Close()
		}
		var took time.Duration
		var stats string
		deadline := time.After(120 * time.Second)
		var tail []string
		for {
			select {
			case line, ok := <-lines:
				if !ok {
					t.Fatalf("%s: dsh exited; last output:\n%s", name, strings.Join(tail, "\n"))
				}
				tail = append(tail, line)
				if len(tail) > 30 {
					tail = tail[1:]
				}
				if out != nil {
					fmt.Fprintln(out, line)
				}
				// A plugin that does not load (a file the runtime lacks, a
				// link that leads nowhere) is not worth a pass.
				if loadFailure.MatchString(line) {
					t.Errorf("%s: %s", name, line)
				}
				if startupPackLogLine(line) {
					stats = line
				}
				if took == 0 && ready.MatchString(line) {
					took = time.Since(start)
					if !pack {
						return took, ""
					}
				}
				if took != 0 && stats != "" {
					return took, stats
				}
			case <-deadline:
				t.Fatalf("%s: no ready/stats line; last output:\n%s", name, strings.Join(tail, "\n"))
			}
		}
	}

	for i := 0; i < 2; i++ {
		d, _ := boot("no pack", false)
		t.Logf("no pack: ready in %s", d.Round(time.Millisecond))
	}
	for i := 0; i < 2; i++ {
		d, stats := boot("pack", true)
		t.Logf("pack: ready in %s; %s", d.Round(time.Millisecond), stats)
		if !strings.Contains(stats, " hit, resolves ") {
			t.Fatalf("stats: %s", stats)
		}
	}

	// A client update (only the plugins hash differs): the rebuild reuses the
	// runtime part of the old pack.
	h, err := readStartupPackHeader(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	stale, _ := os.ReadFile(startupPackPath())
	hb := []byte(`"plugins":"` + h.Plugins + `"`)
	stale = []byte(strings.Replace(string(stale), string(hb), `"plugins":"`+strings.Repeat("0", len(h.Plugins))+`"`, 1))
	if err := os.WriteFile(startupPackPath(), stale, 0o644); err != nil {
		t.Fatal(err)
	}
	began = time.Now()
	if err := buildStartupPackFromDir(root); err != nil {
		t.Fatal(err)
	}
	t.Logf("pack rebuilt after a plugins change in %s", time.Since(began).Round(time.Millisecond))

	// Corrupt body: the hook turns itself off and dsh comes up from disk.
	b, err := os.ReadFile(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	b[len(b)/2] ^= 0x01
	if err := os.WriteFile(startupPackPath(), b, 0o644); err != nil {
		t.Fatal(err)
	}
	d, stats := boot("corrupt pack", true)
	t.Logf("corrupt pack: ready in %s; %s", d.Round(time.Millisecond), stats)
	if !strings.Contains(stats, "off: pack checksum mismatch") {
		t.Fatalf("corrupt pack stats: %s", stats)
	}
}
