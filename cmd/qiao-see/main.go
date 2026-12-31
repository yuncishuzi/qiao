// qiao-see：desktop 的识字小程序（Mac、Windows 同一份）。常驻进程，一行 JSON 进、一行 JSON 出：
//
//	进：{"id": 1, "path": "/…/shot.webp", "region": [x, y, w, h], "size": "small"}
//	    region 可选（截图像素，只读这一片）；size 可选（用哪种模型，不给按 -size；别的大小第一次用时才加载）
//	或：{"id": 1, "w": 1497, "h": 1120, "bytes": 5029920, …} 紧跟着 bytes 个字节的像素（每个 R、G、B 三个字节，
//	    一行接一行）：宿主自己解好了图（sharp 比这里的 Go 解码快一倍多），省掉解码。
//	出：{"id": 1, "ok": true, "ms": 52, "w": 2560, "h": 1600,
//	     "lines": [{"t": "通用 外观", "c": 0.93, "b": [x, y, w, h], "ch": [[x, y, w, h], …]}],
//	     "parts": {"decode": 12, "diff": 1, "det": 30, "detRun": 26, "rec": 25, "recRun": 22, "ink": 1, "redo": 1}}
//
// 整张读时和这种模型上一次整张读的那张比（一样大才比）：字框照旧整张找，框里没变的照搬上一次读出的字（diff.go）；
// redo 是这次重新识字的框占几成（1 全部，0 一模一样、连框都没找）。
//
// 位置都是整张截图的像素，左上角 0,0（region 只决定读哪一片，回的位置照样按整张图算）。
// ch 是 t 里每个字的框（空格是 null）：宿主按它把一整行拆成一个个按钮（插件的 lib/see.js）。
// 读不了回 {"id": 1, "ok": false, "error": "…"}，进程不退；参数不对（没给 -ort、-models）回一行 {"fatal": "…"} 后退出。
// 运行库、模型第一次识字时才加载：不对时识字的请求回 ok false 的错，列窗口、认图块这些照常。
// stdin 关了就退出。
//
// 认图块：{"id": 2, "op": "tiles", "path": "/…/shot.png"}（也可以像上面那样紧跟着像素，也可以给 region）。
// 可以带 "minUnit": 像素——块的宽或高比这小的不认；不带也行，靠图里的样子判断。
// 宿主现在不发，认回来以后在 lib/tiles.js 按「20 点」筛（也是按宽高里小的那个）。
// 不用模型（-tiles 起的进程只认图块，不加载识字模型），不和识字的比帧混在一起。从截图里找出一局图块游戏的块，按图案归类，推出谁压着谁（tiles.go）：
//
//		出：{"id": 2, "ok": true, "ms": 12, "size": [2560, 1600], "unit": [112, 132],
//		     "tiles": [{"id": 0, "b": [x, y, w, h], "vis": 0.4, "type": "A", "tc": 0.93, "top": true, "z": 2, "under": [5, 7], "dim": false}],
//		     "types": {"A": {"n": 5, "top": 2}},
//		     "slot": {"b": [x, y, w, h], "tiles": [{"id": -1, "b": [x, y, w, h], "type": "A", "tc": 0.9, …}], "cap": 7},
//		     "parts": {"decode": 30}}
//	  - unit：这一局一块多大（截图像素；没找到块是 [0, 0]，tiles 是空的）。
//	  - b：整块的框；被压住的块按露出来的角推回整块大小。vis：露出来的比例（被压着它的块、图边挡掉的不算）。
//	  - type：按图案归的类，只说哪些一样，不说画的是什么；露得太少认不出是 null。tc：归这一类的把握（0～1）。
//	  - top：上面没有块压着；z：叠的高度（最下面 0）；under：它直接压着的块的 id；dim：被压暗了（有的画风不暗）。
//	  - types：每类几块（n）、其中 top 的几块（top）；收集槽里的块不算。
//	  - slot：收集槽（盘外一排放点过的块的格子，一般在盘下面）；没认出槽就没有这个字段。b 是槽的框，tiles 是槽里
//	    放着的块（按从左到右；id 都是 -1，type 和盘里的块同一套类名，对不准盘上哪一类时是 "?"——两个 "?" 不算同一种；
//	    槽里两块以上同一种、盘上对不准的，给一个盘上没用过的类名（types 里没有）；top、dim、z 没有意义）。
//	    槽里的块不能点，不在外面的 tiles 里。
//	    cap 是槽一共几格（数得出格子之间的分隔时才有）。
//
// 截一块就地认（region.go）：{"id": 3, "op": "region", "window": 1234, "rect": [x, y, w, h],
// "tiles": true, "text": true, "pixels": true}——自己按窗口号截窗口里的一块（不存图片文件、不编码），在同一张图上
// 认块、识字。window 是窗口号（数字或数字的字符串；Mac 上是 CGWindowID，即 dsh-cua 的 windowId）。rect 是
// 窗口里的点（左上角 0,0），先取成整数点（往外取）、夹在窗口里。tiles、text、pixels 都可以不给（不给就不做）；
// 也可以带 "minUnit"（同 op "tiles"）、"size"（识字用哪种模型）。text 要进程加载了识字模型（-tiles 起的回错）。
// "sharp"：识字时每点不到这么多像素的，先把这一块放大到这么多再认（1 倍屏上的小字）；text 的 w、h 是放大以后整窗的像素。
// 字段类型不对（比如 "tiles": "yes"、rect 里有字符串）回 code request，不当成 false / 0。
// pixels：不给、null、false 不要；true 回这一块原样大小的像素；1～8192 的数 N 先按面积平均缩到 N 像素宽（四舍五入，
// 比这块窄不缩）；别的值回 request。
// 一块最多 4096 × 4096 像素：截之前按每点 2 像素估（夹过的 rect 宽 × 高 × 4），截回来再按实际的查，超了回 toolarge
// （2 倍屏一块 2048 × 2048 点以内都行；整个 4K 窗口这种退回整窗截图）。
//
//	出：{"id": 3, "ok": true, "window": 1234, "rect": [x, y, w, h], "size": [1000, 1000], "scale": 2, "full": [2404, 2100],
//	     "print": {"width": 160, "height": 160, "channels": 1, "data": "<base64>"},
//	     "tiles": {…}, "text": {…}, "bytes": 3000000, "pixels": {"width": 1000, "height": 1000, "channels": 3},
//	     "ms": {"cap": 20, "print": 1, "pack": 0, "tiles": 12, "text": 40, "all": 60}}
//	  - rect：实际截的那一块（窗口里的点，整数，夹过的）；size：它的像素宽高；scale：每点几个像素。
//	    截回来的宽高和 rect × scale 差超过 1 像素时不回坐标，回 code format。
//	  - full：整个窗口按这个 scale 有多少像素（宿主整窗截图的大小）。
//	  - tiles：和 op "tiles" 回的一样（ok、size、unit、tiles、types、slot），text：和识字回的一样（ok、w、h、lines、parts）。
//	    位置都和原来一样是「整窗截图的像素」（这一块的位置已经加上），size / w、h 是 full：宿主照旧按
//	    「像素 ÷ (size[0] / 窗口宽)」换回窗口里的点，不用改。认不了时它们自己是 {"ok": false, "error": "…"}，外面照样 ok。
//	  - print：这一块的缩小指纹（同宿主 printOf：缩到 160 像素宽，比这窄不缩，高按比例），只给亮度一个通道，
//	    data 是 base64。宿主解成 {data, width, height, channels: 1} 就能交给 printChange（它认 channels 1）。
//	    只和同样用 region 截的同一块比：整窗的指纹大小不一样，比不了。
//	  - bytes、pixels：要了像素才有。JSON 这一行后面紧跟 bytes 个字节：每个像素 R、G、B 三个字节、一行接一行、
//	    没有行尾填充（和宿主发来的像素同一个格式）；宿主读完这些字节才是下一行回复。半透明的地方去了预乘再丢 alpha
//	    （和老路编 PNG、解 PNG 去 alpha 的颜色一样）。
//	  - ms：每段耗时（毫秒）：cap 截图（含查窗口位置、拷像素），print 指纹，pack 缩像素，tiles 认块，text 识字
//	    （两样同时跑），all 一共。
//	逐格识字（cells.go）：请求再带 "cells": [[x, y, w, h], …]（窗口里的点，最多 1024 格）和可以不带的 "prev": [指纹, …]
//	（上一轮这几格回的 print，顺序一样，可以比 cells 短，null 当没有）。回复多一个 "cells": [{"print", "same", "text", "conf"}]，
//	顺序和请求一样；ms 多一个 cells。要识字模型（-tiles 起的回 code text）；整块的 text 照样按请求里的 text 做不做。
//	  - print：这一格的小指纹（字符串，方格约 200 个字符）。和 prev 里同一位置的差得够小回 same: true、不带 text：
//	    宿主沿用上一轮这一格的字。格子大小变了、指纹认不得的都不算 same。
//	  - 不 same 的单独识这一格：text 是读到的字（几行用 "\n" 连），conf 是把握；空格 text ""、不带 conf；
//	    有笔画却没认出字（图标、花纹）text ""、conf 0。
//	  - print 是 "" 时这一格没读成（不在截的这一块里、小于 4 像素、识字出错），不带 text；下一轮带回 "" 一定重读。
//	  - 同一格每一轮最好给一模一样的框：框挪一两点指纹就不一样了（只是多识一次，不会读错）。
//	截图一步（查窗口位置 + 截）最多等 1.5 秒；Mac 上退路 ScreenCaptureKit 超时一次后停用 60 秒。
//	截不到回 {"id": 3, "ok": false, "code": "…", "error": "…"}，宿主退回整窗截图。code：window（窗口没了）、
//	permission（没有录屏权限）、empty（拿回空图）、unsupported（这台电脑还不支持，Windows 现在就是）、rect（那一块
//	不在窗口里）、toolarge（太大）、format（像素格式不认得、大小和 rect 对不上）、timeout（截图或取窗口列表超时，
//	或者上一张超时的还没回）、request（请求写得不对）、text（识不了字：没加载识字模型）、error（别的）。
//	测试用：带 -tags regionframe 编译时（宿主 lib/seer.js 编译不带，正式版不认），环境变量 QIAO_SEE_REGION_FRAME=一张图
//	（PNG / WebP / JPEG）时不截屏：不管哪个窗口号，都当这张图是那个窗口的整窗截图（每点几像素按
//	QIAO_SEE_REGION_SCALE，默认 2；按文件的修改时间和大小缓存，换了图下一次请求就用新的）。
//
// 申请录屏权限（ask.go）：{"id": 5, "op": "ask-capture"}。不截图；-tiles 起的进程也能用。
//
//	出：{"id": 5, "ok": true, "granted": true, "asked": false, "ms": 0}
//	  - 已经有权限：granted true、asked false，不弹框。
//	  - 没有：请系统弹一次框（系统把起 qiao-see 的那个应用加进「屏幕与系统录音」的列表），回 granted false、asked true。
//	    系统只在第一次弹框，之后再问也只回 false；用户打开以后要重启那个应用才生效。宿主记下「问过了」，不要每次都问。
//	  - Windows、别的系统回 {"ok": false, "code": "unsupported"}。
//
// 列出屏幕上的窗口（windows.go）：{"id": 4, "op": "windows"}。不截图。
//
//	出：{"id": 4, "ok": true, "ms": 3, "windows": [{"id": 1234, "owner": "某应用", "pid": 567, "bundleId": "com.example.app",
//	     "title": "窗口标题", "bounds": [x, y, w, h], "layer": 0, "onScreen": true, "front": true}, …]}
//	  - 只有屏幕上看得到的普通窗口（layer 0，不要桌面那一层），按系统列表原样的顺序：从前到后，第一个就是最前面的。
//	  - 没有标题、而且宽或高不到 100 点的不要（浮条、小提示）。
//	  - id 是窗口号（Mac 上是 CGWindowID，和 dsh-cua 的 windowId、op "region" 的 window 是同一个号）；owner 是应用的显示名；
//	    bounds 是屏幕上的点（左上角是主屏左上角）。title 在没有录屏权限时系统多半给空的。
//	  - bundleId：拿得到才有（按进程号记下来）。
//	  - raised：浮在普通窗口上面的窗口（层号大于 0：浮动面板、模态面板、系统替别的进程弹的确认框），写法同上、不带 front；
//	    宽、高都不到 100 点的不要。
//	  - front：这个窗口的应用是不是最前面的应用。命令行进程里这个值可能是旧的，拿不到、或者那个应用在列表里一个窗口
//	    都没有时整列不给；不给时按顺序第一个就是最前面的。
//	整个调用最多 1.5 秒，超时回 code timeout（上一次还没回时也是）。取不到回 {"ok": false, "code", "error"}：
//	unsupported（这台电脑还不支持，Windows 现在就是）、error（别的）。
//
// 连续认画面（live.go）：{"id": 7, "op": "live", "source": {…}, "grid": {…}, "areas": […]}，一帧回一行，最后回一行结尾；
// {"id": 8, "op": "stop", "of": 7} 叫停。不用模型（-tiles 起的进程也能用）。格式见 live.go 开头。
// source 是 {"dir": …}（回放录好的帧）或 {"window": 窗口号, "rect": [x, y, w, h], "fps": 30}（按节拍连续截窗口里的一块，
// 和 op "region" 共用截图那一层）。
// 或者带 "press"：替用户按下发送之前那一小段，盯着标题那一块和用户动没动（live_press.go）。
//
// 除了 op "region"、op "live" 的 window 源，只读截图文件，不截屏；什么时候都不碰键鼠。
// 模型：检测（det-<size>.onnx）+ 识别（rec-<size>.onnx，字表在模型里）。
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type engine struct {
	det, rec *session
	chars    []string // 0 号是空白，最后一个是空格
	detMax   int
	diff     bool   // 和上一张比，只重读变了的地方（diff.go）
	prev     *frame // 上一次整张读的
}

