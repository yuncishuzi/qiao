package app

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAppIconPathsMatchSVG(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "build", "appicon.svg"))
	if err != nil {
		t.Fatal(err)
	}
	svg := string(b)
	for name, d := range map[string]string{"tile": appIconTilePath, "Q": appIconQPath} {
		if !strings.Contains(svg, `d="`+d+`"`) {
			t.Errorf("the %s path is not build/appicon.svg's", name)
		}
	}
	if !strings.Contains(svg, `transform="matrix(0.01362 0 0 0.01362 7.369 16.276)"`) {
		t.Error("the Q's transform is not build/appicon.svg's")
	}
	if !strings.Contains(svg, `viewBox="0.815 1.815 22.37 22.37"`) {
		t.Error("the viewBox is not build/appicon.svg's")
	}
}

func TestParseAppIconChoice(t *testing.T) {
	good := []string{
		`{"style":"qiao","look":"auto","dark":true}`,
		`{"style":"qiao","look":"light"}`,
		`{"style":"tint","look":"dark","tint":{"light":"#96502c","dark":"#6e3a1f"}}`,
	}
	for _, raw := range good {
		if _, ok := parseAppIconChoice(raw); !ok {
			t.Errorf("%s: not accepted", raw)
		}
	}
	bad := []string{
		``, `nope`, `{"style":"qiao"}`, `{"style":"x","look":"auto"}`, `{"style":"qiao","look":"dim"}`,
		`{"style":"tint","look":"auto"}`,
		`{"style":"tint","look":"auto","tint":{"light":"#96502c","dark":"red"}}`,
		`{"style":"tint","look":"auto","tint":{"light":"96502c","dark":"#6e3a1f"}}`,
	}
	for _, raw := range bad {
		if _, ok := parseAppIconChoice(raw); ok {
			t.Errorf("%s: accepted", raw)
		}
	}
}

func TestAppIconChoiceSpec(t *testing.T) {
	tint := `"tint":{"light":"#96502c","dark":"#6e3a1f"}`
	cases := []struct {
		raw  string
		want appIconSpec
	}{
		{`{"style":"qiao","look":"auto","dark":true}`, appIconSpec{Default: true}},
		{`{"style":"qiao","look":"dark"}`, appIconSpec{Default: true}},
		{`{"style":"qiao","look":"auto"}`, appIconSpec{Tile: appIconQiaoLightTile, Q: appIconQiaoLightQ}},
		{`{"style":"qiao","look":"light","dark":true}`, appIconSpec{Tile: appIconQiaoLightTile, Q: appIconQiaoLightQ}},
		{`{"style":"tint","look":"auto",` + tint + `}`, appIconSpec{Tile: color.NRGBA{0x96, 0x50, 0x2c, 0xff}, Q: appIconWhite}},
		{`{"style":"tint","look":"auto","dark":true,` + tint + `}`, appIconSpec{Tile: color.NRGBA{0x6e, 0x3a, 0x1f, 0xff}, Q: appIconWhite}},
		{`{"style":"tint","look":"dark",` + tint + `}`, appIconSpec{Tile: color.NRGBA{0x6e, 0x3a, 0x1f, 0xff}, Q: appIconWhite}},
	}
	for _, c := range cases {
		choice, ok := parseAppIconChoice(c.raw)
		if !ok {
			t.Fatalf("%s: not accepted", c.raw)
		}
		if got := choice.spec(); got != c.want {
			t.Errorf("%s: spec %+v, want %+v", c.raw, got, c.want)
		}
	}
	if (appIconSpec{Default: true}).key() != "" {
		t.Error("the default icon has a file")
	}
	a := appIconSpec{Tile: appIconWhite, Q: appIconQiaoLightQ}
	b := appIconSpec{Tile: color.NRGBA{0x96, 0x50, 0x2c, 0xff}, Q: appIconWhite}
	if a.key() == b.key() || !strings.HasPrefix(a.key(), "qiao-") {
		t.Errorf("keys %q, %q", a.key(), b.key())
	}
}

func TestHandleAppIconMessage(t *testing.T) {
	old := shellPrefsFile
	shellPrefsFile = filepath.Join(t.TempDir(), "shell-prefs.json")
	refreshed := make(chan string, 4)
	oldRefresh := appIconRefresh
	appIconRefresh = func(why string) { refreshed <- why }
	t.Cleanup(func() { shellPrefsFile = old; appIconRefresh = oldRefresh })

	if handleAppIconMessage("qiao:backdrop:on") {
		t.Fatal("took another message")
	}
	if !handleAppIconMessage(`qiao:app-icon:{"style":"bogus"}`) {
		t.Fatal("a bad value must still be taken (dropped)")
	}
	if got := cachedShellPref(shellPrefAppIcon); got != "" {
		t.Fatalf("stored a bad value: %q", got)
	}
	if !storedAppIconSpec().Default {
		t.Fatal("no pref must be the default icon")
	}
	msg := `{"style":"tint","look":"auto","dark":false,"tint":{"light":"#96502c","dark":"#6e3a1f"},"extra":1}`
	if !handleAppIconMessage(appIconMessagePrefix + msg) {
		t.Fatal("not taken")
	}
	if why := <-refreshed; why != "setting" {
		t.Fatalf("refresh %q", why)
	}
	var stored map[string]any
	if err := json.Unmarshal([]byte(cachedShellPref(shellPrefAppIcon)), &stored); err != nil {
		t.Fatal(err)
	}
	if stored["style"] != "tint" || stored["extra"] != nil {
		t.Fatalf("stored %v", stored)
	}
	if got := storedAppIconSpec(); got.Default || got.Tile != (color.NRGBA{0x96, 0x50, 0x2c, 0xff}) {
		t.Fatalf("spec %+v", got)
	}
}

