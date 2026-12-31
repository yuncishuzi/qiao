package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"log"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// 设置 → 外观 「应用图标」: the icon Qiao shows in the Dock (macOS) or on its
// windows, the taskbar and its own shortcuts (Windows). Two styles, each in a
// light and a dark look:
//
//	qiao  light: white tile, black Q    dark: build/appicon.svg as it is (the default)
//	tint  light: the palette's primary  dark: the same a shade darker; the Q white
//
// The page (dsh-qiao-settings) sends qiao:app-icon:<json> with the style, the
// look (auto, light or dark), whether Qiao's theme is dark right now (for auto)
// and the two tile colours of 主题色; it sends again when the theme or the
// palette changes and that changes the icon. The shell keeps the last message
// in shell-prefs.json "app-icon", so the next launch puts the icon on before
// any page loads.
//
// The shell draws the icon itself from the two paths of build/appicon.svg
// (appIconTilePath, appIconQPath; TestAppIconPathsMatchSVG) and caches it under
// roamingDir()/app-icon, named by a hash of what it shows (a new file for a
// new look, so Explorer's icon cache never shows an old one). The default icon
// has no file: macOS goes back to the bundle's icon, Windows to the exe's.
// Platform parts: appicon_darwin.go, appicon_windows.go.
const (
	shellPrefAppIcon     = "app-icon"
	appIconMessagePrefix = "qiao:app-icon:"
	appIconDirName       = "app-icon"
	// appIconRenderVersion goes into the file hash: bump it when the drawing
	// changes, so cached files and shortcuts move to the new one.
	appIconRenderVersion = "1"
)

// The two paths of build/appicon.svg: the superellipse tile and the Q (in font
// units, placed by appIconQTransform).
const (
	appIconTilePath = "M21 13C21 14.5603 20.9772 16.6595 20.9304 17.681C20.8837 18.7025 20.8146 18.7233 20.7194 19.1288C20.6243 19.5344 20.5069 19.83 20.3595 20.1144C20.2121 20.3987 20.0425 20.6274 19.835 20.835C19.6274 21.0425 19.3987 21.2121 19.1144 21.3595C18.83 21.5069 18.5344 21.6243 18.1288 21.7194C17.7233 21.8146 17.7025 21.8837 16.681 21.9304C15.6595 21.9772 13.5603 22 12 22C10.4397 22 8.3405 21.9772 7.319 21.9304C6.2975 21.8837 6.2767 21.8146 5.8712 21.7194C5.4656 21.6243 5.17 21.5069 4.8856 21.3595C4.6013 21.2121 4.3726 21.0425 4.165 20.835C3.9575 20.6274 3.7879 20.3987 3.6405 20.1144C3.4931 19.83 3.3757 19.5344 3.2806 19.1288C3.1854 18.7233 3.1163 18.7025 3.0696 17.681C3.0228 16.6595 3 14.5603 3 13C3 11.4397 3.0228 9.3405 3.0696 8.319C3.1163 7.2975 3.1854 7.2767 3.2806 6.8712C3.3757 6.4656 3.4931 6.17 3.6405 5.8856C3.7879 5.6013 3.9575 5.3726 4.165 5.165C4.3726 4.9575 4.6013 4.7879 4.8856 4.6405C5.17 4.4931 5.4656 4.3757 5.8712 4.2806C6.2767 4.1854 6.2975 4.1163 7.319 4.0696C8.3405 4.0228 10.4397 4 12 4C13.5603 4 15.6595 4.0228 16.681 4.0696C17.7025 4.1163 17.7233 4.1854 18.1288 4.2806C18.5344 4.3757 18.83 4.4931 19.1144 4.6405C19.3987 4.7879 19.6274 4.9575 19.835 5.165C20.0425 5.3726 20.2121 5.6013 20.3595 5.8856C20.5069 6.17 20.6243 6.4656 20.7194 6.8712C20.8146 7.2767 20.8837 7.2975 20.9304 8.319C20.9772 9.3405 21 11.4397 21 13Z"
	appIconQPath    = "M340 -703Q419 -703 474 -685.5Q529 -668 562.5 -627Q596 -586 611.5 -517Q627 -448 627 -345Q627 -243 611.5 -173.5Q596 -104 562.5 -63Q529 -22 474 -4.5Q419 13 340 13Q261 13 206 -4.5Q151 -22 117.5 -63Q84 -104 68.5 -173.5Q53 -243 53 -345Q53 -448 68.5 -517Q84 -586 117.5 -627Q151 -668 206 -685.5Q261 -703 340 -703ZM294 38Q358 64 427.5 80.5Q497 97 578 109L542 222Q457 203 387.5 171.5Q318 140 263 106L294 38ZM340 -601Q281 -601 247 -577.5Q213 -554 199 -498.5Q185 -443 185 -345Q185 -247 199 -191.5Q213 -136 247 -112.5Q281 -89 340 -89Q399 -89 432.5 -112.5Q466 -136 480.5 -191.5Q495 -247 495 -345Q495 -443 480.5 -498.5Q466 -554 432.5 -577.5Q399 -601 340 -601Z"
)