// engines：每种大小的模型一套，第一次真正识字时才加载（推理运行库也是那时才打开）：只列窗口、认图块、截一块不识字、
// 连续认画面的进程不占这份内存，也不花加载的时间（宿主每轮列一次窗口，会拉起这个进程）。
// 加载不成的记下来，之后同样的请求直接回这个错，不再反复读模型文件。
type engines struct {
	ortPath string
	o       *ort
	oErr    error
	failed  map[string]error
	models  string
	threads int
	detMax  int
	diff    bool
	loaded  map[string]*engine
}

func openEngines(ortPath, models string, threads, detMax int, diff bool) (*engines, error) {
	if ortPath == "" || models == "" {
		return nil, errors.New("要给 -ort 和 -models")
	}
	return &engines{ortPath: ortPath, models: models, threads: threads, detMax: detMax, diff: diff, loaded: map[string]*engine{}, failed: map[string]error{}}, nil
}

func (es *engines) get(size string) (*engine, error) {
	if size != "tiny" && size != "small" {
		return nil, fmt.Errorf("没有 %s 这种模型", size)
	}
	if e := es.loaded[size]; e != nil {
		return e, nil
	}
	if err := es.failed[size]; err != nil {
		return nil, err
	}
	e, err := es.load(size)
	if err != nil {
		es.failed[size] = err
		return nil, err
	}
	es.loaded[size] = e
	return e, nil
}

