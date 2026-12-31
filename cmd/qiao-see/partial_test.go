package main

import "testing"

// 四个相邻目标。最后一个左半边露着，右半边由另一图案盖住。
func TestMatchExposed(t *testing.T) {
	const side = 48
	m := &rgb{w: side * 4, h: side, pix: make([]byte, 4*side*side*3)}
	var tiles []*blkOut
	for i, name := range []string{"A", "B", "C", "C"} {
		item := &blkOut{box: [4]int{i * side, 0, side, side}, Type: &name, Top: i < 3, Vis: 1, vis: allVis(), face: [3]float64{200, 200, 200}}
		tiles = append(tiles, item)
		for y := 0; y < side; y++ {
			for x := 0; x < side; x++ {
				channel := i
				if i == 3 {
					channel = 1
					if x >= side/2 {
						channel = 2
					}
				}
				p := (y*m.w + i*side + x) * 3
				m.pix[p+channel] = 200
			}
		}
	}
	u := tiles[3]
	u.Vis = 0.5
	for i := range u.vis {
		u.vis[i] = i%blkGrid < blkGrid/2
	}
	matchExposed(m, tiles)
	if *u.Type != "B" || u.TC < blkCoveredTC || u.Top {
		t.Fatalf("visible half should match B without promoting to top: %s %v %v", *u.Type, u.TC, u.Top)
	}
	u.Type = nil
	u.TC = 0
	matchExposed(m, []*blkOut{tiles[1], u})
	if u.Type != nil || u.TC != 0 {
		t.Fatal("a single candidate is not evidence for a relative match")
	}
	u.Vis = 0.1
	for i := range u.vis {
		u.vis[i] = i%blkGrid == 0
	}
	matchExposed(m, tiles)
	if u.Type != nil {
		t.Fatal("an edge alone should not identify an object")
	}
}