// appIconQTransform is the Q's transform="matrix(a 0 0 d e f)" in appicon.svg.
var appIconQTransform = [6]float64{0.01362, 0, 0, 0.01362, 7.369, 16.276}

// appIconChoice is what the page sent (and shell-prefs.json keeps).
type appIconChoice struct {
	Style string `json:"style"`          // qiao | tint
	Look  string `json:"look"`           // auto | light | dark
	Dark  bool   `json:"dark,omitempty"` // Qiao's theme is dark (look auto)
	Tint  *struct {
		Light string `json:"light"`
		Dark  string `json:"dark"`
	} `json:"tint,omitempty"` // 主题色's tiles (style tint)
}

// appIconSpec is the icon to show. Default: the bundle's / exe's own icon.
type appIconSpec struct {
	Default bool
	Tile, Q color.NRGBA
}

var (
	appIconQiaoLightTile = color.NRGBA{0xff, 0xff, 0xff, 0xff}
	appIconQiaoLightQ    = color.NRGBA{0x11, 0x11, 0x11, 0xff}
	appIconWhite         = color.NRGBA{0xff, 0xff, 0xff, 0xff}
)

// parseHexColor reads #rrggbb.
func parseHexColor(s string) (color.NRGBA, bool) {
	if len(s) != 7 || s[0] != '#' {
		return color.NRGBA{}, false
	}
	v, err := strconv.ParseUint(s[1:], 16, 32)
	if err != nil {
		return color.NRGBA{}, false
	}
	return color.NRGBA{uint8(v >> 16), uint8(v >> 8), uint8(v), 0xff}, true
}

func hexColor(c color.NRGBA) string {
	return fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B)
}

// parseAppIconChoice reads the page's JSON; ok is false for anything not
// understood (the message is then dropped, the pref left as it was).
func parseAppIconChoice(raw string) (appIconChoice, bool) {
	var c appIconChoice
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		return c, false
	}
	switch c.Look {
	case "auto", "light", "dark":
	default:
		return c, false
	}
	switch c.Style {
	case "qiao":
	case "tint":
		if c.Tint == nil {
			return c, false
		}
		if _, ok := parseHexColor(c.Tint.Light); !ok {
			return c, false
		}
		if _, ok := parseHexColor(c.Tint.Dark); !ok {
			return c, false
		}
	default:
		return c, false
	}
	return c, true
}

// spec turns a choice into the icon to show.
func (c appIconChoice) spec() appIconSpec {
	dark := c.Look == "dark" || (c.Look == "auto" && c.Dark)
	if c.Style == "tint" && c.Tint != nil {
		hexTile := c.Tint.Light
		if dark {
			hexTile = c.Tint.Dark
		}
		if tile, ok := parseHexColor(hexTile); ok {
			return appIconSpec{Tile: tile, Q: appIconWhite}
		}
	}
	if dark {
		return appIconSpec{Default: true}
	}
	return appIconSpec{Tile: appIconQiaoLightTile, Q: appIconQiaoLightQ}
}

