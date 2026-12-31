package main

import (
	"errors"
	"image"
	"image/color"
	_ "image/jpeg"
	_ "image/png"
	"os"

	_ "golang.org/x/image/webp"
)

// rgb：一张图，每个像素 3 个字节（R G B），一行接一行。
type rgb struct {
	w, h int
	pix  []byte
}

func (m *rgb) at(x, y int) (r, g, b int) {
	i := (y*m.w + x) * 3
	return int(m.pix[i]), int(m.pix[i+1]), int(m.pix[i+2])
}

// loadRGB 读截图文件（dsh-cua 存的是 WebP，也认 PNG、JPEG）。
func loadRGB(path string) (*rgb, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	m, format, err := image.Decode(f)
	if err != nil {
		return nil, err
	}
	if format == "webp" {
		var y *image.YCbCr
		switch t := m.(type) {
		case *image.YCbCr:
			y = t
		case *image.NYCbCrA:
			y = &t.YCbCr
		}
		if y != nil && y.SubsampleRatio == image.YCbCrSubsampleRatio420 {
			return vp8RGB(y), nil
		}
	}
	return toRGB(m), nil
}

// vp8RGB：有损 WebP（VP8）的 YUV 是 BT.601 窄幅（Y 16～235），色度半宽半高。照 libwebp 的算法转成 RGB：
// 色度按「挨着的四个取样 9:3:3:1」插值（fancy upsampling），定点数换算和截断也一样。宿主用 sharp（libwebp）
// 解码后把像素喂进来，按路径给图时这里解出来要和它一样。
// 以前用 image/color 的 YCbCrToRGB（JPEG 的全幅换算）：白成了 235、黑成了 16，整张图对比度压扁、颜色发灰，
// 边的强弱和宿主喂的像素差一截（12-19 frames-10：同一张图按路径认出 66 块，宿主那边 0 块）。
func vp8RGB(t *image.YCbCr) *rgb {
	b := t.Rect
	w, h := b.Dx(), b.Dy()
	out := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	cw, chh := (w+1)/2, (h+1)/2
	clip := func(v int) byte {
		const mask = (256 << 6) - 1
		if v&^mask == 0 {
			return byte(v >> 6)
		}
		if v < 0 {
			return 0
		}
		return 255
	}
	hi := func(v, c int) int { return (v * c) >> 8 }
	cAt := func(p []byte, cx, cy int) int {
		cx, cy = min(max(cx, 0), cw-1), min(max(cy, 0), chh-1)
		return int(p[cy*t.CStride+cx])
	}
	// 一个像素的色度：最近的取样 a、同一行另一边的 b、同一列另一边的 c、斜对面的 d（libwebp 的取整法）。
	up := func(p []byte, x, y int) int {
		nx, ny := x>>1, y>>1
		fx, fy := nx-1, ny-1
		if x&1 == 1 {
			fx = nx + 1
		}
		if y&1 == 1 {
			fy = ny + 1
		}
		a, bb, c, d := cAt(p, nx, ny), cAt(p, fx, ny), cAt(p, nx, fy), cAt(p, fx, fy)
		diag := (a + bb + c + d + 8 + 2*(bb+c)) >> 3
		return (diag + a) >> 1
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			yy := int(t.Y[y*t.YStride+x])
			u, v := up(t.Cb, x, y), up(t.Cr, x, y)
			i := (y*w + x) * 3
			out.pix[i] = clip(hi(yy, 19077) + hi(v, 26149) - 14234)
			out.pix[i+1] = clip(hi(yy, 19077) - hi(u, 6419) - hi(v, 13320) + 8708)
			out.pix[i+2] = clip(hi(yy, 19077) + hi(u, 33050) - 17685)
		}
	}
	return out
}