// load 打开推理运行库（还没开的话），读这一种大小的检测、识别模型。
func (es *engines) load(size string) (*engine, error) {
	if es.o == nil {
		if es.oErr != nil {
			return nil, es.oErr
		}
		o, err := openORT(es.ortPath)
		if err != nil {
			es.oErr = err
			return nil, err
		}
		es.o = o
	}
	load := func(name string) (*session, error) {
		data, err := os.ReadFile(filepath.Join(es.models, name))
		if err != nil {
			return nil, fmt.Errorf("没有识字模型 %s", name)
		}
		s, err := es.o.newSession(data, es.threads)
		if err != nil {
			return nil, fmt.Errorf("识字模型 %s 打不开：%w", name, err)
		}
		return s, nil
	}
	e := &engine{detMax: es.detMax, diff: es.diff}
	var err error
	if e.det, err = load("det-" + size + ".onnx"); err != nil {
		return nil, err
	}
	if e.rec, err = load("rec-" + size + ".onnx"); err != nil {
		return nil, err
	}
	dict, err := e.rec.meta("character")
	if err != nil || strings.TrimSpace(dict) == "" {
		return nil, errors.New("识别模型里没有字表")
	}
	e.chars = append([]string{""}, strings.Split(strings.TrimRight(dict, "\n"), "\n")...)
	for i, c := range e.chars {
		e.chars[i] = strings.TrimRight(c, "\r")
	}
	e.chars = append(e.chars, " ")
	return e, nil
}