// storedAppIconSpec is the icon shell-prefs.json asks for; the default when
// there is none or it is not understood.
func storedAppIconSpec() appIconSpec {
	raw := cachedShellPref(shellPrefAppIcon)
	if raw == "" {
		return appIconSpec{Default: true}
	}
	c, ok := parseAppIconChoice(raw)
	if !ok {
		return appIconSpec{Default: true}
	}
	return c.spec()
}

// key names the cached files: what the icon shows, hashed.
func (s appIconSpec) key() string {
	if s.Default {
		return ""
	}
	sum := sha256.Sum256([]byte(appIconRenderVersion + "|" + hexColor(s.Tile) + "|" + hexColor(s.Q)))
	return "qiao-" + hex.EncodeToString(sum[:5])
}

// handleAppIconMessage stores qiao:app-icon:<json> and puts the icon on.
func handleAppIconMessage(message string) bool {
	rest, found := strings.CutPrefix(message, appIconMessagePrefix)
	if !found {
		return false
	}
	c, ok := parseAppIconChoice(rest)
	if !ok {
		log.Printf("app icon: ignored %q", rest)
		return true
	}
	b, _ := json.Marshal(c)
	storeShellPref(shellPrefAppIcon, string(b))
	go appIconRefresh("setting")
	return true
}

// appIconRefresh is refreshAppIcon (tests stub it).
var appIconRefresh = refreshAppIcon

// appIconState serialises putting the icon on: two quick changes apply in
// order and the last one wins.
var appIconState struct {
	mu      sync.Mutex
	applied string // spec key on screen; "-" before the first apply
}

func init() { appIconState.applied = "-" }

// refreshAppIcon puts the stored icon on, when it is not on already.
func refreshAppIcon(why string) {
	if !appIconSupported {
		return
	}
	appIconState.mu.Lock()
	defer appIconState.mu.Unlock()
	spec := storedAppIconSpec()
	key := spec.key()
	if key == appIconState.applied {
		return
	}
	file := ""
	if !spec.Default {
		var err error
		if file, err = ensureAppIconFile(spec, appIconFileExt); err != nil {
			log.Printf("app icon: %v", err)
			return
		}
	}
	if err := setPlatformAppIcon(spec, file); err != nil {
		log.Printf("app icon: %v", err)
		return
	}
	appIconState.applied = key
	if key == "" {
		key = "default"
	}
	log.Printf("app icon: %s (%s)", key, why)
}

// appIconDirOverride replaces appIconDir in tests.
var appIconDirOverride string

func appIconDir() string {
	if appIconDirOverride != "" {
		return appIconDirOverride
	}
	return filepath.Join(roamingDir(), appIconDirName)
}

// ensureAppIconFile draws the icon into the cache (ext .png or .ico) unless it
// is there already, and returns its path.
func ensureAppIconFile(spec appIconSpec, ext string) (string, error) {
	path := filepath.Join(appIconDir(), spec.key()+ext)
	if fi, err := os.Stat(path); err == nil && fi.Size() > 0 {
		return path, nil
	}
	var data []byte
	var err error
	switch ext {
	case ".png":
		data, err = encodePNG(renderAppIcon(appIconPNGSize, appIconLayoutMac, spec))
	case ".ico":
		frames := make([]image.Image, len(appIconICOSizes))
		for i, size := range appIconICOSizes {
			frames[i] = renderAppIcon(size, appIconLayoutWindows, spec)
		}
		data, err = encodeICO(frames)
	default:
		err = fmt.Errorf("unknown icon type %q", ext)
	}
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	if err := writeFileAtomic(path, string(data), 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// pruneAppIconFiles deletes cached icons other than keep (file names; ""
// keeps nothing).
func pruneAppIconFiles(keep ...string) {
	entries, err := os.ReadDir(appIconDir())
	if err != nil {
		return
	}
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), "qiao-") || slices.Contains(keep, e.Name()) {
			continue
		}
		_ = os.Remove(filepath.Join(appIconDir(), e.Name()))
	}
}

