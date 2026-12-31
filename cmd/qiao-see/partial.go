package main

import "math"

// matchExposed 用露全的对象复核下层图案。对齐亮度后只比较露出的采样点。
// 如果局部和多个类别都很像，不拿边框的相似度当图案相同。
func matchExposed(m *rgb, tiles []*blkOut) {
	var refs []*slotQRef
	var hidden []*blkOut
	for _, t := range tiles {
		if !t.Top && t.Vis > 0 && t.Vis < 0.85 {
			hidden = append(hidden, t)
		}
	}
	if len(hidden) == 0 {
		return
	}
	q := newSlotQCtx(m, nil, 1, tiles, 0)
	if q == nil {
		return
	}
	// 同一类若包含外观相差很大的样本，不能据此认定下层对象可与它配对。
	ambiguous := map[string]bool{}
	for _, t := range tiles {
		if t.Top && t.Vis >= 0.85 && t.Type != nil {
			s := slotQSample(m, t.box)
			for _, r := range refs {
				if *r.u.Type == *t.Type && slotQDist(s, r.s, nil) > q.typ*0.8 {
					ambiguous[*t.Type] = true
				}
			}
			refs = append(refs, &slotQRef{u: t, s: s})
		}
	}
	for _, t := range hidden {
		h := q.underRef(t)
		if h == nil {
			continue
		}
		var name *string
		first, second := math.Inf(1), math.Inf(1)
		for _, r := range refs {
			v := slotQDist(r.s, h.s, h.mask)
			if name != nil && *name == *r.u.Type {
				first = min(first, v)
				continue
			}
			if v < first {
				second, first, name = first, v, r.u.Type
			} else if v < second {
				second = v
			}
		}
		// 至少有两个不同类别可比才计算相对把握，避免单一候选的 Inf/Inf。
		if math.IsInf(second, 1) {
			continue
		}
		if name != nil && !ambiguous[*name] && first < 0.45*q.typ && second-first > 0.16*q.typ && first < 0.7*second {
			t.Type = name
			t.TC = second / (first + second)
		} else if t.Type != nil && (ambiguous[*t.Type] || t.TC < 0.65 && (first > 0.65*q.typ || second-first < 0.08*q.typ)) {
			t.TC = min(t.TC, blkCoveredTC-0.02)
		}
	}
}