type request struct {
	ID        json.RawMessage `json:"id"`
	Path      string          `json:"path"`
	Region    []float64       `json:"region"`
	PriorUnit [2]int          `json:"priorUnit"` // 同一窗口已确认的对象大小，供显式复核使用
	MinUnit   float64         `json:"minUnit"`   // 认图块：块至少多大（截图像素），可以不给
	Playing   bool            `json:"playing"`   // 认图块：宿主说程序在玩这一盘（见 findTilesPlay），挡假盘的门不走
	W         int             `json:"w"`
	H         int             `json:"h"`
	Bytes     int64           `json:"bytes"`
	Size      string          `json:"size"`   // 用哪种大小的模型；不给按 -size
	Op        string          `json:"op"`     // 不给是识字；"tiles" 认图块（tiles.go）；"live" 连续认、"stop" 停（live.go）
	Icons     bool            `json:"icons"`  // 识字时顺便找没有字的小图标（icons.go）
	Shapes    bool            `json:"shapes"` // 识字时顺便找勾选框、单选、开关、输入框、按钮的形状（shapes.go）
	Pt        float64         `json:"pt"`     // 每点几个像素（找图标、形状用），可以不给
	Of        json.RawMessage `json:"of"`     // stop：停哪个 live（它的 id）
}