// ---------------------------------------------------------------- drawing

const appIconPNGSize = 1024

// appIconICOSizes: what Windows asks for at 100–200% scaling (the same set as
// scripts/round-windows-icon, which makes the exe's icon).
var appIconICOSizes = []int{256, 64, 48, 40, 32, 24, 20, 16}

type appIconLayout int

const (
	// appIconLayoutMac is appicon.svg's own canvas: the macOS icon grid (824 px
	// tile on 1024 with a transparent margin).
	appIconLayoutMac appIconLayout = iota
	// appIconLayoutWindows fills the canvas like the exe's icon
	// (scripts/round-windows-icon): the tile at 98% of it, the corners cut to
	// a 22% radius.
	appIconLayoutWindows
)

// appIconView returns the user-space square the canvas shows: origin and side.
func appIconView(layout appIconLayout) (x0, y0, side float64) {
	if layout == appIconLayoutWindows {
		// The tile spans 3..21 × 4..22.
		side = 18 / 0.98
		return 12 - side/2, 13 - side/2, side
	}
	return 0.815, 1.815, 22.37
}

// renderAppIcon draws the icon at size×size.
func renderAppIcon(size int, layout appIconLayout, spec appIconSpec) *image.NRGBA {
	x0, y0, side := appIconView(layout)
	scale := float64(size) / side
	toCanvas := func(x, y float64) (float64, float64) { return (x - x0) * scale, (y - y0) * scale }
	tile := rasterPath(mustParsePath(appIconTilePath), size, toCanvas)
	t := appIconQTransform
	qToCanvas := func(x, y float64) (float64, float64) {
		return toCanvas(t[0]*x+t[2]*y+t[4], t[1]*x+t[3]*y+t[5])
	}
	q := rasterPath(mustParsePath(appIconQPath), size, qToCanvas)
	out := image.NewNRGBA(image.Rect(0, 0, size, size))
	radius := float64(size) * 0.22
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			at := float64(tile[y*size+x])
			aq := float64(q[y*size+x])
			if layout == appIconLayoutWindows {
				m := roundedCoverage(float64(x)+0.5, float64(y)+0.5, float64(size), radius)
				at *= m
				aq *= m
			}
			// The Q over the tile (premultiplied, then back to straight alpha).
			a := aq + at*(1-aq)
			if a <= 0 {
				continue
			}
			mix := func(acme, ct uint8) uint8 {
				v := (float64(acme)*aq + float64(ct)*at*(1-aq)) / a
				return uint8(math.Round(math.Min(255, v)))
			}
			out.SetNRGBA(x, y, color.NRGBA{
				R: mix(spec.Q.R, spec.Tile.R),
				G: mix(spec.Q.G, spec.Tile.G),
				B: mix(spec.Q.B, spec.Tile.B),
				A: uint8(math.Round(math.Min(1, a) * 255)),
			})
		}
	}
	return out
}

// roundedCoverage is scripts/round-windows-icon's corner mask.
func roundedCoverage(px, py, size, r float64) float64 {
	cx := math.Min(size-r, math.Max(r, px))
	cy := math.Min(size-r, math.Max(r, py))
	d := math.Hypot(px-cx, py-cy)
	return math.Min(1, math.Max(0, r+0.5-d))
}

type pathPoint struct{ x, y float64 }

// pathSeg is one command of an absolute SVG path: M, L, Q, C or Z.
type pathSeg struct {
	cmd byte
	pts []pathPoint
}