func TestParsePathRejectsOtherCommands(t *testing.T) {
	if _, err := parsePath("M0 0A1 1 0 0 1 2 2Z"); err == nil {
		t.Fatal("arc accepted")
	}
	segs, err := parsePath("M0 0L10 0 10 10Z")
	if err != nil {
		t.Fatal(err)
	}
	if len(segs) != 4 || segs[2].cmd != 'L' {
		t.Fatalf("implicit line-to: %+v", segs)
	}
}

// at reads a pixel at the user-space point (x, y) of appicon.svg.
func iconPixel(t *testing.T, size int, layout appIconLayout, spec appIconSpec, x, y float64) color.NRGBA {
	t.Helper()
	img := renderAppIcon(size, layout, spec)
	x0, y0, side := appIconView(layout)
	px := int((x - x0) / side * float64(size))
	py := int((y - y0) / side * float64(size))
	return img.NRGBAAt(px, py)
}

func TestRenderAppIcon(t *testing.T) {
	spec := appIconSpec{Tile: color.NRGBA{0x96, 0x50, 0x2c, 0xff}, Q: appIconWhite}
	for _, layout := range []appIconLayout{appIconLayoutMac, appIconLayoutWindows} {
		// Inside the tile, away from the Q.
		if got := iconPixel(t, 128, layout, spec, 6, 8); got != spec.Tile {
			t.Errorf("layout %d: tile pixel %v", layout, got)
		}
		// The middle of the Q's left stroke: font x ≈ 120, y ≈ -345.
		qx, qy := appIconQTransform[0]*120+appIconQTransform[4], appIconQTransform[3]*-345+appIconQTransform[5]
		if got := iconPixel(t, 128, layout, spec, qx, qy); got != spec.Q {
			t.Errorf("layout %d: Q pixel %v", layout, got)
		}
		// The Q's counter shows the tile.
		cx, cy := appIconQTransform[0]*340+appIconQTransform[4], appIconQTransform[3]*-345+appIconQTransform[5]
		if got := iconPixel(t, 128, layout, spec, cx, cy); got != spec.Tile {
			t.Errorf("layout %d: counter pixel %v", layout, got)
		}
		img := renderAppIcon(64, layout, spec)
		if a := img.NRGBAAt(0, 0).A; a != 0 {
			t.Errorf("layout %d: corner alpha %d", layout, a)
		}
	}
	// macOS keeps the grid's margin; Windows fills the canvas.
	mac := renderAppIcon(100, appIconLayoutMac, spec)
	win := renderAppIcon(100, appIconLayoutWindows, spec)
	if mac.NRGBAAt(50, 5).A != 0 || win.NRGBAAt(50, 5).A != 255 {
		t.Errorf("top edge alpha mac %d, windows %d", mac.NRGBAAt(50, 5).A, win.NRGBAAt(50, 5).A)
	}
}

func TestEnsureAppIconFiles(t *testing.T) {
	old := appIconDirOverride
	appIconDirOverride = t.TempDir()
	t.Cleanup(func() { appIconDirOverride = old })
	spec := appIconSpec{Tile: appIconQiaoLightTile, Q: appIconQiaoLightQ}

	pngPath, err := ensureAppIconFile(spec, ".png")
	if err != nil {
		t.Fatal(err)
	}
	f, _ := os.ReadFile(pngPath)
	img, err := png.Decode(bytes.NewReader(f))
	if err != nil || img.Bounds().Dx() != appIconPNGSize {
		t.Fatalf("png: %v %v", err, img)
	}

	icoPath, err := ensureAppIconFile(spec, ".ico")
	if err != nil {
		t.Fatal(err)
	}
	ico, _ := os.ReadFile(icoPath)
	var hdr [3]uint16
	_ = binary.Read(bytes.NewReader(ico), binary.LittleEndian, &hdr)
	if hdr != [3]uint16{0, 1, uint16(len(appIconICOSizes))} {
		t.Fatalf("ico header %v", hdr)
	}
	for i, size := range appIconICOSizes {
		e := ico[6+16*i:]
		w := int(e[0])
		if w == 0 {
			w = 256
		}
		n := binary.LittleEndian.Uint32(e[8:])
		off := binary.LittleEndian.Uint32(e[12:])
		frame, err := png.Decode(bytes.NewReader(ico[off : off+n]))
		if err != nil || w != size || frame.Bounds().Dx() != size {
			t.Fatalf("frame %d: %v, %d, %v", i, err, w, frame)
		}
	}

	// A second call reuses the file; prune keeps only the named one.
	if again, _ := ensureAppIconFile(spec, ".png"); again != pngPath {
		t.Fatalf("new path %s", again)
	}
	pruneAppIconFiles(filepath.Base(icoPath))
	if _, err := os.Stat(pngPath); !os.IsNotExist(err) {
		t.Fatal("png not pruned")
	}
	if _, err := os.Stat(icoPath); err != nil {
		t.Fatal("ico pruned")
	}
}