// 一张图最多多少像素（宿主直接给像素时）：8K 屏的整屏截图也够。
const maxPixels = 8192 * 8192

// idOf：请求的 id 原样回（没给回 null：空的 RawMessage 写不成 JSON）。
func idOf(req request) any {
	if len(req.ID) == 0 {
		return nil
	}
	return req.ID
}

func ms(d time.Duration) float64 { return math.Round(float64(d.Microseconds())/100) / 10 }

// toLines：识别出的行 → 回给宿主的样子（切字；位置加上 ox, oy，按整张图算）。
func toLines(img *rgb, found []line, ox, oy float64) []outLine {
	out := make([]outLine, 0, len(found))
	for _, l := range found {
		text, chs, _, _ := charBoxes(img, l)
		ch := make([][]float64, len(chs))
		for i, b := range chs {
			if b != nil {
				ch[i] = []float64{b[0] + ox, b[1] + oy, b[2], b[3]}
			}
		}
		out = append(out, outLine{
			T:  string(text),
			C:  math.Round(l.conf*1000) / 1000,
			B:  [4]float64{l.box.x0 + ox, l.box.y0 + oy, l.box.w(), l.box.h()},
			Ch: ch,
		})
	}
	return out
}

// handle 读一张图。raw 是宿主给的像素（没有就按 path 读文件），readRaw 是收这些像素花的时间。
func (e *engine) handle(req request, raw []byte, readRaw time.Duration) map[string]any {
	id := idOf(req)
	fail := func(msg string) map[string]any { return map[string]any{"id": id, "ok": false, "error": msg} }
	var full *rgb
	tDecode := readRaw
	if raw != nil {
		full = &rgb{w: req.W, h: req.H, pix: raw}
	} else {
		t0 := time.Now()
		var err error
		if full, err = loadRGB(req.Path); err != nil {
			return fail("读不了这张图")
		}
		tDecode = time.Since(t0)
	}
	e.det.spent, e.rec.spent = 0, 0
	t1 := time.Now()
	var tDiff, tDet, tRec, tInk time.Duration
	redo := 1.0
	var lines []outLine
	if len(req.Region) == 4 && req.Region[2] >= 1 && req.Region[3] >= 1 {
		// 只读一片（宿主没找到、用大一点的模型再读那一行）：不比帧，也不算「上一张」。
		x, y := int(math.Floor(req.Region[0])), int(math.Floor(req.Region[1]))
		w, h := int(math.Ceil(req.Region[2])), int(math.Ceil(req.Region[3]))
		img, err := full.crop(x, y, w, h)
		if err != nil {
			return fail("region 不在图里")
		}
		boxes, seeds, err := e.detect(img)
		if err != nil {
			return fail("识字出错")
		}
		t2 := time.Now()
		found, err := e.recognizeAll(img, boxes, seeds, nil)
		if err != nil {
			return fail("识字出错")
		}
		t3 := time.Now()
		lines = toLines(img, found, float64(max(0, x)), float64(max(0, y)))
		tDet, tRec, tInk = t2.Sub(t1), t3.Sub(t2), time.Since(t3)
	} else {
		prev := e.prev
		if !e.diff || prev == nil || prev.img.w != full.w || prev.img.h != full.h {
			prev = nil
		}
		var ch changes
		same := false
		if prev != nil {
			td := time.Now()
			var dirty bool
			ch, dirty = changedTiles(prev.img, full)
			same = !dirty
			tDiff = time.Since(td)
		}
		if same {
			lines, redo = prev.lines, 0
			e.prev = &frame{img: full, seen: prev.seen, lines: prev.lines}
		} else {
			e.prev = nil // 读到一半出错：下次整张读
			t2 := time.Now()
			boxes, seeds, err := e.detect(full)
			if err != nil {
				return fail("识字出错")
			}
			t3 := time.Now()
			reused := make([]*seen, len(boxes))
			if prev != nil {
				reused = prev.reuse(boxes, ch)
			}
			var todo []rect
			var at []int // todo 里第 k 个是 boxes 里第几个
			for i, b := range boxes {
				if reused[i] == nil {
					todo, at = append(todo, b), append(at, i)
				}
			}
			found, err := e.recognize(full, todo)
			if err != nil {
				return fail("识字出错")
			}
			// 孤零零的字（lone.go）：每次都重找（照搬的只有检测的字框）。
			var read []rect
			for _, l := range found {
				read = append(read, l.box)
			}
			for _, r := range reused {
				if r != nil && r.line != nil {
					read = append(read, r.box)
				}
			}
			lone, err := e.readLone(full, seeds, boxes, read)
			if err != nil {
				return fail("识字出错")
			}
			t4 := time.Now()
			var kept []seen
			kept, lines = assemble(boxes, reused, at, found, toLines(full, found, 0, 0))
			if len(lone) > 0 {
				lines = append(lines, toLines(full, lone, 0, 0)...)
				sortLines(lines)
			}
			e.prev = &frame{img: full, seen: kept, lines: lines}
			tDet, tRec, tInk = t3.Sub(t2), t4.Sub(t3), time.Since(t4)
			if len(boxes) > 0 {
				redo = float64(len(todo)) / float64(len(boxes))
			}
		}
	}
	if lines == nil {
		lines = []outLine{}
	}
	var icons [][4]int
	var tIcons time.Duration
	if req.Icons && len(req.Region) != 4 {
		ti := time.Now()
		icons = findIcons(full, lines, req.Pt)
		tIcons = time.Since(ti)
	}
	var shapes []shapeOut
	var tShapes time.Duration
	if req.Shapes && len(req.Region) != 4 {
		ts := time.Now()
		shapes = findShapes(full, lines, req.Pt)
		tShapes = time.Since(ts)
	}
	out := map[string]any{
		"id": id, "ok": true, "ms": ms(time.Since(t1)), "w": full.w, "h": full.h, "lines": lines,
		// 分步耗时：解码、比帧、检测、识别、切字；检测和识别里推理本身占多少（其余是缩放、找框、解码字这些准备和收尾）。
		// redo：这次重新识字的框占几成（1 全部，0 和上一张一模一样）。
		"parts": map[string]float64{
			"decode": ms(tDecode), "diff": ms(tDiff), "det": ms(tDet), "detRun": ms(e.det.spent), "rec": ms(tRec), "recRun": ms(e.rec.spent), "ink": ms(tInk),
			"redo": math.Round(redo*1000) / 1000,
		},
	}
	if icons != nil {
		out["icons"] = icons
		out["parts"].(map[string]float64)["icons"] = ms(tIcons)
	}
	if shapes != nil {
		out["shapes"] = shapes
		out["parts"].(map[string]float64)["shapes"] = ms(tShapes)
	}
	return out
}