// parsePath reads the absolute M/L/Q/C/Z paths of appicon.svg (no other
// commands; numbers separated by spaces or signs).
func parsePath(d string) ([]pathSeg, error) {
	var segs []pathSeg
	i := 0
	number := func() (float64, error) {
		for i < len(d) && (d[i] == ' ' || d[i] == ',' || d[i] == '\n' || d[i] == '\t') {
			i++
		}
		start := i
		if i < len(d) && (d[i] == '-' || d[i] == '+') {
			i++
		}
		for i < len(d) && (d[i] >= '0' && d[i] <= '9' || d[i] == '.') {
			i++
		}
		return strconv.ParseFloat(d[start:i], 64)
	}
	counts := map[byte]int{'M': 1, 'L': 1, 'Q': 2, 'C': 3, 'Z': 0}
	var cmd byte
	for {
		for i < len(d) && (d[i] == ' ' || d[i] == ',' || d[i] == '\n' || d[i] == '\t') {
			i++
		}
		if i >= len(d) {
			break
		}
		if c := d[i]; c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' {
			if _, ok := counts[c]; !ok {
				return nil, fmt.Errorf("path command %q not supported", c)
			}
			cmd = c
			i++
		} else if cmd == 0 || cmd == 'Z' {
			return nil, fmt.Errorf("path: number without a command at %d", i)
		}
		seg := pathSeg{cmd: cmd}
		for k := 0; k < counts[cmd]; k++ {
			x, err := number()
			if err != nil {
				return nil, fmt.Errorf("path at %d: %w", i, err)
			}
			y, err := number()
			if err != nil {
				return nil, fmt.Errorf("path at %d: %w", i, err)
			}
			seg.pts = append(seg.pts, pathPoint{x, y})
		}
		segs = append(segs, seg)
		if cmd == 'M' {
			cmd = 'L' // numbers after M's pair are line-tos
		}
	}
	return segs, nil
}

func mustParsePath(d string) []pathSeg {
	segs, err := parsePath(d)
	if err != nil {
		panic(err)
	}
	return segs
}

type rasterEdge struct {
	x0, y0, x1, y1 float64
	dir            float64 // +1 downwards, -1 upwards
}

