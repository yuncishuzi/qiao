/* 巧仔头像 · Qiao PFP engine.
 *
 * Original avatar generator in the spirit of botpfp.com: a round head that is
 * a real 3D ellipsoid, turned by yaw / pitch / roll. Every face part is drawn
 * flat in a local "sticker" frame and pasted onto the sphere with an affine
 * matrix, so tilted heads get the slanted, foreshortened eyes for free. Hair is
 * the part of the (slightly larger) hair ellipsoid above a hairline loop.
 *
 * Animation follows what we learned from studying Grok Bot's character
 * (grok-icon-study): damped springs stepped at a fixed 120 Hz, a blink queue
 * with occasional double blinks, per-state eye playlists with hold times,
 * per-state gaze pickers, small sine wobble on top, squash for bounces.
 * No geometry or numbers from either product are used here.
 *
 * Works in the browser (window.QiaoPFP) and in Node (module.exports).
 */
(function (root) {
  "use strict";

  const PI = Math.PI;
  const TAU = PI * 2;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const f1 = (n) => (Math.round(n * 10) / 10).toString();
  const f3 = (n) => (Math.round(n * 1000) / 1000).toString();
  const mod = (a, n) => ((a % n) + n) % n;

  // ── colour ────────────────────────────────────────────────────────────
  function hex2rgb(h) {
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgb2hex([r, g, b]) {
    return "#" + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
  }
  function mix(a, b, t) {
    const x = hex2rgb(a), y = hex2rgb(b);
    return rgb2hex([lerp(x[0], y[0], t), lerp(x[1], y[1], t), lerp(x[2], y[2], t)]);
  }
  const shade = (c, t) => mix(c, "#1a1214", t);
  const tint = (c, t) => mix(c, "#ffffff", t);
  const luma = (c) => {
    const [r, g, b] = hex2rgb(c);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  };

  // ── palettes ──────────────────────────────────────────────────────────
  const SKINS = {
    // East Asian range only: fair → light wheat-tan
    cream: "#fdf0e3", porcelain: "#fbe6d8", peach: "#f9dcc8", ivory: "#f6dcc4",
    wheat: "#f1d0ac", sand: "#eac39e", honey: "#e2b287",
  };
  const HAIR = {
    ink: "#2d2a2e", espresso: "#56403a", chestnut: "#875a3e", ginger: "#cc6e3b",
    honey: "#e2b45e", ash: "#cfc8bf", snow: "#f1eee8", rose: "#ec9fb0",
    coral: "#f08a72", sky: "#7db6ea", mint: "#86d1b4", lilac: "#a995dc",
    navy: "#34406a", teal: "#2f8c8a",
  };
  const CLOTH = {
    white: "#f5f3ef", cream: "#efe2c8", ink: "#2b2e36", navy: "#2f3f6b",
    red: "#d9504a", mustard: "#e3b23c", sage: "#8fb39a", sky: "#8cc1ea",
    rose: "#ef9db0", lilac: "#b8a6e6", charcoal: "#4a4d55", forest: "#2f6d55",
    orange: "#f0894a",
  };
  const BG = {
    cream: "#f5ede0", butter: "#f6d978", peach: "#f8c9ad", mint: "#c3e6d2",
    sky: "#c2dcf4", lilac: "#dcd1f4", rose: "#f5c9d3", sand: "#ead6b6",
    coral: "#f2957d", teal: "#6cb8b1", graphite: "#3b3b40", charcoal: "#2a2a2e", night: "#232838",
  };
  const BLUSH = { petal: "#f4a9a3", coral: "#f39b83", berry: "#e48aa6", dusty: "#d99a92", none: null };

  // ── 3D head ───────────────────────────────────────────────────────────
  const HEADS = {
    round: [1, 1, 1],
    mochi: [1.1, 0.93, 1],
    egg: [0.93, 1.06, 0.96],
    bean: [1.05, 0.97, 0.92],
  };

  function rotation(yaw, pitch, roll) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
    const Rx = [[1, 0, 0], [0, cp, -sp], [0, sp, cp]];
    const Rz = [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]];
    return mul3(Rz, mul3(Rx, Ry));
  }
  function mul3(A, B) {
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        C[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
    return C;
  }
  const apply = (M, v) => [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
  // lon: + to the viewer's right; lat: + up. Local frame: x right, y down, z to viewer.
  const sph = (lon, lat) => [Math.sin(lon) * Math.cos(lat), -Math.sin(lat), Math.cos(lon) * Math.cos(lat)];

  function makeHead(cx, cy, rad, axes, pose) {
    const R = rotation(pose.yaw, pose.pitch, pose.roll);
    const M = R.map((row) => [row[0] * axes[0], row[1] * axes[1], row[2] * axes[2]]);
    const H = { cx, cy, rad, axes, R, M };
    // local point (units of radius, before axis scaling) → screen [x, y, depth]
    H.local = (p) => {
      const q = apply(M, p);
      return [cx + rad * q[0], cy + rad * q[1], q[2]];
    };
    H.at = (lon, lat, r = 1) => H.local(sph(lon, lat).map((v) => v * r));
    // how much a surface point faces the viewer (−1..1)
    H.facing = (lon, lat) => {
      const u = sph(lon, lat);
      const n = apply(R, [u[0] / axes[0], u[1] / axes[1], u[2] / axes[2]]);
      return n[2] / Math.hypot(n[0], n[1], n[2]);
    };
    // SVG matrix that pastes a flat sticker (100 units = 1 radius) on the surface
    H.sticker = (lon, lat, r = 1, spin = 0) => {
      const u = sph(lon, lat);
      let e = [Math.cos(lon), 0, -Math.sin(lon)];
      let d = [Math.sin(lon) * Math.sin(lat), Math.cos(lat), Math.cos(lon) * Math.sin(lat)];
      if (spin) {
        const c = Math.cos(spin), s = Math.sin(spin);
        const e2 = e.map((v, i) => c * v + s * d[i]);
        const d2 = d.map((v, i) => -s * e[i] + c * v);
        e = e2; d = d2;
      }
      const E = apply(M, e), D = apply(M, d), O = H.local(u.map((v) => v * r));
      const k = (rad * r) / 100;
      return `matrix(${f3(E[0] * k)} ${f3(E[1] * k)} ${f3(D[0] * k)} ${f3(D[1] * k)} ${f1(O[0])} ${f1(O[1])})`;
    };
    // screen point of sticker-local (x, y) (100 units = 1 radius)
    H.stickerPoint = (lon, lat, r, x, y) => {
      const u = sph(lon, lat);
      const e = [Math.cos(lon), 0, -Math.sin(lon)];
      const d = [Math.sin(lon) * Math.sin(lat), Math.cos(lat), Math.cos(lon) * Math.sin(lat)];
      const E = apply(M, e), D = apply(M, d), O = H.local(u.map((v) => v * r));
      const k = (rad * r) / 100;
      return [O[0] + (E[0] * x + D[0] * y) * k, O[1] + (E[1] * x + D[1] * y) * k];
    };
    // outline of the ellipsoid scaled by k (orthographic → always an ellipse)
    H.outline = (k = 1) => {
      const p = M[0][0] ** 2 + M[0][1] ** 2 + M[0][2] ** 2;
      const s = M[1][0] ** 2 + M[1][1] ** 2 + M[1][2] ** 2;
      const q = M[0][0] * M[1][0] + M[0][1] * M[1][1] + M[0][2] * M[1][2];
      const ang = 0.5 * Math.atan2(2 * q, p - s);
      const m = (p + s) / 2, d = Math.sqrt(((p - s) / 2) ** 2 + q * q);
      const rx = Math.sqrt(m + d) * rad * k, ry = Math.sqrt(Math.max(m - d, 1e-6)) * rad * k;
      const c = Math.cos(ang), sn = Math.sin(ang);
      return {
        cx, cy, rx, ry, ang,
        point: (t) => [cx + c * rx * Math.cos(t) - sn * ry * Math.sin(t), cy + sn * rx * Math.cos(t) + c * ry * Math.sin(t)],
        angleOf: ([x, y]) => {
          const dx = x - cx, dy = y - cy;
          return Math.atan2((-sn * dx + c * dy) / ry, (c * dx + sn * dy) / rx);
        },
        // exact outline point in screen direction phi (no sampling → no jitter)
        toward: (phi) => {
          const dx = Math.cos(phi - ang), dy = Math.sin(phi - ang);
          const r = 1 / Math.hypot(dx / rx, dy / ry);
          return [cx + c * dx * r - sn * dy * r, cy + sn * dx * r + c * dy * r];
        },
        // params of the left-most, right-most and top-most outline points
        extremes: () => {
          const tx = Math.atan2(-sn * ry, c * rx), ty = Math.atan2(c * ry, sn * rx);
          const P = (t) => [cx + c * rx * Math.cos(t) - sn * ry * Math.sin(t), cy + sn * rx * Math.cos(t) + c * ry * Math.sin(t)];
          const [tL, tR] = P(tx)[0] < P(tx + PI)[0] ? [tx, tx + PI] : [tx + PI, tx];
          const tT = P(ty)[1] < P(ty + PI)[1] ? ty : ty + PI;
          return { tL, tR, tT };
        },
        pathD: `M${f1(cx + c * rx)} ${f1(cy + sn * rx)}A${f1(rx)} ${f1(ry)} ${f1((ang * 180) / PI)} 1 1 ${f1(cx - c * rx)} ${f1(cy - sn * rx)}A${f1(rx)} ${f1(ry)} ${f1((ang * 180) / PI)} 1 1 ${f1(cx + c * rx)} ${f1(cy + sn * rx)}Z`,
        svg: (fill, extra = "") =>
          `<ellipse cx="${f1(cx)}" cy="${f1(cy)}" rx="${f1(rx)}" ry="${f1(ry)}" transform="rotate(${f1((ang * 180) / PI)} ${f1(cx)} ${f1(cy)})" fill="${fill}"${extra}/>`,
      };
    };
    return H;
  }

  // ── path helpers ──────────────────────────────────────────────────────
  function smoothClosed(p) {
    const n = p.length;
    let d = `M${f1(p[0][0])} ${f1(p[0][1])}`;
    for (let i = 0; i < n; i++) {
      const p0 = p[(i - 1 + n) % n], p1 = p[i], p2 = p[(i + 1) % n], p3 = p[(i + 2) % n];
      d += `C${f1(p1[0] + (p2[0] - p0[0]) / 6)} ${f1(p1[1] + (p2[1] - p0[1]) / 6)} ${f1(p2[0] - (p3[0] - p1[0]) / 6)} ${f1(p2[1] - (p3[1] - p1[1]) / 6)} ${f1(p2[0])} ${f1(p2[1])}`;
    }
    return d + "Z";
  }
  function smoothOpen(p) {
    const n = p.length;
    let d = `M${f1(p[0][0])} ${f1(p[0][1])}`;
    for (let i = 0; i < n - 1; i++) {
      const p0 = p[Math.max(i - 1, 0)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(i + 2, n - 1)];
      d += `C${f1(p1[0] + (p2[0] - p0[0]) / 6)} ${f1(p1[1] + (p2[1] - p0[1]) / 6)} ${f1(p2[0] - (p3[0] - p1[0]) / 6)} ${f1(p2[1] - (p3[1] - p1[1]) / 6)} ${f1(p2[0])} ${f1(p2[1])}`;
    }
    return d;
  }
  const poly = (p) => "M" + p.map((q) => `${f1(q[0])} ${f1(q[1])}`).join("L") + "Z";

  // Region of the k-ellipsoid above (or below) a hairline loop lat = fn(lon),
  // as seen: the visible part of the loop, closed along the head's real 3D
  // rim on whichever side actually lies inside the region. Loop ends are
  // interpolated to the exact rim crossing so edges glide instead of
  // stepping from sample to sample while the head moves.
  function capPath(H, fn, k, N = 220, below = false) {
    const lons = [], lats = [], fz = [];
    for (let i = 0; i < N; i++) {
      const lon = -PI + (TAU * i) / N;
      lons.push(lon);
      lats.push(fn(lon));
      fz.push(H.facing(lon, lats[i]));
    }
    const inside = (lon, lat) => (below ? lat < fn(lon) : lat > fn(lon));
    const pt = (i) => H.at(lons[i], lats[i], k);
    if (fz.every((v) => v > 0)) return poly(lons.map((_, i) => pt(i)));
    if (!fz.some((v) => v > 0)) {
      // loop entirely hidden: region is all or nothing of the visible side
      const u = rimFrame(H);
      const mid = rimLonLat(u, 0, true);
      return inside(mid[0], mid[1]) ? H.outline(k).pathD : null;
    }
    // longest cyclic run of visible samples
    let best = null;
    for (let s = 0; s < N; s++) {
      if (!(fz[s] > 0) || fz[(s - 1 + N) % N] > 0) continue;
      let len = 0;
      while (fz[(s + len) % N] > 0 && len < N) len++;
      if (!best || len > best.len) best = { s, len };
    }
    // exact crossings at both ends of the run
    const cross = (iVis, iHid) => {
      let l0 = lons[iVis], l1 = lons[iHid];
      if (Math.abs(l1 - l0) > PI) l1 += l1 < l0 ? TAU : -TAU;
      const t = fz[iVis] / (fz[iVis] - fz[iHid]);
      const lon = lerp(l0, l1, clamp(t, 0, 1));
      return [lon, fn(lon)];
    };
    const sIdx = best.s, eIdx = (best.s + best.len - 1) % N;
    const cS = cross(sIdx, (sIdx - 1 + N) % N);
    const cE = cross(eIdx, (eIdx + 1) % N);
    const run = [H.at(cS[0], cS[1], k)];
    for (let j = 0; j < best.len; j++) run.push(pt((best.s + j) % N));
    run.push(H.at(cE[0], cE[1], k));
    // walk the rim from the end crossing back to the start crossing
    const fr = rimFrame(H);
    const phiOf = ([lon, lat]) => {
      const u = sph(lon, lat);
      return Math.atan2(dot(u, fr.u2), dot(u, fr.u1));
    };
    const pE = phiOf(cE), pS = phiOf(cS);
    let span = mod(pS - pE, TAU), dir = 1;
    const midIn = (d, sp) => {
      const [lon, lat] = rimLonLat(fr, pE + (d * sp) / 2);
      return inside(lon, lat);
    };
    if (!midIn(1, span) && midIn(-1, TAU - span)) { dir = -1; span = TAU - span; }
    const steps = Math.max(6, Math.ceil(span / 0.05));
    for (let j = 1; j < steps; j++) {
      const [lon, lat] = rimLonLat(fr, pE + (dir * span * j) / steps);
      run.push(H.at(lon, lat, k));
    }
    return poly(run);
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  // Unit-sphere directions u whose surface normal is side-on to the viewer
  // form a great circle; u1/u2 span it.
  function rimFrame(H) {
    const R = H.R, a = H.axes;
    const w = norm3([R[2][0] / a[0], R[2][1] / a[1], R[2][2] / a[2]]);
    const pick = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u1 = norm3(cross3(w, pick));
    const u2 = norm3(cross3(w, u1));
    return { u1, u2, w };
  }
  function rimLonLat(fr, phi, frontMid = false) {
    if (frontMid) {
      // point straight in front of the viewer (center of the visible side)
      const u = fr.w;
      return [Math.atan2(u[0], u[2]), Math.asin(clamp(-u[1], -1, 1))];
    }
    const c = Math.cos(phi), s = Math.sin(phi);
    const u = [c * fr.u1[0] + s * fr.u2[0], c * fr.u1[1] + s * fr.u2[1], c * fr.u1[2] + s * fr.u2[2]];
    return [Math.atan2(u[0], u[2]), Math.asin(clamp(-u[1], -1, 1))];
  }


  // Visible stroke along a lat loop (bands, goggles strap).
  function loopStroke(H, fn, k, from = -PI, to = PI, N = 160) {
    const segs = [];
    let cur = null;
    const TH = 0.04;
    let prev = null;
    for (let i = 0; i <= N; i++) {
      const lon = from + ((to - from) * i) / N;
      const lat = fn(lon);
      const f = H.facing(lon, lat);
      // exact point where the strap crosses the visibility threshold
      const edge = () => {
        const t = (prev.f - TH) / (prev.f - f);
        const l = lerp(prev.lon, lon, clamp(t, 0, 1));
        return H.at(l, fn(l), k);
      };
      if (f > TH) {
        if (!cur) { segs.push((cur = [])); if (prev) cur.push(edge()); }
        cur.push(H.at(lon, lat, k));
      } else {
        if (cur && prev) cur.push(edge());
        cur = null;
      }
      prev = { lon, f };
    }
    return segs.filter((s) => s.length > 1).map((s) => "M" + s.map((q) => `${f1(q[0])} ${f1(q[1])}`).join("L")).join("");
  }

  // Tapered crescent on the hair shell between two (lon, lat) points.
  // returns { d, op } — op fades the stroke out as it nears the rim, so it
  // never pops when part of it would go round the back
  function swoosh(H, k, a, b, wmax, bend = 0, N = 14) {
    let minF = 1;
    const latm = (a[1] + b[1]) / 2;
    const dx = (b[0] - a[0]) * Math.cos(latm), dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const L = [], R = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const bt = Math.sin(PI * t);
      const w = wmax * Math.pow(bt, 0.65);
      let lat = lerp(a[1], b[1], t) + bend * ny * bt;
      const cl = Math.max(Math.cos(lat), 0.2);
      let lon = lerp(a[0], b[0], t) + (bend * nx * bt) / cl;
      minF = Math.min(minF, H.facing(lon, lat));
      if (minF < 0.03) return null;
      L.push(H.at(lon + (nx * w) / cl, lat + ny * w, k));
      R.push(H.at(lon - (nx * w) / cl, lat - ny * w, k));
    }
    return { d: smoothClosed([...L, ...R.slice(1, -1).reverse()]), op: smooth(0.03, 0.2, minF) };
  }
  const fade = (op) => (op < 0.999 ? ` opacity="${f3(op)}"` : "");

  // ── hairline building blocks ──────────────────────────────────────────
  // half-table on |lon| (0..π), cosine-eased between knots
  function table(knots) {
    return (lon) => {
      const x = Math.abs(lon);
      for (let i = 0; i < knots.length - 1; i++) {
        const [x0, y0] = knots[i], [x1, y1] = knots[i + 1];
        if (x <= x1) {
          const t = (x - x0) / (x1 - x0);
          return lerp(y0, y1, (1 - Math.cos(t * PI)) / 2);
        }
      }
      return knots[knots.length - 1][1];
    };
  }
  // pointed strand tips hanging down across the front
  function strands(n, depth, phase = 0, inner = 0.95, outer = 1.3, sharp = 2) {
    const gap = 2.2 / n;
    return (lon) => {
      const w = 1 - smooth(inner, outer, Math.abs(lon));
      if (w <= 0) return 0;
      // broad locks with sharp notches between them; lean the tips sideways
      const x = (PI * (lon + phase)) / gap;
      const lean = x + 0.35 * Math.sin(2 * x);
      return depth * w * Math.pow(Math.abs(Math.cos(lean)), 1 / sharp);
    };
  }
  // The cap is hair glued to the head; below ear level hair hangs instead
  // (locks / curtains), otherwise looking up shows it wrapped under the jaw.
  const CAP_FLOOR = -0.45;
  const hairline = (base, tips, tilt = 0) => (lon) =>
    Math.max(base(lon) - (tips ? tips(lon) : 0) + tilt * Math.sin(clamp(lon, -PI / 2, PI / 2)), CAP_FLOOR);

  // ── hair styles ───────────────────────────────────────────────────────
  // Each returns { back: [], cap: {fn, under}, front: [], extras }
  const B = (lon, lat, r) => sph(lon, lat).map((v) => v * r);

  const HAIRSTYLES = {
    bob: {
      label: "齐耳短发",
      base: table([[0, 0.44], [0.75, 0.38], [1.12, 0.06], [1.42, -0.6], [2.2, -0.72], [PI, -0.75]]),
      tips: strands(4, 0.33, 0.12, 0.95, 1.3, 1.25),
      under: strands(4, 0.37, 0.32, 0.95, 1.3, 1.25),
      back: (side) => [[side * 0.95, 0.2, -0.2], [side * 1.12, 0.62, -0.1], [side * 1.0, 0.98, -0.2], [side * 0.55, 0.82, -0.6], [side * 0.6, 0.1, -0.8]],
      locks: true,
      shine: [0.45, 0.72],
    },
    long: {
      label: "长直发",
      base: table([[0, 0.44], [0.75, 0.36], [1.12, 0.06], [1.42, -0.62], [2.2, -0.75], [PI, -0.8]]),
      tips: strands(4, 0.3, -0.05, 0.95, 1.3, 1.25),
      under: strands(4, 0.34, 0.22, 0.95, 1.3, 1.25),
      backLong: true,
      locks: true,
      shine: [0.45, 0.72],
    },
    sidepart: {
      label: "侧分刘海",
      base: table([[0, 0.4], [0.8, 0.32], [1.15, 0.0], [1.42, -0.45], [2.2, -0.6], [PI, -0.65]]),
      tips: strands(4, 0.3, 0.35, 0.9, 1.35, 1.6),
      under: strands(4, 0.36, 0.05, 0.9, 1.35, 1.6),
      tilt: 0.17,
      back: (side) => [[side * 0.98, 0.3, -0.2], [side * 1.08, 0.6, -0.1], [side * 0.9, 0.82, -0.3], [side * 0.5, 0.7, -0.7]],
      shine: [0.5, 0.78],
    },
    pixie: {
      label: "短碎发",
      base: table([[0, 0.56], [0.8, 0.46], [1.25, 0.2], [1.55, -0.1], [2.3, -0.3], [PI, -0.36]]),
      tips: strands(5, 0.2, 0.12, 0.95, 1.4, 1.4),
      under: strands(4, 0.25, 0.3, 0.95, 1.4, 1.4),
      tufts: [[-0.5, 1.15, 0.5], [0.15, 1.2, 0.55], [0.8, 1.05, 0.45], [-1.3, 1.0, 0.4], [1.6, 0.95, 0.4]],
      shine: [0.62, 0.86],
    },
    ponytail: {
      label: "高马尾",
      base: table([[0, 0.62], [0.8, 0.52], [1.25, 0.28], [1.55, -0.12], [2.3, -0.3], [PI, -0.32]]),
      tips: strands(9, 0.07, 0.0, 1.0, 1.4, 1),
      under: strands(9, 0.1, 0.12, 1.0, 1.4, 1),
      tail: "high",
      wisps: true,
      shine: [0.68, 0.9],
    },
    twintails: {
      label: "双马尾",
      base: table([[0, 0.5], [0.8, 0.42], [1.2, 0.18], [1.5, -0.2], [2.3, -0.35], [PI, -0.38]]),
      tips: strands(5, 0.22, 0.1, 0.95, 1.3, 1.4),
      under: strands(4, 0.28, 0.3, 0.95, 1.3, 1.4),
      tail: "twin",
      shine: [0.58, 0.82],
    },
    buns: {
      label: "丸子头",
      base: table([[0, 0.58], [0.8, 0.5], [1.25, 0.25], [1.55, -0.1], [2.3, -0.3], [PI, -0.32]]),
      tips: strands(5, 0.14, 0.05, 0.95, 1.3, 1.4),
      under: strands(4, 0.18, 0.2, 0.95, 1.3, 1.4),
      buns: true,
      wisps: true,
      shine: [0.66, 0.88],
    },
    curly: {
      label: "小卷毛",
      puffs: true,
      base: table([[0, 0.5], [0.9, 0.42], [1.35, 0.1], [1.7, -0.25], [PI, -0.4]]),
    },
    hime: {
      label: "公主切",
      base: table([[0, 0.24], [0.82, 0.22], [0.98, 0.0], [1.15, -0.72], [2.2, -0.82], [PI, -0.85]]),
      tips: strands(7, 0.05, 0.05, 0.85, 0.98, 6),
      under: strands(7, 0.08, 0.2, 0.85, 0.98, 6),
      backLong: true,
      locks: true,
      parts: [[-0.7, -0.62, 0.05], [-0.15, -0.12, 0.045], [0.4, 0.36, 0.05]],
      shine: [0.5, 0.74],
    },
    messy: {
      label: "乱翘毛",
      base: table([[0, 0.42], [0.75, 0.36], [1.1, 0.02], [1.4, -0.5], [2.2, -0.62], [PI, -0.65]]),
      tips: strands(6, 0.3, 0.15, 0.95, 1.35, 1.2),
      under: strands(5, 0.36, 0.33, 0.95, 1.35, 1.2),
      flicks: [-118, -96, -70, 72, 96, 120, 142, -142],
      ahoge: true,
      locks: true,
      back: (side) => [[side * 0.95, 0.2, -0.2], [side * 1.14, 0.55, -0.1], [side * 0.98, 0.9, -0.2], [side * 0.55, 0.75, -0.6], [side * 0.6, 0.1, -0.8]],
      shine: [0.5, 0.76],
    },
    wavy: {
      label: "长卷发",
      base: table([[0, 0.42], [0.75, 0.36], [1.1, 0.08], [1.4, -0.55], [2.2, -0.75], [PI, -0.8]]),
      tips: strands(4, 0.24, 0.0, 0.95, 1.3, 1.1),
      under: strands(4, 0.28, 0.25, 0.95, 1.3, 1.1),
      backLong: "wavy",
      locks: true,
      flicks: [100, 125, -100, -125],
      shine: [0.5, 0.76],
    },
    bald: { label: "光头", none: true },
  };

  // ── outfits ───────────────────────────────────────────────────────────
  const OUTFITS = {
    tee: "圆领 T 恤", turtleneck: "高领毛衣", hoodie: "连帽衫", shirt: "衬衫",
    sailor: "水手服", blazer: "西装领带", overalls: "背带裤", labcoat: "白大褂",
  };
  const BACKGROUNDS = { solid: "纯色", rays: "放射", dots: "波点", stripes: "斜纹", halo: "光圈", split: "撞色" };
  const ACCESSORIES = {
    glasses: "圆眼镜", goggles: "护目镜", headphones: "耳机",
    catears: "猫耳", flower: "小花", beanie: "毛线帽",
    mustache: "八字胡", freckles: "雀斑", bandaid: "创可贴", star: "星星发夹",
    cap: "棒球帽", crown: "王冠", tiara: "小皇冠", ahoge: "呆毛",
    bow: "蝴蝶结", qclip: "Q 发夹",
  };
  const EYES = {
    open: "豆豆眼", happy: "开心", closed: "睡着", wink: "眨眼", wide: "圆眼",
    sparkle: "闪亮", excited: "><", sleepy: "困", sad: "委屈", focus: "专注", ponder: "琢磨",
  };
  const MOUTHS = { none: "无", smile: "微笑", cat: "猫嘴", o: "哦", flat: "一字", grin: "大笑", hmm: "嗯~" };

  const DEFAULTS = {
    head: "round", skin: "cream", blush: "petal",
    hair: "bob", hairColor: "espresso",
    outfit: "tee", outfitColor: "sky",
    bg: "solid", bgColor: "cream",
    acc: [], eyes: "open", mouth: "none",
    yaw: -0.42, pitch: 0.0, roll: 0.3,
    x: 0.42, y: 0.53, scale: 0.4,
  };

  // ── untrusted params ──────────────────────────────────────────────────
  // A look comes from Bot settings (editable by the user and by Bots, synced
  // between computers), and its values end up inside SVG markup. render,
  // fromQuery and Live all take it through normalize first: a colour is a
  // palette name or #hex, a kind is one of the known ones, a pose number is
  // clamped; anything else is that field's default. Valid looks draw exactly
  // as before.
  const HEX = /^#[0-9a-fA-F]{3,8}$/;
  const RANGES = {
    yaw: [-PI / 2, PI / 2], pitch: [-PI / 2, PI / 2], roll: [-PI / 2, PI / 2],
    x: [0, 1], y: [0, 1], scale: [0.05, 1],
  };
  const own = (o, k) => typeof k === "string" && Object.prototype.hasOwnProperty.call(o, k);
  const kindOf = (o, v, d) => (own(o, v) ? v : d);
  const colorOf = (o, v, d) => (own(o, v) || (typeof v === "string" && HEX.test(v)) ? v : d);
  function normalize(params) {
    const p = Object.assign({}, DEFAULTS, params);
    const acc = Array.isArray(p.acc) ? p.acc : typeof p.acc === "string" ? p.acc.split(",") : [];
    const out = {
      head: kindOf(HEADS, p.head, DEFAULTS.head),
      skin: colorOf(SKINS, p.skin, DEFAULTS.skin),
      blush: colorOf(BLUSH, p.blush, DEFAULTS.blush),
      hair: kindOf(HAIRSTYLES, p.hair, DEFAULTS.hair),
      hairColor: colorOf(HAIR, p.hairColor, DEFAULTS.hairColor),
      outfit: kindOf(OUTFITS, p.outfit, DEFAULTS.outfit),
      outfitColor: colorOf(CLOTH, p.outfitColor, DEFAULTS.outfitColor),
      bg: kindOf(BACKGROUNDS, p.bg, DEFAULTS.bg),
      bgColor: colorOf(BG, p.bgColor, DEFAULTS.bgColor),
      acc: acc.filter((a) => own(ACCESSORIES, a)),
      eyes: kindOf(EYES, p.eyes, DEFAULTS.eyes),
      mouth: kindOf(MOUTHS, p.mouth, DEFAULTS.mouth),
    };
    for (const k of Object.keys(RANGES)) {
      const v = typeof p[k] === "number" ? p[k] : parseFloat(p[k]);
      out[k] = Number.isFinite(v) ? clamp(v, RANGES[k][0], RANGES[k][1]) : DEFAULTS[k];
    }
    return out;
  }
  // Text that goes inside an attribute value (colours are checked already; this
  // keeps a quote from ever closing the attribute).
  const attr = (v) => String(v).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
  const sizeOf = (v) => (typeof v === "number" && v > 0 && Number.isFinite(v)) || (typeof v === "string" && /^\d+(\.\d+)?(%|px)?$/.test(v)) ? v : 512;

  // ── render ────────────────────────────────────────────────────────────
  let uidSeq = 0;
  /**
   * render(params, live?) → SVG string.
   * live: { yaw, pitch, roll (added), gazeX, gazeY, openL, openR, eyes, mouth,
   *         squash, lift, extra: [svg strings drawn on top] }
   */
  function render(params, live = {}, opts = {}) {
    const p = normalize(params);
    const size = sizeOf(opts.size || 512);
    const uid = "q" + (++uidSeq).toString(36);
    const W = 512;
    const skin = attr(own(SKINS, p.skin) ? SKINS[p.skin] : p.skin);
    const hairC = attr(own(HAIR, p.hairColor) ? HAIR[p.hairColor] : p.hairColor);
    const cloth = attr(own(CLOTH, p.outfitColor) ? CLOTH[p.outfitColor] : p.outfitColor);
    const bgC = attr(own(BG, p.bgColor) ? BG[p.bgColor] : p.bgColor);
    const blush = own(BLUSH, p.blush) ? BLUSH[p.blush] : attr(p.blush);
    const acc = new Set(p.acc);
    const style = HAIRSTYLES[p.hair];
    const ink = "#211c1f";

    const pose = {
      yaw: p.yaw + (live.yaw || 0),
      pitch: p.pitch + (live.pitch || 0),
      roll: p.roll + (live.roll || 0),
    };
    const rad = p.scale * W;
    const squash = live.squash || 1;
    const cx = p.x * W + (live.dx || 0);
    const cy = p.y * W - (live.lift || 0);
    const H = makeHead(cx, cy, rad, HEADS[p.head] || HEADS.round, pose);
    const K = 1.1; // hair shell

    const out = [];
    const push = (s) => s && out.push(s);

    // background
    out.push(background(p.bg, bgC, uid, W, cx, cy));

    // squash group around the chin
    const chinY = cy + rad * 0.95;
    const sq = squash !== 1 ? ` transform="translate(${f1(cx)} ${f1(chinY)}) scale(${f3(1 / Math.sqrt(squash))} ${f3(squash)}) translate(${f1(-cx)} ${f1(-chinY)})"` : "";

    // body (does not rotate with the head, follows yaw a little)
    out.push(`<g${sq}>`);

    // back layer: back hair, tails, ears, cat ears
    const back = [], mid = [], front = [], top = [];
    const hairDark = shade(hairC, 0.24), hairLight = mix(hairC, luma(hairC) > 0.7 ? "#ffffff" : "#ffe6cc", luma(hairC) > 0.7 ? 0.6 : 0.24);
    const skinDark = mix(skin, "#d9806b", 0.28);

    if (!style.none) hairBack(style, H, hairC, hairDark, back, front);
    // ears
    const earFront = [];
    for (const s of [-1, 1]) {
      const fz = H.facing(s * 1.8, -0.1);
      if (fz < -0.45) continue;
      const e = H.at(s * 1.8, -0.1, 1.0);
      const r = rad * 0.17;
      const svg = `<ellipse cx="${f1(e[0])}" cy="${f1(e[1])}" rx="${f1(r * 0.78)}" ry="${f1(r)}" transform="rotate(${f1((pose.roll * 180) / PI)} ${f1(e[0])} ${f1(e[1])})" fill="${skinDark}"/>`;
      back.push({ z: e[2], svg });
    }
    if (acc.has("catears")) back.push({ z: -9, svg: catEars(H, hairC, skin) });
    if (acc.has("headphones")) headphones(H, rad, back, top);
    back.sort((a, b) => a.z - b.z).forEach((b) => out.push(b.svg));
    // clothes go over back hair: hair hangs behind the shoulders
    // the torso barely turns with live head turns (only the pose's own turn
    // and a fifth of the live one), so looking around does not swing it
    const Hb = live.yaw || live.roll
      ? makeHead(cx, cy, rad, HEADS[p.head] || HEADS.round, { yaw: p.yaw + (live.yaw || 0) * 0.2, pitch: pose.pitch, roll: p.roll + (live.roll || 0) * 0.3 })
      : H;
    out.push(body(p, Hb, cloth, skin, uid, H));

    // head
    const face = H.outline(1);
    out.push(face.svg(skin));
    // soft shade under the hair line / chin
    earFront.forEach((e) => out.push(e.svg));

    // face stickers. Gaze slides the whole face as one piece over the head
    // (like a face printed on a ball), so eyes, blush, mustache, glasses,
    // bandaid… can never drift apart from each other.
    const fLon = (live.gazeX || 0) * 0.1;
    const fLat = (live.gazeY || 0) * 0.07;
    const at = (lon, lat) => [lon + fLon, lat + fLat];
    const eyeLon = 0.36, eyeLat = -0.13;
    const eyeSpin = 0.22 * Math.sign(pose.roll || 1);
    const stick = (lon, lat, min, svg, r = 1, spin = 0) => {
      const [lo, la] = at(lon, lat);
      const op = smooth(min, min + 0.12, H.facing(lo, la));
      if (op > 0) out.push(`<g transform="${H.sticker(lo, la, r, spin)}"${fade(op)}>${svg}</g>`);
    };
    out.push(`<clipPath id="${uid}f">${face.svg("#000")}</clipPath><g clip-path="url(#${uid}f)">`);
    if (blush) for (const s of [-1, 1]) stick(s * 0.6, -0.34, 0.05, `<ellipse rx="13" ry="8" fill="${blush}" opacity=".62"/>`);
    if (acc.has("freckles")) {
      for (const s of [-1, 1]) for (const [dl, dt] of [[-0.06, 0.02], [0.02, -0.03], [0.08, 0.03]])
        stick(s * (0.52 + dl), -0.36 + dt, 0.1, `<circle r="2.2" fill="${shade(skin, 0.35)}"/>`);
    }
    const eyes = live.eyes || p.eyes;
    for (const s of [-1, 1]) {
      const open = s < 0 ? (live.openL ?? 1) : (live.openR ?? 1);
      stick(s * eyeLon, eyeLat, 0.04, eye(eyes, s, open, ink), 1, eyeSpin);
    }
    const mouth = live.mouth || p.mouth;
    if (mouth !== "none") stick(0, -0.52, 0.05, mouthSvg(mouth, ink));
    if (acc.has("bandaid")) stick(-0.62, -0.14, 0.05, `<rect x="-13" y="-5" width="26" height="10" rx="5" fill="#f2c79a"/><rect x="-4" y="-5" width="8" height="10" fill="#e5b07d"/>`, 1, 0.5);
    out.push("</g>");
    if (acc.has("mustache")) {
      // two halves, each pasted at its own spot, so the wings bend with the head
      for (const s of [-1, 1]) stick(s * 0.27, -0.56, 0.0, `<g transform="translate(${-s * 27} 0) scale(1.25)">${mustacheHalf(hairC, s)}</g>`);
    }

    // hair cap
    const hat = acc.has("cap") || acc.has("beanie");
    if (!style.none) hairCap(hat ? Object.assign({}, style, { tufts: null, ahoge: false }) : style, H, K, hairC, hairDark, hairLight, out, uid);
    front.sort((a, b) => a.z - b.z).forEach((b) => out.push(b.svg));

    // top accessories
    if (acc.has("beanie")) out.push(beanie(H, cloth, rad));
    if (acc.has("goggles")) out.push(goggles(H, rad, style.none ? 1.0 : K - 0.02));
    if (acc.has("glasses")) out.push(`<clipPath id="${uid}g">${H.outline(1.05).svg("#000")}</clipPath><g clip-path="url(#${uid}g)">${glasses(H, eyeLon, eyeLat, fLon, fLat)}</g>`);
    const clip = (lon, lat, spin, svg) => {
      const op = smooth(0.05, 0.17, H.facing(lon, lat));
      if (op > 0) out.push(`<g transform="${H.sticker(lon, lat, K + 0.02, spin)}"${fade(op)}>${svg}</g>`);
    };
    if (acc.has("flower") && !style.none) clip(0.82, 0.5, 0, flower());
    if (acc.has("star") && !style.none) clip(-0.8, 0.48, 0.2, star());
    if (acc.has("bow") && !style.none) clip(0.74, 0.56, -0.35, bow());
    if (acc.has("qclip") && !style.none) clip(0.8, 0.5, -0.25, qclip());
    if (acc.has("ahoge") && !hat && !style.ahoge && !style.none) out.push(ahoge(H, K, rad, hairC));
    if (acc.has("cap")) out.push(baseballCap(H, cloth, rad));
    if (acc.has("crown")) out.push(crown(H, style.none ? 1 : K, rad, "crown"));
    if (acc.has("tiara")) out.push(crown(H, style.none ? 1 : K, rad, "tiara"));
    top.sort((a, b) => a.z - b.z).forEach((b) => out.push(b.svg));
    out.push("</g>");
    if (live.extra) out.push(...live.extra);

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${W}" width="${size}" height="${size}">${out.join("")}</svg>`;
  }

  // ── pieces ────────────────────────────────────────────────────────────
  function background(kind, c, uid, W, cx, cy) {
    const dark = luma(c) < 0.35;
    const alt = dark ? tint(c, 0.1) : shade(c, 0.07);
    let s = `<rect width="${W}" height="${W}" fill="${c}"/>`;
    if (kind === "rays") {
      const ox = cx + 40, oy = cy - 60, n = 18, L = 900;
      for (let i = 0; i < n; i++) {
        const a0 = (TAU * i) / n, a1 = a0 + TAU / n / 2;
        s += `<path d="M${f1(ox)} ${f1(oy)}L${f1(ox + L * Math.cos(a0))} ${f1(oy + L * Math.sin(a0))}L${f1(ox + L * Math.cos(a1))} ${f1(oy + L * Math.sin(a1))}Z" fill="${alt}"/>`;
      }
    } else if (kind === "dots") {
      s += `<pattern id="${uid}d" width="48" height="48" patternUnits="userSpaceOnUse" patternTransform="rotate(18)"><circle cx="12" cy="12" r="6" fill="${alt}"/><circle cx="36" cy="36" r="6" fill="${alt}"/></pattern><rect width="${W}" height="${W}" fill="url(#${uid}d)"/>`;
    } else if (kind === "stripes") {
      s += `<pattern id="${uid}s" width="44" height="44" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)"><rect width="22" height="44" fill="${alt}"/></pattern><rect width="${W}" height="${W}" fill="url(#${uid}s)"/>`;
    } else if (kind === "halo") {
      for (let r = 330; r > 60; r -= 60) s += `<circle cx="${f1(cx)}" cy="${f1(cy - 20)}" r="${r}" fill="${r % 120 === 90 ? alt : c}"/>`;
    } else if (kind === "split") {
      s += `<path d="M0 ${W * 0.72}L${W} ${W * 0.28}L${W} ${W}L0 ${W}Z" fill="${alt}"/>`;
    }
    return s;
  }

  function body(p, H, cloth, skin, uid, Hhead = H) {
    const { rad, cx, cy } = H;
    // Neck hangs from under the chin along the head's own down axis; the
    // shoulders follow part of the head's tilt (necks bend, torsos less).
    const anchor = H.local([0, 0.84, 0.35]);
    const down = H.local([0, 1, 0]);
    const tilt = (Math.atan2(down[1] - cy, down[0] - cx) - PI / 2) * 0.6;
    const bx = anchor[0];
    const topY = anchor[1];
    const Wd = rad * 1.35, bottom = topY + rad * 2.4;
    const dark = shade(cloth, 0.16);
    const skinDark = shade(skin, 0.16);
    const shape = `M${f1(bx - Wd)} ${f1(bottom)}C${f1(bx - Wd)} ${f1(topY + rad * 0.3)} ${f1(bx - Wd * 0.7)} ${f1(topY)} ${f1(bx)} ${f1(topY)}C${f1(bx + Wd * 0.7)} ${f1(topY)} ${f1(bx + Wd)} ${f1(topY + rad * 0.3)} ${f1(bx + Wd)} ${f1(bottom)}Z`;
    let s = "";
    // the neck stays under the chin, wherever the head has turned
    // (only a short way off the torso, or it shows beside the collar)
    const nx = bx + clamp((Hhead.local([0, 0.84, 0.35])[0] - bx) * Math.cos(tilt), -rad * 0.1, rad * 0.1);
    const neck = `<rect x="${f1(nx - rad * 0.24)}" y="${f1(topY - rad * 0.42)}" width="${f1(rad * 0.48)}" height="${f1(rad * 0.6)}" rx="${f1(rad * 0.12)}" fill="${skinDark}"/>`;
    const o = p.outfit;
    if (o === "hoodie") {
      s += `<ellipse cx="${f1(bx)}" cy="${f1(topY + rad * 0.05)}" rx="${f1(rad * 0.85)}" ry="${f1(rad * 0.3)}" fill="${dark}"/>`;
    }
    s += neck;
    const fill = o === "labcoat" ? CLOTH.white : cloth;
    s += `<path d="${shape}" fill="${fill}"/>`;
    const neckline = (w, d, c) => `<path d="M${f1(bx - w)} ${f1(topY - 2)}Q${f1(bx)} ${f1(topY + d)} ${f1(bx + w)} ${f1(topY - 2)}Z" fill="${c}"/>`;
    if (o === "tee") s += neckline(rad * 0.3, rad * 0.3, skinDark) + `<path d="M${f1(bx - rad * 0.33)} ${f1(topY - 2)}Q${f1(bx)} ${f1(topY + rad * 0.36)} ${f1(bx + rad * 0.33)} ${f1(topY - 2)}" fill="none" stroke="${dark}" stroke-width="${f1(rad * 0.05)}"/>`;
    if (o === "turtleneck") {
      s += `<rect x="${f1(bx - rad * 0.32)}" y="${f1(topY - rad * 0.22)}" width="${f1(rad * 0.64)}" height="${f1(rad * 0.34)}" rx="${f1(rad * 0.1)}" fill="${dark}"/>`;
      for (let i = -2; i <= 2; i++) s += `<line x1="${f1(bx + i * rad * 0.11)}" y1="${f1(topY - rad * 0.18)}" x2="${f1(bx + i * rad * 0.11)}" y2="${f1(topY + rad * 0.08)}" stroke="${shade(cloth, 0.28)}" stroke-width="${f1(rad * 0.025)}" stroke-linecap="round"/>`;
    }
    if (o === "hoodie") {
      s += neckline(rad * 0.28, rad * 0.24, skinDark);
      for (const k of [-1, 1]) s += `<path d="M${f1(bx + k * rad * 0.16)} ${f1(topY + rad * 0.12)}l${f1(k * rad * 0.04)} ${f1(rad * 0.4)}" stroke="${CLOTH.white}" stroke-width="${f1(rad * 0.04)}" stroke-linecap="round"/>`;
    }
    if (o === "shirt" || o === "blazer" || o === "labcoat") {
      s += neckline(rad * 0.24, rad * 0.4, skinDark);
      const collar = o === "shirt" ? tint(cloth, 0.55) : CLOTH.white;
      for (const k of [-1, 1]) s += `<path d="M${f1(bx + k * rad * 0.27)} ${f1(topY - rad * 0.06)}L${f1(bx + k * rad * 0.03)} ${f1(topY + rad * 0.4)}L${f1(bx + k * rad * 0.42)} ${f1(topY + rad * 0.28)}Z" fill="${collar}" stroke="${shade(collar, 0.12)}" stroke-width="2" stroke-linejoin="round"/>`;
      if (o === "blazer") {
        s += `<path d="M${f1(bx - rad * 0.06)} ${f1(topY + rad * 0.3)}L${f1(bx + rad * 0.06)} ${f1(topY + rad * 0.3)}L${f1(bx + rad * 0.1)} ${f1(topY + rad * 0.9)}L${f1(bx)} ${f1(topY + rad)}L${f1(bx - rad * 0.1)} ${f1(topY + rad * 0.9)}Z" fill="${CLOTH.red}"/>`;
        for (const k of [-1, 1]) s += `<path d="M${f1(bx + k * rad * 0.45)} ${f1(topY + rad * 0.05)}L${f1(bx + k * rad * 0.16)} ${f1(topY + rad * 0.85)}L${f1(bx + k * rad * 0.7)} ${f1(topY + rad * 0.5)}Z" fill="${dark}"/>`;
      }
      if (o === "labcoat") for (const k of [-1, 1]) s += `<path d="M${f1(bx + k * rad * 0.45)} ${f1(topY + rad * 0.05)}L${f1(bx + k * rad * 0.12)} ${f1(topY + rad * 0.9)}L${f1(bx + k * rad * 0.68)} ${f1(topY + rad * 0.55)}Z" fill="${shade(CLOTH.white, 0.08)}"/>`;
      if (o === "labcoat") s += `<path d="M${f1(bx - rad * 0.12)} ${f1(topY + rad * 0.3)}L${f1(bx + rad * 0.12)} ${f1(topY + rad * 0.3)}L${f1(bx)} ${f1(topY + rad * 0.9)}Z" fill="${cloth}"/>`;
    }
    if (o === "sailor") {
      s += `<path d="M${f1(bx - rad * 0.95)} ${f1(topY + rad * 0.3)}Q${f1(bx - rad * 0.6)} ${f1(topY - rad * 0.05)} ${f1(bx - rad * 0.3)} ${f1(topY - rad * 0.04)}L${f1(bx)} ${f1(topY + rad * 0.5)}L${f1(bx + rad * 0.3)} ${f1(topY - rad * 0.04)}Q${f1(bx + rad * 0.6)} ${f1(topY - rad * 0.05)} ${f1(bx + rad * 0.95)} ${f1(topY + rad * 0.3)}L${f1(bx + rad)} ${f1(bottom)}L${f1(bx - rad)} ${f1(bottom)}Z" fill="${CLOTH.navy}"/>`;
      s += `<path d="M${f1(bx - rad * 0.27)} ${f1(topY)}L${f1(bx)} ${f1(topY + rad * 0.45)}L${f1(bx + rad * 0.27)} ${f1(topY)}Z" fill="${skinDark}"/>`;
      s += `<path d="M${f1(bx - rad * 0.2)} ${f1(topY + rad * 0.42)}L${f1(bx + rad * 0.2)} ${f1(topY + rad * 0.42)}L${f1(bx + rad * 0.08)} ${f1(topY + rad * 0.62)}L${f1(bx + rad * 0.2)} ${f1(topY + rad * 0.95)}L${f1(bx - rad * 0.2)} ${f1(topY + rad * 0.95)}L${f1(bx - rad * 0.08)} ${f1(topY + rad * 0.62)}Z" fill="${CLOTH.red}"/>`;
    }
    if (o === "overalls") {
      s += neckline(rad * 0.3, rad * 0.3, skinDark);
      s += `<rect x="${f1(bx - rad * 0.5)}" y="${f1(topY + rad * 0.5)}" width="${f1(rad)}" height="${f1(rad)}" rx="${f1(rad * 0.1)}" fill="${CLOTH.navy}"/>`;
      for (const k of [-1, 1]) s += `<path d="M${f1(bx + k * rad * 0.62)} ${f1(topY + rad * 0.08)}L${f1(bx + k * rad * 0.4)} ${f1(topY + rad * 0.6)}" stroke="${CLOTH.navy}" stroke-width="${f1(rad * 0.13)}" stroke-linecap="round"/><circle cx="${f1(bx + k * rad * 0.4)}" cy="${f1(topY + rad * 0.58)}" r="${f1(rad * 0.04)}" fill="${CLOTH.mustard}"/>`;
    }
    return `<g transform="rotate(${f1((tilt * 180) / PI)} ${f1(bx)} ${f1(topY)})">${s}</g>`;
  }

  function hairBack(style, H, c, dark, back, front) {
    const { rad } = H;
    const L = (pts) => pts.map((q) => H.local(q));
    if (style.back) {
      for (const s of [-1, 1]) {
        const pts = L(style.back(s));
        back.push({ z: -5, svg: `<path d="${smoothClosed(pts)}" fill="${dark}"/>` });
      }
    }
    if (style.backLong) {
      // Long hair hangs with gravity: it follows the hair outline over the
      // top, then falls straight down the screen from the widest points,
      // whatever the head's pitch. Drawn behind the body (see render).
      const sil = H.outline(1.1);
      // exact left/right/top outline points, then a fixed number of steps
      // between them, so the curtain moves smoothly with the head
      const { tL, tR, tT } = sil.extremes();
      const d1 = mod(tR - tL, TAU);
      const goesOverTop = mod(tT - tL, TAU) < d1;
      const span = goesOverTop ? d1 : -(TAU - d1);
      const pts = [];
      for (let j = 0; j <= 40; j++) pts.push(sil.point(tL + (span * j) / 40));
      const ring = { L: pts[0], R: pts[40] };
      const wavy = style.backLong === "wavy";
      const drop = rad * 1.6;
      const edge = (p0, side) => {
        const out = [];
        for (let j = 1; j <= 8; j++) {
          const t = j / 8;
          const flare = rad * (0.1 * Math.sin(Math.min(t * 1.6, 1) * PI * 0.5) - 0.04 * t);
          const wave = wavy ? rad * 0.07 * Math.sin(t * PI * 4.5) : 0;
          out.push([p0[0] + side * (flare + wave), p0[1] + drop * t]);
        }
        return out;
      };
      const right = edge(ring.R, 1), left = edge(ring.L, -1);
      back.push({ z: -6, svg: `<path d="${smoothClosed([...pts, ...right, ...left.reverse()])}" fill="${dark}"/>` });
    }
    if (style.locks) {
      for (const s of [-1, 1]) {
        const ring = [];
        for (let i = 0; i <= 8; i++) { const t = i / 8; ring.push(B(s * lerp(1.18, 1.32, t), lerp(0.4, -0.66, t), 1.075)); }
        ring.push([s * 0.84, 0.98, 0.05]);
        for (let i = 8; i >= 0; i--) { const t = i / 8; ring.push(B(s * lerp(1.55, 1.7, t), lerp(0.4, -0.66, t), 1.12)); }
        const z = H.local(B(s * 1.3, -0.2, 1))[2];
        const d = smoothClosed(L(ring));
        back.push({ z, svg: `<path d="${d}" fill="${c}"/>` });
        const op = smooth(-0.22, -0.02, z);
        if (op > 0) front.push({ z, svg: `<path d="${d}" fill="${c}"${fade(op)}/>` });
      }
    }
    if (style.buns) {
      for (const s of [-1, 1]) {
        const ctr = H.local(B(s * 0.75, 1.0, 1.18));
        back.push({ z: ctr[2], svg: `<circle cx="${f1(ctr[0])}" cy="${f1(ctr[1])}" r="${f1(rad * 0.3)}" fill="${dark}"/><circle cx="${f1(ctr[0] - rad * 0.018)}" cy="${f1(ctr[1] - rad * 0.024)}" r="${f1(rad * 0.27)}" fill="${c}"/>` });
      }
    }
    if (style.tail === "high") {
      const root = [0.0, -0.75, -0.75];
      const pts = L([root, [0.35, -0.95, -1.0], [0.75, -0.6, -1.1], [0.95, 0.1, -0.95], [0.85, 0.85, -0.8], [0.62, 1.15, -0.7], [0.55, 0.55, -0.95], [0.4, -0.2, -1.05], [0.05, -0.45, -0.95]]);
      back.push({ z: -7, svg: `<path d="${smoothClosed(pts)}" fill="${c}"/><path d="${smoothOpen(L([[0.5, -0.5, -1.1], [0.72, 0.1, -1.0], [0.68, 0.8, -0.85]]))}" fill="none" stroke="${dark}" stroke-width="${f1(rad * 0.05)}" stroke-linecap="round"/>` });
      const tie = H.local([0.18, -0.78, -0.85]);
      back.push({ z: -6.5, svg: `<circle cx="${f1(tie[0])}" cy="${f1(tie[1])}" r="${f1(rad * 0.09)}" fill="${CLOTH.red}"/>` });
    }
    if (style.tail === "twin") {
      for (const s of [-1, 1]) {
        const pts = L([[s * 0.85, -0.55, -0.35], [s * 1.25, -0.5, -0.4], [s * 1.5, 0.0, -0.4], [s * 1.55, 0.7, -0.35], [s * 1.38, 1.15, -0.3], [s * 1.25, 0.6, -0.3], [s * 1.1, 0.0, -0.3], [s * 0.95, -0.3, -0.3]]);
        const z = H.local([s * 1.2, 0, -0.35])[2];
        back.push({ z: -7 + z, svg: `<path d="${smoothClosed(pts)}" fill="${c}"/><path d="${smoothOpen(L([[s * 1.25, -0.2, -0.4], [s * 1.36, 0.4, -0.36], [s * 1.32, 0.9, -0.32]]))}" fill="none" stroke="${dark}" stroke-width="${f1(rad * 0.04)}" stroke-linecap="round"/>` });
        const tie = H.local([s * 0.98, -0.52, -0.35]);
        back.push({ z: -6, svg: `<circle cx="${f1(tie[0])}" cy="${f1(tie[1])}" r="${f1(rad * 0.08)}" fill="${CLOTH.rose}"/>` });
      }
    }
  }

  function hairCap(style, H, K, c, dark, light, out, uid) {
    const { rad } = H;
    if (style.puffs) {
      const under = capPath(H, (lon) => style.base(lon) - 0.05, K);
      if (under) out.push(`<path d="${under}" fill="${dark}"/>`);
      const puffs = [];
      for (let lat = 0.2; lat < 1.6; lat += 0.27) {
        const n = Math.max(1, Math.round(13 * Math.cos(lat)));
        for (let i = 0; i < n; i++) {
          const lon = -PI + (TAU * (i + (Math.round(lat * 10) % 2) * 0.5)) / n;
          const lt = Math.max(lat, style.base(lon) + 0.08);
          const fz = H.facing(lon, lt);
          if (fz < -0.3) continue;
          const pt = H.at(lon, lt, K + 0.02);
          // fade puffs in/out as they come round the back, instead of popping
          puffs.push({ z: pt[2], pt, lt, op: smooth(-0.3, -0.08, fz) });
        }
      }
      puffs.sort((a, b) => a.z - b.z);
      for (const q of puffs) {
        const r = rad * (0.2 + 0.03 * Math.sin(q.pt[0] * 0.07));
        const op = q.op < 0.999 ? ` opacity="${f3(q.op)}"` : "";
        out.push(`<g${op}><circle cx="${f1(q.pt[0])}" cy="${f1(q.pt[1])}" r="${f1(r)}" fill="${dark}"/><circle cx="${f1(q.pt[0] - r * 0.08)}" cy="${f1(q.pt[1] - r * 0.1)}" r="${f1(r * 0.86)}" fill="${c}"/></g>`);
        if (q.z > 0.55 && q.lt > 0.6) out.push(`<circle cx="${f1(q.pt[0] - r * 0.3)}" cy="${f1(q.pt[1] - r * 0.35)}" r="${f1(r * 0.25)}" fill="${light}"/>`);
      }
      return;
    }
    if (style.buns) {
      for (const s of [-1, 1]) {
        const ctr = H.local(B(s * 0.75, 1.0, 1.18));
        const r = rad * 0.3;
        const op = smooth(-0.2, 0.0, ctr[2]);
        if (op <= 0) continue;
        out.push(`<g${fade(op)}><circle cx="${f1(ctr[0])}" cy="${f1(ctr[1])}" r="${f1(r)}" fill="${dark}"/><circle cx="${f1(ctr[0] - r * 0.06)}" cy="${f1(ctr[1] - r * 0.08)}" r="${f1(r * 0.9)}" fill="${c}"/><path d="M${f1(ctr[0] - r * 0.5)} ${f1(ctr[1] - r * 0.2)}q${f1(r * 0.3)} ${f1(-r * 0.4)} ${f1(r * 0.7)} ${f1(-r * 0.35)}" stroke="${light}" stroke-width="${f1(r * 0.14)}" fill="none" stroke-linecap="round"/></g>`);
      }
    }
    if (style.tufts) {
      for (const [lon, lat, h] of style.tufts) {
        const top = smooth(-0.5, -0.3, H.facing(lon, lat));
        if (top <= 0) continue;
        const wl = 0.3 / Math.max(Math.cos(lat), 0.25);
        const a = H.local(B(lon - wl, lat - 0.18, 0.98)), b = H.local(B(lon + wl, lat - 0.18, 0.98));
        const m = H.local(B(lon - wl * 0.2, lat + 0.02, 1.0 + h * 0.55));
        const tip = H.local(B(lon + wl * 0.9, lat + 0.1, 1.0 + h));
        out.push(`<path d="${smoothClosed([a, [m[0] - (tip[0] - m[0]) * 0.3, m[1]], tip, [(b[0] + tip[0]) / 2, (b[1] + tip[1]) / 2 + 4], b])}" fill="${c}"${fade(top)}/>`);
      }
    }
    const tilt = style.tilt || 0;
    const under = capPath(H, hairline(style.base, style.under, tilt), K - 0.01);
    const main = capPath(H, hairline((l) => style.base(l) + 0.04, style.tips, tilt), K);
    if (under) out.push(`<path d="${under}" fill="${dark}"/>`);
    if (main) {
      out.push(`<path d="${main}" fill="${c}"/>`);
      out.push(`<clipPath id="${uid}h"><path d="${main}"/></clipPath>`);
      let lines = "";
      // dark strand partings: tapered swooshes from the crown down into the fringe
      const parts = style.parts || [[-0.85, -1.0, 0.07], [-0.2, -0.32, 0.06], [0.35, 0.5, 0.07], [0.95, 1.12, 0.06]];
      for (const [l0, l1, w] of parts) {
        const sw = swoosh(H, K, [l0 * 0.55, 1.25], [l1 + tilt * 0.6, style.base(l1) + 0.06], w, 0.05);
        if (sw) lines += `<path d="${sw.d}" fill="${dark}"${fade(sw.op)}/>`;
      }
      // light highlights: one long thin crescent + a short one
      const sh = style.shine || [0.55, 0.8];
      const lt = (sh[0] + sh[1]) / 2;
      for (const [a0, a1, la, w] of [[-1.05, 0.0, lt, 0.045], [0.25, 0.75, lt - 0.06, 0.035]]) {
        const sw = swoosh(H, K, [a0, la - 0.04], [a1, la + 0.06], w, -0.06);
        if (sw) lines += `<path d="${sw.d}" fill="${light}"${fade(sw.op)}/>`;
      }
      out.push(`<g clip-path="url(#${uid}h)">${lines}</g>`);
    }
    if (style.flicks) out.push(flicks(H, K, style.flicks, rad, c));
    if (style.ahoge) out.push(ahoge(H, K, rad, c));
    if (style.wisps) {
      for (const s of [-1, 1]) {
        const lon = s * 0.98;
        const op = smooth(0.05, 0.17, H.facing(lon, 0));
        if (op <= 0) continue;
        const pts = [H.at(lon, 0.42, K), H.at(lon + s * 0.06, 0.05, 1.03), H.at(lon - s * 0.02, -0.32, 1.02)];
        out.push(`<path d="${smoothOpen(pts)}" fill="none" stroke="${c}" stroke-width="${f1(rad * 0.06)}" stroke-linecap="round"${fade(op)}/>`);
      }
    }
  }

  // screen angle of the head's "up" direction
  const upAngle = (H) => {
    const t = H.local([0, -1, 0]);
    return Math.atan2(t[1] - H.cy, t[0] - H.cx);
  };
  // point on the k-outline in screen direction phi
  const rimPoint = (H, k, phi) => H.outline(k).toward(phi);
  // hair ends flicking out past the outline; angles in degrees from head-up
  function flicks(H, k, angles, rad, c) {
    const up = upAngle(H);
    let s = "";
    for (const a of angles) {
      const phi = up + (a * PI) / 180;
      const [px, py] = rimPoint(H, k, phi);
      const ox = Math.cos(phi), oy = Math.sin(phi);
      const side = a > 0 ? 1 : -1;
      const tx = -oy * side, ty = ox * side;
      const L = rad * (0.13 + 0.05 * Math.sin(a));
      const w = rad * 0.09;
      const b1 = [px - ox * w - tx * w, py - oy * w - ty * w];
      const b2 = [px - ox * w + tx * w, py - oy * w + ty * w];
      const tip = [px + ox * L + tx * L * 0.9, py + oy * L + ty * L * 0.9];
      s += `<path d="M${f1(b1[0])} ${f1(b1[1])}Q${f1(px + tx * L * 0.1)} ${f1(py + ty * L * 0.1)} ${f1(tip[0])} ${f1(tip[1])}Q${f1(px + ox * L * 0.3 + tx * L * 0.6)} ${f1(py + oy * L * 0.3 + ty * L * 0.6)} ${f1(b2[0])} ${f1(b2[1])}Z" fill="${c}"/>`;
    }
    return s;
  }
  function ahoge(H, k, rad, c) {
    const up = upAngle(H);
    const [px, py] = rimPoint(H, k, up + 0.25);
    const deg = (up * 180) / PI + 90;
    const sc = rad / 100;
    return `<path transform="translate(${f1(px)} ${f1(py)}) rotate(${f1(deg)}) scale(${f3(sc)})" d="M-7 6C-8 -14 4 -30 22 -34C34 -36 40 -28 34 -20C38 -30 28 -32 20 -28C8 -22 4 -8 7 6Z" fill="${c}"/>`;
  }
  function baseballCap(H, c, rad) {
    const k = 1.16;
    const crown = capPath(H, (lon) => 0.4 + 0.08 * Math.cos(lon), k);
    const dark = shade(c, 0.18);
    let s = crown ? `<path d="${crown}" fill="${c}"/>` : "";
    const seam = swoosh(H, k, [0, 1.45], [0.02, 0.52], 0.018);
    if (seam) s += `<path d="${seam.d}" fill="${dark}"${fade(seam.op)}/>`;
    // brim: front edge of the crown pushed forward and down
    const inner = [], outer = [];
    for (let i = 0; i <= 16; i++) {
      const lon = -1.15 + (2.3 * i) / 16;
      const lat = 0.4 + 0.08 * Math.cos(lon);
      const u = sph(lon, lat).map((v) => v * k);
      const f = Math.pow(Math.cos(lon * 0.95), 1.4);
      inner.push(H.local(u));
      outer.push(H.local([u[0] * (1 + 0.08 * f), u[1] + 0.06 * f, u[2] + 0.5 * f]));
    }
    s += `<path d="${smoothClosed([...inner, ...outer.reverse()])}" fill="${dark}"/>`;
    const btn = H.local([0, -k * 1.0, 0]);
    s += `<circle cx="${f1(btn[0])}" cy="${f1(btn[1])}" r="${f1(rad * 0.05)}" fill="${dark}"/>`;
    return s;
  }
  function crown(H, k, rad, kind) {
    const up = upAngle(H);
    const [px, py] = rimPoint(H, k, up + 0.15);
    const deg = (up * 180) / PI + 90;
    const sc = rad / 100;
    const gold = kind === "tiara" ? "#e9eef3" : "#f4c430", deep = kind === "tiara" ? "#aab3bd" : "#d79a18";
    const gem = kind === "tiara" ? "#8fd3f4" : "#e5484d";
    const body = kind === "tiara"
      ? `<path d="M-34 8Q0 -2 34 8L30 -6L18 2L10 -16L0 -2L-10 -16L-18 2L-30 -6Z" fill="${gold}" stroke="${deep}" stroke-width="2" stroke-linejoin="round"/><circle cy="-6" r="4" fill="${gem}"/>`
      : `<path d="M-44 10L-50 -26L-26 -6L0 -36L26 -6L50 -26L44 10Q0 2 -44 10Z" fill="${gold}" stroke="${deep}" stroke-width="2.5" stroke-linejoin="round"/><circle cx="-50" cy="-28" r="5" fill="${gold}"/><circle cy="-38" r="5" fill="${gold}"/><circle cx="50" cy="-28" r="5" fill="${gold}"/><path d="M-6 0L0 -9L6 0L0 7Z" fill="${gem}"/><circle cx="-26" cy="2" r="3.5" fill="${gem}"/><circle cx="26" cy="2" r="3.5" fill="${gem}"/>`;
    return `<g transform="translate(${f1(px)} ${f1(py)}) rotate(${f1(deg - 8)}) scale(${f3(sc)}) translate(0 ${kind === "tiara" ? 4 : 10})">${body}</g>`;
  }
  function eye(kind, s, open, ink) {
    const w = 19, h = 48;
    const stroke = (d, sw = 5.5) => `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
    const pill = (oh) => {
      const hh = Math.max(h * oh, 1.6);
      if (hh <= 3) return stroke("M-10 0L10 0", 7);
      if (hh >= w) return `<rect x="${-w / 2}" y="${f1(-hh / 2)}" width="${w}" height="${f1(hh)}" rx="${w / 2}" fill="${ink}"/>`;
      return `<ellipse rx="${w / 2}" ry="${f1(hh / 2)}" fill="${ink}"/>`;
    };
    const big = (inner) => `<g transform="scale(1.95)">${inner}</g>`;
    switch (kind) {
      case "happy": return big(stroke("M-9 5Q0 -11 9 5"));
      case "closed": return big(stroke("M-9 -2Q0 8 9 -2"));
      case "wink": return s > 0 ? big(stroke("M-9 5Q0 -11 9 5")) : pill(open);
      case "wide": return `<circle r="${f1(14 * Math.max(open, 0.12))}" fill="${ink}"/><circle cx="-4" cy="-5" r="4.2" fill="#fff"/>`;
      case "sparkle": return pill(open) + (open > 0.5 ? `<circle cx="-2" cy="-9" r="4.2" fill="#fff"/><circle cx="2.5" cy="5" r="2.2" fill="#fff"/>` : "");
      case "excited": return big(stroke(s < 0 ? "M-7 -8L6 0L-7 8" : "M7 -8L-6 0L7 8"));
      case "sleepy": return big(`<path d="M-6 0A6 ${f1(6 * Math.max(open, 0.2))} 0 0 0 6 0Z" fill="${ink}"/>` + stroke("M-8 0L8 0", 3.5));
      case "sad": return `<g transform="rotate(${s * -18})">${pill(open * 0.75)}</g>` + big(stroke(`M${s * -10} -17L${s * 6} -12`, 3.5));
      // thinking: no brows (bangs hide them and a slanted one reads as a
      // frown); one eye a touch narrower, like squinting at an idea
      case "ponder": return pill(open * (s > 0 ? 0.8 : 1));
      // no brow: a slanted one over a narrowed eye reads as a frown
      case "focus": return pill(open * 0.7);
      default: return pill(open);
    }
  }

  function mouthSvg(kind, ink) {
    const st = (d, sw = 3.6) => `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
    switch (kind) {
      case "smile": return st("M-7 -2Q0 6 7 -2");
      case "cat": return st("M-9 -2Q-4.5 5 0 -1Q4.5 5 9 -2");
      case "o": return `<ellipse rx="5" ry="6.5" fill="${ink}"/>`;
      case "flat": return st("M-6 0L6 0");
      case "hmm": return st("M-3 1Q2 -3 7 -1");
      case "grin": return `<path d="M-10 -4Q0 -2 10 -4Q8 9 0 9Q-8 9 -10 -4Z" fill="${ink}"/><path d="M-5 5Q0 2 5 5Q3 8 0 8Q-3 8 -5 5Z" fill="#ef7b86"/>`;
      default: return "";
    }
  }

  // one half of the mustache (the viewer's left), inner end at x = 0
  const MUSTACHE_HALF = "M0 -6C-6 -14 -18 -14 -26 -6C-32 0 -38 4 -44 0C-46 -3 -44 -8 -40 -9C-46 -10 -50 -4 -48 2C-44 12 -30 14 -18 8C-10 4 -4 2 0 2Z";
  const MUSTACHE_UNDER = "M0 2C-4 2 -10 4 -18 8C-30 14 -44 12 -48 2C-46 10 -36 18 -22 15C-12 13 -5 8 0 6Z";
  const mustacheHalf = (c, side) => {
    const flip = side > 0 ? ` transform="scale(-1 1)"` : "";
    return `<g${flip}><path d="${MUSTACHE_HALF}" fill="${c}"/><path d="${MUSTACHE_UNDER}" fill="${shade(c, 0.22)}"/></g>`;
  };
  const flower = () => {
    let s = "";
    for (let i = 0; i < 5; i++) {
      const a = (TAU * i) / 5;
      s += `<circle cx="${f1(8 * Math.cos(a))}" cy="${f1(8 * Math.sin(a))}" r="7" fill="#fff6f2" stroke="#f2b6c0" stroke-width="1.5"/>`;
    }
    return s + `<circle r="5" fill="#f6c84c"/>`;
  };
  const bow = () => {
    const c = "#f0656f", d = "#c94551", l = "#f79aa1";
    const loop = (k) => `<path d="M0 0C${k * 10} -16 ${k * 28} -22 ${k * 33} -12C${k * 37} -2 ${k * 32} 12 ${k * 24} 15C${k * 14} 18 ${k * 6} 8 0 0Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/><path d="M${k * 7} -3C${k * 13} -10 ${k * 22} -13 ${k * 26} -8" fill="none" stroke="${l}" stroke-width="3" stroke-linecap="round"/>`;
    const tail = (k) => `<path d="M${k * 2} 4L${k * 12} 26L${k * 17} 20L${k * 21} 27L${k * 9} 2Z" fill="${d}"/>`;
    return tail(-1) + tail(1) + loop(-1) + loop(1) + `<rect x="-7" y="-7" width="14" height="14" rx="5" fill="${c}" stroke="${d}" stroke-width="2"/>`;
  };
  // the app's mark: white Q on a black rounded square
  const qclip = () => `<rect x="-17" y="-17" width="34" height="34" rx="10" fill="#1d1d1f" stroke="#fff" stroke-width="2"/><circle r="8.5" fill="none" stroke="#fff" stroke-width="4"/><path d="M3.5 4L10 10.5" stroke="#fff" stroke-width="4" stroke-linecap="round"/>`;
  const star = () => `<path d="M0 -13L3.8 -4.2L13 -4L5.8 1.8L8.2 11L0 5.6L-8.2 11L-5.8 1.8L-13 -4L-3.8 -4.2Z" fill="#f6c84c" stroke="#e1a62d" stroke-width="1.5" stroke-linejoin="round"/>`;

  // lenses sit on the eyes: mirror first, then add the face offset
  function glasses(H, lon, lat, dLon = 0, dLat = 0) {
    let s = "";
    const pts = [];
    const la = lat + dLat;
    let bridgeOp = 1;
    for (const k of [-1, 1]) {
      const lo = k * lon + dLon;
      const op = smooth(0.05, 0.17, H.facing(lo, la));
      bridgeOp = Math.min(bridgeOp, op);
      if (op <= 0) continue;
      s += `<g transform="${H.sticker(lo, la, 1.02)}"${fade(op)}><circle r="27" fill="none" stroke="#c99a3e" stroke-width="3.2"/></g>`;
      pts.push(H.at(lo - k * 0.26, la + 0.02, 1.03));
    }
    if (pts.length === 2 && bridgeOp > 0) s += `<path${fade(bridgeOp)} d="M${f1(pts[0][0])} ${f1(pts[0][1])}Q${f1((pts[0][0] + pts[1][0]) / 2)} ${f1((pts[0][1] + pts[1][1]) / 2 - 6)} ${f1(pts[1][0])} ${f1(pts[1][1])}" stroke="#c99a3e" stroke-width="${f1(H.rad * 0.016)}" fill="none"/>`;
    return s;
  }

  function goggles(H, rad, k = 1.08) {
    const lat = 0.4;
    let s = `<path d="${loopStroke(H, () => lat, k + 0.01)}" fill="none" stroke="#3a3739" stroke-width="${f1(rad * 0.1)}" stroke-linecap="round"/>`;
    for (const side of [-1, 1]) {
      const lon = side * 0.4;
      const op = smooth(0.05, 0.17, H.facing(lon, lat));
      if (op <= 0) continue;
      s += `<g transform="${H.sticker(lon, lat, k + 0.03)}"${fade(op)}><path d="M-17 -17L17 -17L27 -7L27 7L17 17L-17 17L-27 7L-27 -7Z" fill="#a9a6a3" stroke="#3a3739" stroke-width="3.5" stroke-linejoin="round"/><path d="M-13 -12L13 -12L20 -5L20 5L13 12L-13 12L-20 5L-20 -5Z" fill="#3a3739"/><path d="M-10 8L6 -9" stroke="#cfcac4" stroke-width="6" stroke-linecap="round"/></g>`;
    }
    return s;
  }

  function catEars(H, c, skin) {
    let s = "";
    for (const k of [-1, 1]) {
      const a = H.local(B(k * 0.25, 0.85, 1.0)), b = H.local(B(k * 1.25, 0.62, 1.0)), t = H.local(B(k * 0.85, 1.0, 1.62));
      const ia = H.local(B(k * 0.45, 0.88, 1.06)), ib = H.local(B(k * 1.05, 0.72, 1.06)), it = H.local(B(k * 0.83, 0.98, 1.45));
      s += `<path d="${smoothClosed([a, [(a[0] + t[0]) / 2, (a[1] + t[1]) / 2], t, [(b[0] + t[0]) / 2, (b[1] + t[1]) / 2], b])}" fill="${c}"/>`;
      s += `<path d="M${f1(ia[0])} ${f1(ia[1])}L${f1(it[0])} ${f1(it[1])}L${f1(ib[0])} ${f1(ib[1])}Z" fill="#f5b7bf" stroke="#f5b7bf" stroke-width="6" stroke-linejoin="round"/>`;
    }
    return s;
  }

  // Headphones in 3D. Cups are short cylinders on the ears (same place as
  // the drawn ears); each is drawn behind the head, plus a front copy that
  // fades in as it comes round, so nothing pops between layers. The band is
  // split exactly where it passes behind the head.
  const CUP_LON = 1.75, CUP_LAT = -0.1;
  function hull(P) {
    const p = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (const q of p.reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  function headphones(H, rad, back, top) {
    const ink = "#3b3f4a", accent = "#f08a72";
    for (const k of [-1, 1]) {
      const lon = k * CUP_LON;
      const f = H.facing(lon, CUP_LAT);
      // a cylinder seen from anywhere = convex hull of its two end discs
      const rim = [];
      for (const r of [1.1, 1.245]) for (let i = 0; i < 32; i++) {
        const a = (TAU * i) / 32;
        rim.push(H.stickerPoint(lon, CUP_LAT, r, 19 * Math.cos(a), 27 * Math.sin(a)));
      }
      const tube = `<path d="${poly(hull(rim))}" fill="${ink}"/>`;
      const face = `<g transform="${H.sticker(lon, CUP_LAT, 1.245)}"><ellipse rx="19" ry="27" fill="${ink}"/><ellipse rx="11" ry="18" fill="${accent}"/></g>`;
      const z = H.at(lon, CUP_LAT, 1.17)[2];
      back.push({ z, svg: tube });
      const op = smooth(-0.1, 0.1, f);
      if (op > 0) top.push({ z, svg: `<g${fade(op)}>${tube}${f > 0 ? face : ""}</g>` });
    }
    // band: a hoop over the top whose ends land on the outer cup tops
    const Rb = 1.2, zb = Math.cos(CUP_LON) * Rb, t0 = PI / 2 + 0.1;
    const pts = [];
    for (let i = 0; i <= 40; i++) {
      const t = -t0 + (2 * t0 * i) / 40;
      pts.push(H.local([Math.sin(t) * Rb, -Math.cos(t) * Rb, zb]));
    }
    // split into runs in front of / behind the head, cutting at depth 0
    const runs = [];
    let cur = null;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], inFront = p[2] >= 0;
      if (!cur || cur.front !== inFront) {
        const seam = cur ? (() => { const q = pts[i - 1]; const t = q[2] / (q[2] - p[2]); return [lerp(q[0], p[0], t), lerp(q[1], p[1], t)]; })() : null;
        if (cur && seam) cur.pts.push(seam);
        cur = { front: inFront, pts: seam ? [seam] : [] };
        runs.push(cur);
      }
      cur.pts.push(p);
    }
    for (const r of runs) {
      if (r.pts.length < 2) continue;
      const svg = `<path d="${smoothOpen(r.pts)}" fill="none" stroke="${ink}" stroke-width="${f1(rad * 0.085)}" stroke-linecap="round"/>`;
      (r.front ? top : back).push({ z: r.front ? 1 : -1, svg });
    }
  }


  function beanie(H, c, rad) {
    const cuff = capPath(H, () => 0.38, 1.12);
    const main = capPath(H, () => 0.6, 1.13);
    const pom = H.local([0, -1.3, 0]);
    let s = "";
    if (cuff) s += `<path d="${cuff}" fill="${shade(c, 0.14)}"/>`;
    if (main) s += `<path d="${main}" fill="${c}"/>`;
    const rib = loopStroke(H, () => 0.5, 1.125);
    s += `<path d="${rib}" fill="none" stroke="${tint(c, 0.2)}" stroke-width="2" stroke-dasharray="2 9" />`;
    s += `<circle cx="${f1(pom[0])}" cy="${f1(pom[1])}" r="${f1(rad * 0.14)}" fill="${tint(c, 0.35)}"/>`;
    return s;
  }

  // ── animation (springs + state tables) ────────────────────────────────
  // Damped spring stepped at a fixed 120 Hz so it behaves the same at any fps.
  const STEP = 1 / 120;
  const spring = (x, freq, damp) => ({ x, v: 0, t: x, freq, damp });
  function stepSpring(s, dt) {
    s.v += (-2 * s.damp * s.freq * s.v - s.freq * s.freq * (s.x - s.t)) * dt;
    s.x += s.v * dt;
  }
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const sgn = () => (Math.random() < 0.5 ? -1 : 1);

  // Our own state table. eyes: playlist; hold: ms per playlist entry;
  // blink: ms between blinks (null = none); gaze: picker; pose + motion.
  const STATES = {
    idle: { label: "待命", face: [1800, 4000, 3500, 8000], eyes: ["open", "open", "sparkle"], hold: [5000, 9000], blink: [3500, 8000], gaze: () => [rand(-0.4, 0.4), rand(-0.3, 0.2), rand(2500, 5000)], bob: 0.012 },
    listening: { label: "在听", face: [4000, 9000, 1200, 2500], eyes: ["open", "wide"], hold: [3000, 5000], blink: [2500, 5500], pose: { roll: 0.12, pitch: 0.06 }, gaze: () => [rand(-0.2, 0.2), rand(-0.1, 0.1), rand(2000, 3500)], nod: true },
    thinking: { label: "思考中", eyes: ["ponder", "open", "ponder"], hold: [1800, 3200], blink: [3000, 6000], pose: { pitch: 0.16, yaw: 0.1 }, gaze: () => [-rand(0.4, 1), -rand(0.5, 1), rand(1300, 2500)], sway: 0.05, mouth: "hmm" },
    working: { label: "工作中", eyes: ["focus", "open"], hold: [1600, 3000], blink: [2200, 4500], pose: { pitch: -0.12 }, gaze: () => [rand(-0.5, 0.5), rand(0.5, 1), rand(900, 1800)], bob: 0.03, bobSpeed: 2.6 },
    happy: { label: "开心", face: [2000, 4000, 1500, 3000], eyes: ["happy", "happy", "sparkle"], hold: [1500, 2800], blink: [2500, 5000], mouth: "cat", gaze: () => [rand(-0.5, 0.5), -rand(0, 0.5), rand(1500, 3000)], hop: true },
    surprised: { label: "惊讶", face: [3000, 5000, 1000, 2000], eyes: ["wide"], hold: [2000, 3000], blink: [1800, 3500], mouth: "o", pose: { pitch: 0.12 }, gaze: () => [0, -0.1, 2500], pop: true },
    done: { label: "完成啦", face: [2000, 4000, 1500, 3000], eyes: ["happy", "wink"], hold: [1200, 2200], blink: null, mouth: "grin", gaze: () => [rand(-0.3, 0.3), -0.3, 1500], hop: true, confetti: true },
    sad: { label: "出错了", eyes: ["sad"], hold: [4000, 7000], blink: [4000, 8000], mouth: "flat", pose: { pitch: -0.18, roll: -0.08 }, gaze: () => [rand(-0.3, 0.3), rand(0.6, 1), rand(2800, 5000)] },
    sleeping: { label: "睡觉", eyes: ["closed"], hold: [8000, 8000], blink: null, pose: { pitch: -0.14, roll: 0.14 }, gaze: () => [0, 0.4, 8000], breathe: true, zzz: true, noFollow: true },
  };

  class Live {
    constructor(el, params, opts = {}) {
      this.el = el;
      this.params = normalize(params);
      this.opts = opts;
      this.state = "idle";
      this.sp = {
        yaw: spring(0, 4, 0.9), pitch: spring(0, 4, 0.9), roll: spring(0, 3.5, 0.8),
        gx: spring(0, 12, 1), gy: spring(0, 12, 1), lid: spring(1, 28, 1),
        squash: spring(1, 11, 0.45), lift: spring(0, 9, 0.5),
      };
      this.blinkQ = [];
      this.pointer = null;
      const now = performance.now();
      // desync: each avatar starts somewhere else in its wobble and blink cycle
      this.t0 = now - rand(0, 20000);
      this.last = now;
      this.lastDraw = 0;
      this.visible = true;
      this.setState(opts.state || "idle");
      if (this.st.blink) this.nextBlinkAt = now + rand(300, 6000);
      this.frame = this.frame.bind(this);
      Clock.add(this);
    }
    destroy() {
      Clock.remove(this);
    }
    release() {
      if (!this.pointerHeld) return;
      this.pointerHeld = false;
      this.pointer = null;
      this.nextGazeAt = 0;
      // a lazy one may have settled while it watched the pointer: wake it so
      // it turns back before settling again, instead of staring at where the
      // pointer was
      // It may also be let go while the loop is stopped (the window blurred
      // or hidden): nearAt would have run out by the time it is back, so
      // turnBack wakes it on the first tick it is drawn again (Clock.tick).
      if (this.opts.lazy) { this.nearAt = performance.now(); this.turnBack = true; }
    }
    setState(name) {
      const st = STATES[name] || STATES.idle;
      this.state = name;
      this.st = st;
      this.enteredAt = performance.now();
      this.eyeIdx = 0;
      this.eyes = st.eyes[0];
      this.nextEyeAt = this.enteredAt + rand(...st.hold);
      this.nextBlinkAt = st.blink ? this.enteredAt + rand(...st.blink) * 0.5 : Infinity;
      this.nextGazeAt = 0;
      // turning round: states with `face` wander between the pose, looking
      // straight out and looking the other way; the others go back to the pose
      if (!st.face) this.side = 1;
      // first time: spread out, so a page of avatars does not turn all at once
      else if (this.nextFaceAt === undefined) this.nextFaceAt = this.enteredAt + rand(500, 9000);
      else if (this.nextFaceAt > this.enteredAt + 1500) this.nextFaceAt = this.enteredAt + rand(300, 1500);
      if (st.pop) { this.sp.squash.v = -4; this.sp.lift.v = 220; }
      if (st.hop) this.hopAt = this.enteredAt;
      // a new state shows for a while even with nobody at the pointer (see Clock.rest)
      this.activeAt = this.enteredAt;
      Clock.wakeIdle();
    }
    // Not drawn for a while (paused, scrolled away, tab hidden): its own time
    // stands still too. On waking every clock it keeps moves on by the gap,
    // so it carries on from where it stopped instead of catching up in one
    // jump (wobble phase, the blinks and glances that fell due meanwhile,
    // springs stepping over the whole gap).
    sleep(now) {
      if (this.sleptAt === undefined) this.sleptAt = now;
    }
    wake(now) {
      if (this.sleptAt === undefined) return;
      const slept = this.sleptAt, gap = now - slept;
      this.sleptAt = undefined;
      for (const key of ["t0", "last", "lastDraw", "enteredAt", "nextEyeAt", "nextBlinkAt", "nextGazeAt", "nextFaceAt", "noticeAt", "pointerAt"]) {
        // the pointer arriving while it slept (what woke it) is already on
        // the wall clock: moving it on would make it ignore the pointer for
        // as long as it slept
        if ((key === "noticeAt" || key === "pointerAt") && this[key] >= slept) continue;
        if (Number.isFinite(this[key])) this[key] += gap;
      }
      for (const b of this.blinkQ) b.at += gap;
    }
    blink(now) {
      // close, hold, overshoot open; sometimes a quick second blink
      this.blinkQ.push({ at: now, v: 0 }, { at: now + 80, v: 0 }, { at: now + 160, v: 1.1 }, { at: now + 290, v: 1 });
      if (Math.random() < 0.15) this.blinkQ.push({ at: now + 360, v: 0 }, { at: now + 470, v: 1 });
    }
    frame(now) {
      if (this.opts.fps && now - this.lastDraw < 1000 / this.opts.fps - 2) return;
      this.lastDraw = now;
      const elapsed = Math.min((now - this.last) / 1000, 1);
      // springs catch up on real elapsed time (late frames land in the right
      // state); one-shot kicks below still use a short frame step
      const dt = Math.min(elapsed, 0.1);
      this.last = now;
      const st = this.st, sp = this.sp;
      const t = (now - this.t0) / 1000;
      const since = (now - this.enteredAt) / 1000;

      // eye playlist
      if (now >= this.nextEyeAt) {
        this.eyeIdx = (this.eyeIdx + 1) % st.eyes.length;
        this.eyes = st.eyes[this.eyeIdx];
        this.nextEyeAt = now + rand(...st.hold);
        if (this.eyes === "wink") this.nextEyeAt = now + 650;
      }
      // blinks
      if (now >= this.nextBlinkAt) {
        this.blink(now);
        this.nextBlinkAt = st.blink ? now + rand(...st.blink) : Infinity;
      }
      while (this.blinkQ.length && now >= this.blinkQ[0].at) sp.lid.t = this.blinkQ.shift().v;
      // gaze
      // a `followWithin` avatar keeps watching while the pointer stays in its
      // area, after a short reaction of its own; a sleeping one does not wake
      const following = this.pointer && !st.noFollow && now >= (this.noticeAt || 0) &&
        (this.pointerHeld || now - this.pointerAt < 2500);
      // which way the head points, as a multiple of the pose's own turn:
      // 1 = the pose, 0 = straight out, -1 = the mirror image of the pose
      const baseYaw = this.params.yaw ?? DEFAULTS.yaw;
      const baseRoll = this.params.roll ?? DEFAULTS.roll;
      // near-frontal poses still get a real turn to either side
      const B = (baseYaw < 0 ? -1 : 1) * Math.max(Math.abs(baseYaw), 0.3);
      if (st.face === "always") this.side = 0;
      else if (st.face && now >= this.nextFaceAt) {
        const [f0, f1, a0, a1] = st.face;
        // never the same spot twice in a row; the far side turns a bit less
        const at = this.side ?? 1;
        const opts = [1, 0, -1].filter((v) => Math.abs(v - at) > 0.4);
        const pick = opts[Math.floor(Math.random() * opts.length)];
        this.side = pick === 1 ? 1 : pick === 0 ? rand(-0.08, 0.2) : -rand(0.7, 1);
        this.nextFaceAt = now + (this.side === 1 ? rand(a0, a1) : rand(f0, f1));
      }
      let side = this.side ?? 1;
      if (following) {
        // the whole head turns towards the pointer, across the middle if need
        // be, whatever the state's own turning
        side = clamp((this.pointer[0] * 0.45) / B, -1, 1);
        sp.gx.t = this.pointer[0] * 1.1;
        sp.gy.t = this.pointer[1] * 1.0;
      } else if (now >= this.nextGazeAt) {
        const [gx, gy, hold] = st.gaze();
        // eyes lean the way the head points
        sp.gx.t = gx + Math.sign(B) * side * 0.25; sp.gy.t = gy;
        this.nextGazeAt = now + hold;
      }
      // pose: base offsets + head follows gaze a little + motion layers
      const P = st.pose || {};
      // tilt goes with the turn: 40% left when facing out, mirrored on the far side
      const rollK = side >= 0 ? 0.4 + 0.6 * side : 0.4 + side;
      const faceYaw = B * side - baseYaw;
      const faceRoll = baseRoll * (rollK - 1);
      sp.yaw.t = faceYaw + (P.yaw || 0) + sp.gx.t * 0.22 + (st.sway ? Math.sin(t * 0.9) * st.sway : 0);
      sp.pitch.t = (P.pitch || 0) - sp.gy.t * 0.1 + (st.nod ? Math.max(0, Math.sin(t * 2.2)) ** 6 * -0.12 : 0);
      sp.roll.t = faceRoll + (P.roll || 0) + Math.sin(t * 0.7) * 0.03;
      sp.lift.t = st.bob ? Math.abs(Math.sin(t * (st.bobSpeed || 1.2))) * st.bob * 120 : 0;
      sp.squash.t = st.breathe ? 1 + Math.sin(t * 1.4) * 0.025 : 1;
      if (st.hop && since % 1.6 < dt + 0.0001) { sp.lift.v += 260; sp.squash.v -= 3; }

      {
        // first frame: start already in the pose (no turning in when it appears)
        if (!this.started) {
          this.started = true;
          for (const k of ["yaw", "pitch", "roll"]) sp[k].x = sp[k].t;
        }
        const n = Math.max(1, Math.ceil(elapsed / STEP)), h = elapsed / n;
        for (let i = 0; i < n; i++) for (const k in sp) stepSpring(sp[k], h);
      }

      // tiny idle wobble on the eyes, like breathing
      const wob = Math.sin(t * 0.42) * 0.05 + Math.sin(t * 1.0 + 1) * 0.03;
      const lid = clamp(sp.lid.x, 0, 1.15);
      const extra = [];
      // the z's drift on 20 steps per round (about 7 a second) instead of
      // every frame, so a sleeping avatar's frames can be skipped like the
      // others' (an offline Bot redrew at the full rate for as long as it
      // was on screen); the confetti only lasts 2.4 s and keeps every frame
      const zStep = st.zzz ? Math.floor(t * 0.35 * ZZZ_STEPS) : null;
      if (st.zzz) extra.push(zzz(zStep / (0.35 * ZZZ_STEPS), this.params));
      const party = st.confetti && since < 2.4;
      if (party) extra.push(confetti(since, this.params));
      const live = {
        yaw: sp.yaw.x, pitch: sp.pitch.x, roll: sp.roll.x,
        gazeX: sp.gx.x + wob, gazeY: sp.gy.x,
        openL: lid, openR: lid,
        eyes: this.eyes, mouth: st.mouth,
        squash: sp.squash.x, lift: sp.lift.x,
        extra,
      };
      // Skip the redraw when nothing moved enough to show: most of the time
      // an avatar only breathes, and rebuilding its SVG every frame is what
      // costs (a list of them, or glass blurring what is behind them). The
      // steps grow for small avatars, where a tiny turn is under a pixel.
      if (!this.px) this.px = this.el.clientWidth || 48;
      const k = Math.min(3, Math.max(1, 56 / this.px));
      const q = (v, step) => Math.round(v / (step * k));
      const key = party ? null : [
        // about half a pixel at 56px: smaller changes do not show
        q(live.yaw, 0.012), q(live.pitch, 0.012), q(live.roll, 0.012),
        q(live.gazeX, 0.05), q(live.gazeY, 0.05), q(lid, 0.06),
        q(live.squash, 0.006), q(live.lift, 0.8), live.eyes, live.mouth, zStep,
      ].join(",");
      if (key !== null && key === this.drawn) return;
      this.drawn = key;
      this.el.innerHTML = render(this.params, live, { size: this.opts.size || "100%" });
    }
  }

  // One shared loop for every live avatar: pauses ones scrolled out of view
  // and everything while the tab is hidden; one pointer listener feeds the
  // avatars that follow the cursor.
  // While every avatar is asleep the loop stops asking for frames (a phone
  // on a page with none in view, or with its tab pages held, was still
  // ticking 60 times a second). Whatever can wake one starts it again:
  // an avatar added, holdWithin, one scrolling into view, the page shown
  // again, and a timer for the earliest pause / hold that runs out.
  // The loop also stops while the window is in the background (blurred, even
  // when still on screen), and frames are asked for when the next avatar is
  // due at its fps, not 60 times a second. After REST_MS with nobody moving
  // the pointer, typing or scrolling (and no new state on that avatar) the
  // avatars settle for SETTLE_MS (eyes open, no new blink) and then stand
  // still until something happens: a window left open on the Bot page kept
  // a laptop's fans going (2026-12).
  // opts.lazy (a list of small avatars, a grid of looks to pick from): while
  // it is in the plain idle state it does not move along with the user's
  // activity elsewhere, only for LAZY_REST_MS after it appears, gets a new
  // state, or the pointer is over it / near it in its followWithin area; then
  // it settles like the others. A page of them cost a redraw each per frame
  // whenever the mouse moved anywhere (2026-12).
  const REST_MS = 10000, SETTLE_MS = 1200, LAZY_REST_MS = 4000;
  const Clock = {
    items: new Set(),
    raf: 0,
    timer: 0,
    activeAt: typeof performance !== "undefined" ? performance.now() : 0,
    resting: false,
    blurred: false,
    // a blur that only moved the focus into a frame of this page does not count
    away() {
      return this.blurred && !(typeof document.hasFocus === "function" && document.hasFocus());
    },
    // the user did something: wake the avatars that settled, and a loop
    // that stopped while the window was in the background: focus can come
    // back straight into a frame of the page (a preview), and then the
    // window gets no focus event
    active() {
      this.activeAt = performance.now();
      this.wakeIdle();
    },
    wakeIdle() {
      if (this.blurred && typeof document !== "undefined" && typeof document.hasFocus === "function" && document.hasFocus()) this.blurred = false;
      if (this.resting || (!this.raf && !this.timer)) this.kick();
    },
    // pause(ms): hold every avatar still for a while (a page scrolling, a
    // transition; not the opts.steady ones), so the frame goes to that; they pick up where they would
    // have been once it ends (springs catch up on the elapsed time).
    holdUntil: 0,
    pause(ms) {
      this.holdUntil = Math.max(this.holdUntil, performance.now() + ms);
    },
    // holdWithin(el, ms): hold the avatars inside el for ms (Infinity: until
    // asked again; 0: let go), the steady ones too, and ones that appear in
    // it meanwhile: a tab page that is switched away (nothing of it shows, so
    // nothing of it should cost) and, once back, a moment before they move
    // (the switch gets the frames).
    zones: new Map(),
    holdWithin(el, ms) {
      if (!el) return;
      const until = ms > 0 ? performance.now() + ms : 0;
      if (until) this.zones.set(el, until);
      else this.zones.delete(el);
      for (const l of this.items) if (el.contains(l.el)) l.zoneUntil = until;
      this.kick();
    },
    io: null,
    listening: false,
    add(l) {
      this.items.add(l);
      const now = performance.now();
      for (const [el, until] of this.zones) {
        if (until <= now) this.zones.delete(el);
        else if (el.contains(l.el)) l.zoneUntil = Math.max(l.zoneUntil || 0, until);
      }
      if (!this.io && typeof IntersectionObserver !== "undefined") {
        this.io = new IntersectionObserver((entries) => {
          for (const e of entries) if (e.target.__qpfp) e.target.__qpfp.visible = e.isIntersecting;
          this.kick();
        }, { rootMargin: "120px" });
      }
      if (this.io) { l.el.__qpfp = l; this.io.observe(l.el); }
      if (!this.listening && typeof window !== "undefined") {
        this.listening = true;
        window.addEventListener("pointermove", (e) => { this.active(); this.pointer(e); }, { passive: true });
        const active = () => this.active();
        for (const type of ["pointerdown", "keydown", "wheel"]) window.addEventListener(type, active, { passive: true, capture: true });
        // the pointer leaving the window lets go of every area's avatars
        const away = () => { for (const l of this.items) l.release(); };
        document.addEventListener("pointerleave", away, { passive: true });
        window.addEventListener("blur", () => { this.blurred = true; away(); });
        // shown again (tab, app back in front): the loop stopped while hidden
        const shown = () => { if (!document.hidden) { this.activeAt = performance.now(); this.kick(); } };
        document.addEventListener("visibilitychange", shown);
        window.addEventListener("pageshow", shown);
        window.addEventListener("focus", () => { this.blurred = false; shown(); });
      }
      this.kick();
    },
    remove(l) {
      this.items.delete(l);
      if (this.io) this.io.unobserve(l.el);
    },
    kick() {
      if (this.timer) { clearTimeout(this.timer); this.timer = 0; }
      if (!this.raf) this.raf = requestAnimationFrame((now) => this.tick(now));
    },
    tick(now) {
      this.raf = 0;
      const held = now < this.holdUntil;
      const gone = document.hidden || this.away();
      let awake = 0;
      // the earliest moment a sleeping one wakes by time alone (its pause or
      // hold running out); hidden and out-of-view ones wake by an event
      let wakeAt = Infinity;
      // when the next awake one is due for a frame at its fps
      let dueAt = Infinity;
      this.resting = false;
      for (const l of this.items) {
        // opts.steady: keeps moving through a pause (the one big avatar a
        // page is about; cheap on its own)
        const paused = held && !l.opts.steady, zoned = now < (l.zoneUntil || 0);
        if (gone || !l.visible || paused || zoned) {
          l.sleep(now);
          if (!gone && l.visible) wakeAt = Math.min(wakeAt, Math.max(paused ? this.holdUntil : 0, zoned ? l.zoneUntil : 0));
          continue;
        }
        // nobody about: settle (eyes open, no new blink or wink), then stand
        // still until active() or a new state
        // let go of while the loop stood still (window blurred): turn back now that it is drawn again
        if (l.turnBack) { l.turnBack = false; l.nearAt = now; }
        const lazy = l.opts.lazy && l.state === "idle";
        const since = lazy ? Math.max(l.activeAt || 0, l.nearAt || 0) : Math.max(this.activeAt, l.activeAt || 0);
        if (now - since > (lazy ? LAZY_REST_MS : REST_MS)) {
          if (l.restAt === undefined) l.restAt = now;
          // resting = a pointer move or key anywhere should wake something; a lazy
          // idle one does not wake that way (pointer() wakes it by nearAt, and
          // kicks the loop through wakeIdle when nothing else is running), so it
          // does not count: otherwise every event re-asked for a frame while a
          // big avatar kept the loop busy anyway
          if (now - l.restAt > SETTLE_MS) { l.sleep(now); if (!lazy) this.resting = true; continue; }
          l.blinkQ.length = 0;
          l.sp.lid.t = 1;
          if (l.nextBlinkAt < l.restAt + SETTLE_MS + 500) l.nextBlinkAt = l.restAt + SETTLE_MS + 500;
          if (l.eyes === "wink") l.nextEyeAt = Math.min(l.nextEyeAt, now);
          else if (l.nextEyeAt < l.restAt + SETTLE_MS + 500) l.nextEyeAt = l.restAt + SETTLE_MS + 500;
        } else l.restAt = undefined;
        awake++;
        // one broken avatar must not freeze the others
        try {
          l.wake(now); l.frame(now);
          dueAt = Math.min(dueAt, l.opts.fps ? l.lastDraw + 1000 / l.opts.fps - 2 : now);
        } catch (err) { this.items.delete(l); console.error("QiaoPFP frame", err); }
      }
      if (awake) {
        // wait for the earliest one due instead of spinning at the display rate
        const wait = dueAt - performance.now();
        if (Number.isFinite(wait) && wait > 4) this.timer = setTimeout(() => { this.timer = 0; this.kick(); }, wait);
        else this.kick();
      }
      // all asleep: no more frames until something wakes one (see Clock).
      // A pause that got longer meanwhile just sends the timer round again.
      else if (wakeAt !== Infinity) this.timer = setTimeout(() => { this.timer = 0; this.kick(); }, Math.max(0, wakeAt - performance.now()) + 4);
    },
    // opts.follow: always follow the pointer. opts.followWithin: a selector;
    // follow only while the pointer is over the nearest ancestor matching it
    // (a sidebar list: moving into it gets the avatars' attention), and only
    // within opts.followRadius px of the avatar (default 160; it lets go a bit
    // further out, so one at the edge does not flicker).
    pointer(e) {
      const now = performance.now();
      for (const l of this.items) {
        if (!l.visible) continue;
        // Ones that are not in a followWithin area, or whose area the pointer
        // is outside, are not measured: on a phone no list avatar follows,
        // and measuring each on every touch move forced a layout per move.
        let r;
        // a lazy one under the pointer wakes (no layout read: just the target)
        if (l.opts.lazy && e.target instanceof Node && l.el.contains(e.target)) l.nearAt = now;
        if (!l.opts.follow) {
          const zone = l.opts.followWithin ? l.el.closest(l.opts.followWithin) : null;
          if (!zone || !(e.target instanceof Node) || !zone.contains(e.target)) { l.release(); continue; }
          r = l.el.getBoundingClientRect();
          const radius = (l.opts.followRadius ?? 160) * (l.pointerHeld ? 1.25 : 1);
          const near = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) <= radius;
          if (!near) { l.release(); continue; }
          if (!l.pointerHeld) { l.pointerHeld = true; l.noticeAt = now + rand(60, 450); }
          l.nearAt = now;
        } else r = l.el.getBoundingClientRect();
        const dx = (e.clientX - (r.left + r.width / 2)) / Math.max(r.width, 200);
        const dy = (e.clientY - (r.top + r.height / 2)) / Math.max(r.height, 200);
        l.pointer = [clamp(dx, -1.2, 1.2), clamp(dy, -1.2, 1.2)];
        l.pointerAt = now;
      }
    },
  };

  const ZZZ_STEPS = 20;
  function zzz(t, p) {
    let s = "";
    for (let i = 0; i < 3; i++) {
      const ph = (t * 0.35 + i / 3) % 1;
      const x = (p.x ?? DEFAULTS.x) * 512 + 150 + ph * 40, y = 170 - ph * 120;
      s += `<text x="${f1(x)}" y="${f1(y)}" font-family="ui-rounded, system-ui, sans-serif" font-weight="800" font-size="${f1(26 + ph * 26)}" fill="#3b3550" opacity="${f3(Math.sin(ph * PI))}">z</text>`;
    }
    return s;
  }
  function confetti(t, p) {
    const cx = (p.x ?? DEFAULTS.x) * 512, cy = (p.y ?? DEFAULTS.y) * 512 - 160;
    const cols = ["#f6c84c", "#f08a72", "#7db6ea", "#86d1b4", "#a995dc"];
    let s = "";
    for (let i = 0; i < 14; i++) {
      const a = -PI / 2 + ((i / 13) - 0.5) * 2.4;
      const v = 260 + (i % 3) * 60;
      const x = cx + Math.cos(a) * v * t, y = cy + Math.sin(a) * v * t + 260 * t * t;
      s += `<rect x="${f1(x)}" y="${f1(y)}" width="12" height="7" rx="2" fill="${cols[i % 5]}" transform="rotate(${f1(i * 40 + t * 400)} ${f1(x + 6)} ${f1(y + 3)})" opacity="${f3(clamp(1.6 - t * 0.7, 0, 1))}"/>`;
    }
    return s;
  }

  // ── random + url params ───────────────────────────────────────────────
  function random(seed) {
    let a = seed == null ? Math.floor(Math.random() * 2 ** 31) : seed;
    const r = () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const ch = (o) => { const k = Object.keys(o); return k[Math.floor(r() * k.length)]; };
    const pk = (arr) => arr[Math.floor(r() * arr.length)];
    const hairs = Object.keys(HAIRSTYLES).filter((h) => h !== "bald" || r() < 0.25);
    // one slot each: on the head, on the face, a small extra
    const acc = [];
    if (r() < 0.3) acc.push(pk(["cap", "beanie", "crown", "tiara", "catears", "headphones", "goggles"]));
    if (r() < 0.22) acc.push(pk(["glasses", "glasses", "mustache", "freckles", "bandaid"]));
    if (r() < 0.12) acc.push(pk(["flower", "star", "ahoge"]));
    const skin = pk(["cream", "cream", "cream", "porcelain", "porcelain", "peach", "peach", "ivory", "ivory", "wheat", "sand", "honey"]);
    const dark = ["graphite", "charcoal", "night"];
    return {
      head: r() < 0.6 ? "round" : ch(HEADS), skin, blush: r() < 0.9 ? pk(["petal", "dusty", "coral", "berry"]) : "none",
      hair: pk(hairs), hairColor: ch(HAIR),
      outfit: ch(OUTFITS), outfitColor: ch(CLOTH),
      bg: r() < 0.78 ? "solid" : ch(BACKGROUNDS), bgColor: r() < 0.4 ? pk(dark) : ch(BG),
      acc,
      eyes: r() < 0.88 ? "open" : pk(["sparkle", "happy", "wink"]),
      mouth: r() < 0.85 ? "none" : pk(["smile", "cat"]),
      ...pose(r),
    };
  }

  // botpfp-like framing: face turned to the left, head tipped clockwise,
  // pushed against the left edge; now and then mirrored.
  function pose(r) {
    const m = r() < 0.15 ? -1 : 1;
    return {
      yaw: m * -(0.3 + r() * 0.25), pitch: -0.04 + r() * 0.14, roll: m * (0.16 + r() * 0.24),
      x: m > 0 ? 0.4 + r() * 0.07 : 0.53 + r() * 0.07, y: 0.5 + r() * 0.06, scale: 0.38 + r() * 0.04,
    };
  }

  const KEYS = ["head", "skin", "blush", "hair", "hairColor", "outfit", "outfitColor", "bg", "bgColor", "eyes", "mouth"];
  // full: spell out every field, so a saved look never changes when a
  // default does (what Qiao stores in avatar.pfp)
  function toQuery(p, { full = false } = {}) {
    const q = new URLSearchParams();
    const keep = (k) => p[k] != null && (full || p[k] !== DEFAULTS[k]);
    for (const k of KEYS) if (keep(k)) q.set(k, p[k]);
    if (p.acc && p.acc.length) q.set("acc", p.acc.join(","));
    for (const k of ["yaw", "pitch", "roll", "x", "y", "scale"]) if (keep(k)) q.set(k, (+p[k]).toFixed(2));
    return q.toString();
  }
  function fromQuery(s) {
    const q = new URLSearchParams(s);
    const p = {};
    for (const k of KEYS) if (q.has(k)) p[k] = q.get(k);
    if (q.has("acc")) p.acc = q.get("acc").split(",").filter(Boolean);
    for (const k of ["yaw", "pitch", "roll", "x", "y", "scale"]) if (q.has(k)) { const v = parseFloat(q.get(k)); if (Number.isFinite(v)) p[k] = v; }
    // seed=N starts from the random look for N (same on every computer); any
    // other keys given override it
    const seed = q.has("seed") ? parseInt(q.get("seed"), 10) : NaN;
    const base = Number.isFinite(seed) ? random(seed >>> 0) : {};
    return normalize(Object.assign({}, base, p));
  }

  // The look turned to face the viewer (what idle shows), for still avatars.
  const frontal = (p) => ({ yaw: -(p.yaw ?? DEFAULTS.yaw), roll: -(p.roll ?? DEFAULTS.roll) * 0.6 });

  const api = {
    render, normalize, frontal, random, toQuery, fromQuery, Live, STATES, DEFAULTS,
    pause: (ms) => Clock.pause(ms),
    holdWithin: (el, ms) => Clock.holdWithin(el, ms),
    SKINS, HAIR, CLOTH, BG, BLUSH, HEADS, HAIRSTYLES, OUTFITS, BACKGROUNDS, ACCESSORIES, EYES, MOUTHS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.QiaoPFP = api;
})(typeof window !== "undefined" ? window : globalThis);