func main() {
	ortPath := flag.String("ort", "", "推理运行库（onnxruntime 动态库）的路径")
	models := flag.String("models", "", "模型目录")
	size := flag.String("size", "tiny", "模型大小：tiny 或 small")
	threads := flag.Int("threads", 2, "推理线程数")
	detMax := flag.Int("det", detDefault, "检测时图的长边最多缩到多少像素")
	diff := flag.Bool("diff", true, "和上一张比，只重读变了的地方（关掉用来对比）")
	tilesOnly := flag.Bool("tiles", false, "只认图块：不加载识字模型，不用给 -ort、-models，识字的请求回错")
	flag.Parse()
	// 所有回复都交给 ob 的写出线程（out.go）：emit 等这一行写出去才回（和以前一样，宿主读得慢主循环跟着慢）；
	// 真截屏的 live 每帧行不等，写不过来就丢（见 live.go）。tail：紧跟在这一行后面的原始字节（op "region" 回的像素）。
	ob := newOutbox(os.Stdout)
	emit := func(v any, tail ...[]byte) { ob.send(v, tail...) }
	emit1 := func(v any) { ob.send(v) }
	// Windows 别把它当后台进程节流（12-18 ROG：不节流快 19%）。
	noThrottle()
	var es *engines
	if !*tilesOnly {
		var err error
		// 只查参数；模型第一次真正识字时才加载（见 engines）。
		es, err = openEngines(*ortPath, *models, max(1, *threads), max(64, *detMax), *diff)
		if err != nil {
			emit(map[string]any{"fatal": err.Error()})
			os.Exit(1)
		}
	}
	pick := func(req request) (*engine, map[string]any) {
		if es == nil {
			return nil, map[string]any{"id": idOf(req), "ok": false, "error": "只认图块（-tiles），不识字"}
		}
		want := req.Size
		if want == "" {
			want = *size
		}
		e, err := es.get(want)
		if err != nil {
			return nil, map[string]any{"id": idOf(req), "ok": false, "error": err.Error()}
		}
		return e, nil
	}
	regionG := regionGrabber() // op "region"、live 截图用的（测试时可以换成一张图，见 region.go）
	ls := newLives()
	ls.grab, ls.out = regionG, ob
	defer ls.stopAll() // 不管从哪里退（stdin 关了、像素没收完），在跑的 live 都回完结尾再退
	in := bufio.NewReaderSize(os.Stdin, 64<<10)
	for {
		raw, err := readLine(in)
		if err != nil {
			return // stdin 关了
		}
		raw = bytes.TrimSpace(raw)
		if len(raw) == 0 {
			continue
		}
		var req request
		if json.Unmarshal(raw, &req) != nil {
			emit(map[string]any{"ok": false, "error": "看不懂这一行"})
			continue
		}
		if req.Op == "ask-capture" {
			if req.Bytes > 0 {
				if _, err := io.CopyN(io.Discard, in, req.Bytes); err != nil {
					return
				}
			}
			emit(handleAsk(raw, sysAsker))
			continue
		}
		if req.Op == "windows" {
			if req.Bytes > 0 {
				if _, err := io.CopyN(io.Discard, in, req.Bytes); err != nil {
					return
				}
			}
			emit(handleWindows(raw, sysLister))
			continue
		}
		if req.Op == "region" {
			// 自己截图，后面不该跟像素；跟了也先收完丢掉，下一行才对得上。
			if req.Bytes > 0 {
				if _, err := io.CopyN(io.Discard, in, req.Bytes); err != nil {
					return
				}
			}
			res, tail := handleRegion(raw, regionG, func() (*engine, error) {
				e, bad := pick(req)
				if bad != nil {
					return nil, fmt.Errorf("%v", bad["error"])
				}
				return e, nil
			})
			emit(res, tail)
			continue
		}
		if req.Op == "live" {
			ls.start(raw, req.ID, emit1) // 不用模型：-tiles 起的进程也能跑
			continue
		}
		if req.Op == "stop" {
			ls.stop(req, req.Of, emit1)
			continue
		}
		if req.Bytes == 0 {
			if req.Op == "tiles" {
				emit(handleTiles(req, nil, 0))
			} else if e, bad := pick(req); bad != nil {
				emit(bad)
			} else {
				emit(e.handle(req, nil, 0))
			}
			continue
		}
		// 后面跟着像素：不管对不对都先收完，下一行才对得上。
		t0 := time.Now()
		ok := req.W > 0 && req.H > 0 && int64(req.W)*int64(req.H) <= maxPixels && req.Bytes == int64(req.W)*int64(req.H)*3
		if !ok {
			if _, err := io.CopyN(io.Discard, in, req.Bytes); err != nil {
				return
			}
			emit(map[string]any{"id": idOf(req), "ok": false, "error": "像素的大小不对"})
			continue
		}
		pix := make([]byte, req.Bytes)
		if _, err := io.ReadFull(in, pix); err != nil {
			return
		}
		if req.Op == "tiles" {
			emit(handleTiles(req, pix, time.Since(t0)))
		} else if e, bad := pick(req); bad != nil {
			emit(bad)
		} else {
			emit(e.handle(req, pix, time.Since(t0)))
		}
	}
}

// readLine 读一行（不含换行）；一行太长（超过 1 MB，不会是正常的请求）就丢掉这一行，回一个空行。
func readLine(r *bufio.Reader) ([]byte, error) {
	var line []byte
	tooLong := false
	for {
		chunk, err := r.ReadSlice('\n')
		if !tooLong {
			if len(line)+len(chunk) > 1<<20 {
				tooLong, line = true, nil
			} else {
				line = append(line, chunk...)
			}
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if err != nil && len(line) == 0 && !tooLong {
			return nil, err
		}
		return bytes.TrimSuffix(line, []byte("\n")), nil
	}
}