// rasterPath returns the path's coverage (0..1, non-zero winding) on a
// size×size canvas. Curves are flattened in canvas space; each pixel row is
// sampled on appIconSubRows lines, each with exact horizontal coverage.
func rasterPath(segs []pathSeg, size int, tf func(x, y float64) (float64, float64)) []float32 {
	var edges []rasterEdge
	var cur, start pathPoint
	add := func(p pathPoint) {
		if p.y != cur.y {
			e := rasterEdge{cur.x, cur.y, p.x, p.y, 1}
			if p.y < cur.y {
				e = rasterEdge{p.x, p.y, cur.x, cur.y, -1}
			}
			edges = append(edges, e)
		}
		cur = p
	}
	canvas := func(p pathPoint) pathPoint { x, y := tf(p.x, p.y); return pathPoint{x, y} }
	steps := func(pts ...pathPoint) int {
		l := 0.0
		for k := 1; k < len(pts); k++ {
			l += math.Hypot(pts[k].x-pts[k-1].x, pts[k].y-pts[k-1].y)
		}
		return int(math.Min(64, math.Max(4, math.Ceil(l/2))))
	}
	for _, s := range segs {
		switch s.cmd {
		case 'M':
			if cur != start {
				add(start)
			}
			cur = canvas(s.pts[0])
			start = cur
		case 'L':
			add(canvas(s.pts[0]))
		case 'Q':
			p0, p1, p2 := cur, canvas(s.pts[0]), canvas(s.pts[1])
			n := steps(p0, p1, p2)
			for k := 1; k <= n; k++ {
				t := float64(k) / float64(n)
				u := 1 - t
				add(pathPoint{u*u*p0.x + 2*u*t*p1.x + t*t*p2.x, u*u*p0.y + 2*u*t*p1.y + t*t*p2.y})
			}
		case 'C':
			p0, p1, p2, p3 := cur, canvas(s.pts[0]), canvas(s.pts[1]), canvas(s.pts[2])
			n := steps(p0, p1, p2, p3)
			for k := 1; k <= n; k++ {
				t := float64(k) / float64(n)
				u := 1 - t
				add(pathPoint{
					u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x,
					u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y,
				})
			}
		case 'Z':
			add(start)
		}
	}
	if cur != start {
		add(start)
	}

	cov := make([]float32, size*size)
	acc := make([]float64, size+1)
	type crossing struct{ x, dir float64 }
	var active []rasterEdge
	var xs []crossing
	const sub = appIconSubRows
	for py := 0; py < size; py++ {
		top, bottom := float64(py), float64(py+1)
		active = active[:0]
		for _, e := range edges {
			if e.y1 > top && e.y0 < bottom {
				active = append(active, e)
			}
		}
		if len(active) == 0 {
			continue
		}
		for i := range acc {
			acc[i] = 0
		}
		for k := 0; k < sub; k++ {
			sy := top + (float64(k)+0.5)/sub
			xs = xs[:0]
			for _, e := range active {
				if sy >= e.y0 && sy < e.y1 {
					x := e.x0 + (sy-e.y0)*(e.x1-e.x0)/(e.y1-e.y0)
					xs = append(xs, crossing{x, e.dir})
				}
			}
			if len(xs) < 2 {
				continue
			}
			sort.Slice(xs, func(a, b int) bool { return xs[a].x < xs[b].x })
			wind := 0.0
			for j := 0; j < len(xs)-1; j++ {
				wind += xs[j].dir
				if wind != 0 {
					spanCoverage(acc, xs[j].x, xs[j+1].x, 1.0/sub, size)
				}
			}
		}
		row := cov[py*size : (py+1)*size]
		for x := 0; x < size; x++ {
			row[x] = float32(math.Min(1, acc[x]))
		}
	}
	return cov
}

// appIconSubRows: sample lines per pixel row.
const appIconSubRows = 16

// spanCoverage adds weight × the part of each pixel the span [a, b) covers.
func spanCoverage(acc []float64, a, b, weight float64, size int) {
	a = math.Max(0, a)
	b = math.Min(float64(size), b)
	if b <= a {
		return
	}
	ia, ib := int(a), int(b)
	if ia == ib {
		acc[ia] += (b - a) * weight
		return
	}
	acc[ia] += (float64(ia+1) - a) * weight
	for x := ia + 1; x < ib && x < size; x++ {
		acc[x] += weight
	}
	if ib < size {
		acc[ib] += (b - float64(ib)) * weight
	}
}

func encodePNG(img image.Image) ([]byte, error) {
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// encodeICO packs PNG frames into an .ico (Vista+ reads PNG frames).
func encodeICO(frames []image.Image) ([]byte, error) {
	blobs := make([][]byte, len(frames))
	for i, im := range frames {
		b, err := encodePNG(im)
		if err != nil {
			return nil, err
		}
		blobs[i] = b
	}
	var out bytes.Buffer
	_ = binary.Write(&out, binary.LittleEndian, [3]uint16{0, 1, uint16(len(blobs))})
	offset := 6 + 16*len(blobs)
	for i, im := range frames {
		w, h := im.Bounds().Dx(), im.Bounds().Dy()
		dim := func(v int) byte {
			if v >= 256 {
				return 0
			}
			return byte(v)
		}
		out.Write([]byte{dim(w), dim(h), 0, 0})
		_ = binary.Write(&out, binary.LittleEndian, [2]uint16{1, 32})
		_ = binary.Write(&out, binary.LittleEndian, [2]uint32{uint32(len(blobs[i])), uint32(offset)})
		offset += len(blobs[i])
	}
	for _, b := range blobs {
		out.Write(b)
	}
	return out.Bytes(), nil
}