func toRGB(m image.Image) *rgb {
	b := m.Bounds()
	w, h := b.Dx(), b.Dy()
	out := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	switch t := m.(type) {
	case *image.NRGBA:
		// 截图没有透明的地方；有也按不透明算（字的颜色不变）。
		for y := 0; y < h; y++ {
			src := t.Pix[(y)*t.Stride : (y)*t.Stride+w*4]
			dst := out.pix[y*w*3 : (y+1)*w*3]
			for x := 0; x < w; x++ {
				dst[x*3], dst[x*3+1], dst[x*3+2] = src[x*4], src[x*4+1], src[x*4+2]
			}
		}
	case *image.RGBA:
		for y := 0; y < h; y++ {
			src := t.Pix[(y)*t.Stride : (y)*t.Stride+w*4]
			dst := out.pix[y*w*3 : (y+1)*w*3]
			for x := 0; x < w; x++ {
				dst[x*3], dst[x*3+1], dst[x*3+2] = src[x*4], src[x*4+1], src[x*4+2]
			}
		}
	case *image.YCbCr:
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				yi := t.YOffset(b.Min.X+x, b.Min.Y+y)
				ci := t.COffset(b.Min.X+x, b.Min.Y+y)
				r, g, bb := color.YCbCrToRGB(t.Y[yi], t.Cb[ci], t.Cr[ci])
				i := (y*w + x) * 3
				out.pix[i], out.pix[i+1], out.pix[i+2] = r, g, bb
			}
		}
	case *image.NYCbCrA:
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				yi := t.YOffset(b.Min.X+x, b.Min.Y+y)
				ci := t.COffset(b.Min.X+x, b.Min.Y+y)
				r, g, bb := color.YCbCrToRGB(t.Y[yi], t.Cb[ci], t.Cr[ci])
				i := (y*w + x) * 3
				out.pix[i], out.pix[i+1], out.pix[i+2] = r, g, bb
			}
		}
	default:
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				c := color.NRGBAModel.Convert(m.At(b.Min.X+x, b.Min.Y+y)).(color.NRGBA)
				i := (y*w + x) * 3
				out.pix[i], out.pix[i+1], out.pix[i+2] = c.R, c.G, c.B
			}
		}
	}
	return out
}

// crop 取 [x, y, w, h] 这一块（已经裁到图里）。
// errOutside：要的那一块不在图里。
var errOutside = errors.New("region 不在图里")

func (m *rgb) crop(x, y, w, h int) (*rgb, error) {
	if x < 0 {
		w += x
		x = 0
	}
	if y < 0 {
		h += y
		y = 0
	}
	w = min(w, m.w-x)
	h = min(h, m.h-y)
	if w < 1 || h < 1 {
		return nil, errOutside
	}
	out := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	for r := 0; r < h; r++ {
		copy(out.pix[r*w*3:(r+1)*w*3], m.pix[((y+r)*m.w+x)*3:((y+r)*m.w+x+w)*3])
	}
	return out, nil
}

// planar 把图里 [x0, y0, cw, ch] 这一块缩放成 dw × dh（双线性，像素中心对齐），按 B、G、R 三个平面写进 dst，
// 每个值 v/127.5 − 1（−1～1）。dst 一个平面 stride × dh，宽 stride ≥ dw，多出的列不动（补的边）。
func planar(m *rgb, x0, y0, cw, ch, dw, dh int, dst []float32, stride int) {
	plane := stride * dh
	sx := float64(cw) / float64(dw)
	sy := float64(ch) / float64(dh)
	// 每一列的左右两个源像素和权重先算好。
	xa := make([]int, dw)
	xb := make([]int, dw)
	xw := make([]float32, dw)
	for dx := 0; dx < dw; dx++ {
		fx := (float64(dx)+0.5)*sx - 0.5
		if fx < 0 {
			fx = 0
		}
		ix := int(fx)
		if ix >= cw-1 {
			ix = cw - 1
			fx = float64(ix)
		}
		xa[dx] = x0 + ix
		xb[dx] = x0 + min(ix+1, cw-1)
		xw[dx] = float32(fx - float64(ix))
	}
	for dy := 0; dy < dh; dy++ {
		fy := (float64(dy)+0.5)*sy - 0.5
		if fy < 0 {
			fy = 0
		}
		iy := int(fy)
		if iy >= ch-1 {
			iy = ch - 1
			fy = float64(iy)
		}
		wy := float32(fy - float64(iy))
		ra := (y0 + iy) * m.w * 3
		rb := (y0 + min(iy+1, ch-1)) * m.w * 3
		for dx := 0; dx < dw; dx++ {
			a, b := xa[dx]*3, xb[dx]*3
			wx := xw[dx]
			o := dy*stride + dx
			for c := 0; c < 3; c++ {
				top := float32(m.pix[ra+a+c])*(1-wx) + float32(m.pix[ra+b+c])*wx
				bot := float32(m.pix[rb+a+c])*(1-wx) + float32(m.pix[rb+b+c])*wx
				v := top*(1-wy) + bot*wy
				// 平面顺序 B、G、R：c=0 是 R，放到第 2 个平面。
				dst[(2-c)*plane+o] = v/127.5 - 1
			}
		}
	}
}
