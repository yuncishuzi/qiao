package app

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// hostPathsStub stands in for the page hostPathsJS runs in, with a clock
// the checks move by hand.
const hostPathsStub = `
var now = 1000, listeners = [];
Date.now = function(){ return now; };
globalThis.window = globalThis;
window.addEventListener = function(type, fn){ if (type === "drop") listeners.push(fn); };
`

// hostPathsChecks prints "ok" when every check passes.
const hostPathsChecks = `
function drop(){ listeners.forEach(function(fn){ fn(); }); }
function eq(got, want, what){ if (got !== want) throw new Error(what + ": got " + JSON.stringify(got) + ", want " + JSON.stringify(want)); }
var bridge = window.__DSH_HOST_PATHS__;
eq(typeof bridge.pathFor, "function", "bridge installed");
eq(bridge.pathFor({name: "a.txt"}), "", "nothing dragged yet");

window.__qiaoHostPaths(["/Users/me/docs/", "/Users/me/a.txt"], false);
now += 60000;
eq(bridge.pathFor({name: "docs"}), "/Users/me/docs", "folder while dragging");
eq(bridge.directoryFor({name: "docs"}), "/Users/me/docs", "directory recognized");
eq(bridge.directoryFor({name: "a.txt"}), "", "regular file is not a directory");
drop();
now += 500;
eq(bridge.pathFor({name: "a.txt"}), "/Users/me/a.txt", "file just after drop");
eq(bridge.pathFor({name: "b.txt"}), "", "unknown name");
now += 1000;
eq(bridge.pathFor({name: "a.txt"}), "", "expired after drop");

window.__qiaoHostPaths(["/x/same", "/y/same"], true);
eq(bridge.pathFor({name: "same"}), "", "ambiguous name");

window.__qiaoHostPaths(["/x/café/"], true);
eq(bridge.pathFor({name: "café"}), "/x/café", "NFD path, NFC name, trailing slash");

window.__qiaoHostPaths(["/x/a.txt"], false);
window.__qiaoHostPaths([], false);
eq(bridge.pathFor({name: "a.txt"}), "", "cleared when the drag leaves");
console.log("ok");
`

func TestHostPathsJS(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not installed")
	}
	script := filepath.Join(t.TempDir(), "hostpaths.js")
	if err := os.WriteFile(script, []byte(hostPathsStub+hostPathsJS+hostPathsChecks), 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command(node, script).CombinedOutput()
	if err != nil || string(out) != "ok\n" {
		t.Fatalf("hostPathsJS: %v\n%s", err, out)
	}
}
