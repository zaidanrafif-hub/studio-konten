// Mesin animasi: menggambar video karakter 9:16 (1080 x 1920) di <canvas>, memutarnya sebagai pratinjau,
// dan merekamnya menjadi file video. Berjalan sepenuhnya di browser: tanpa server, tanpa ffmpeg, tanpa kunci.
// Semua gambar dihitung dari waktu t (detik), jadi hasilnya sama setiap kali dirender.
import { buildTimeline, chunkTimes, sceneAt } from "./anim-scenes.js";

export const W = 1080;
export const H = 1920;
const GROUND = 1210; // garis lantai tempat karakter berdiri
const CX = 540;
const CSCALE = 0.9;
const TRANS = 0.32; // lama peralihan antar adegan (detik)

const TAU = Math.PI * 2;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const lerp = (a, b, k) => a + (b - a) * k;
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
const outBack = (k) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
};
const rnd = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const FONT = '"Bricolage Grotesque","Arial Black","Segoe UI",Arial,sans-serif';

// ---------------------------------------------------------------------------
// Gaya visual. "fill" = berwarna datar. "line"/"chalk" = hanya garis di atas latar gelap.
// Tiap peran (kulit, baju, dst.) punya warna isi (fill) dan/atau warna garis (line).
// ---------------------------------------------------------------------------
export const STYLES = {
  flat: {
    kind: "fill", board: "#1b2340", occ: "#1b2340", lw: 0,
    roles: {
      skin: { fill: "#F4C7A1" }, skinShade: { fill: "#E5AE86" }, hair: { fill: "#3A2A22" }, shirt: { fill: "#FF6B4A" }, shirtShade: { fill: "#E5543A" },
      pants: { fill: "#2B3050" }, shoe: { fill: "#14172B" }, eye: { fill: "#FFFFFF" }, ink: { fill: "#1A1A2E" }, mouth: { fill: "#7A2A35" }, blush: { fill: "#FF9E8A" },
      prop: { fill: "#FFFFFF" }, propDark: { fill: "#2B3050" }, gold: { fill: "#FFC83D" }, good: { fill: "#34C98B" }, bad: { fill: "#FF4D5E" }, glow: { fill: "#FFE27A" },
    },
  },
  garis: {
    kind: "line", board: "#070B14", occ: "#070B14", lw: 6, glow: true, dim: "rgba(92,242,255,0.38)",
    roles: {
      skin: { line: "#7DF3FF" }, skinShade: { line: "#7DF3FF" }, hair: { line: "#FF9AD5" }, shirt: { line: "#FF9AD5" }, shirtShade: { line: "#FF9AD5" },
      pants: { line: "#7DF3FF" }, shoe: { line: "#7DF3FF" }, eye: { line: "#EAFBFF" }, ink: { line: "#EAFBFF" }, mouth: { line: "#FF9AD5" }, blush: { line: "#FF9AD5" },
      prop: { line: "#EAFBFF" }, propDark: { line: "#7DF3FF" }, gold: { line: "#FFC857" }, good: { line: "#5CFFB0" }, bad: { line: "#FF5C7A" }, glow: { line: "#FFC857" },
    },
  },
  papan: {
    kind: "chalk", board: "#1F3B34", occ: "#1F3B34", lw: 6, dim: "rgba(244,241,232,0.35)",
    roles: {
      skin: { line: "#F4F1E8" }, skinShade: { line: "#F4F1E8" }, hair: { line: "#F4F1E8" }, shirt: { line: "#8FD3FF" }, shirtShade: { line: "#8FD3FF" },
      pants: { line: "#F4F1E8" }, shoe: { line: "#F4F1E8" }, eye: { line: "#F4F1E8" }, ink: { line: "#F4F1E8" }, mouth: { line: "#FFB3C1" }, blush: { line: "#FFB3C1" },
      prop: { line: "#F4F1E8" }, propDark: { line: "#F4F1E8" }, gold: { line: "#FFD36B" }, good: { line: "#A8F0B8" }, bad: { line: "#FFA3A3" }, glow: { line: "#FFD36B" },
    },
  },
};
// Gaya pixel dan komik memakai gaya flat sebagai dasar, lalu diberi efek pada seluruh frame (lihat drawFrame).
STYLES.pixel = { ...STYLES.flat, post: "pixel", pixel: 8 };
STYLES.komik = { ...STYLES.flat, post: "komik" };
STYLES.lego = { ...STYLES.flat, post: "lego", cell: 24 };
STYLES["3d"] = { ...STYLES.flat, post: "3d" };

export const styleOf = (id) => STYLES[id] || STYLES.flat;

// Perkakas menggambar yang tahu gaya aktif.
function makeKit(ctx, style) {
  const line = style.kind !== "fill";
  const kit = {
    ctx, style, line,
    // Gambar bentuk pada peran tertentu (kulit, baju, ...).
    shape(path, role, lw = 1) {
      const r = style.roles[role] || style.roles.prop;
      ctx.save();
      ctx.fillStyle = r.fill || style.occ;
      ctx.fill(path);
      if (r.line) strokeLine(ctx, style, path, r.line, style.lw * lw);
      ctx.restore();
    },
    // Latar belakang: warna datar di gaya "fill", garis redup di gaya lain.
    bgs(path, color, lw = 0.6) {
      ctx.save();
      ctx.fillStyle = line ? style.occ : color;
      ctx.fill(path);
      if (line) strokeLine(ctx, style, path, style.dim, style.lw * lw, false);
      ctx.restore();
    },
    // Garis tebal bersendi (lengan, kaki) dengan ujung membulat.
    limb(pts, w, role) {
      const r = style.roles[role];
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      if (r.line) {
        glow(ctx, style, r.line);
        ctx.strokeStyle = r.line;
        ctx.lineWidth = w + style.lw * 2;
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = style.occ;
        ctx.lineWidth = w;
        ctx.stroke();
      } else {
        ctx.strokeStyle = r.fill;
        ctx.lineWidth = w;
        ctx.stroke();
      }
      ctx.restore();
    },
    // Garis tipis untuk wajah dan detail.
    stroke(pts, role, w = 7, closed = false) {
      const r = style.roles[role];
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      if (closed) ctx.closePath();
      ctx.strokeStyle = r.line || r.fill;
      ctx.lineWidth = w;
      if (r.line) glow(ctx, style, r.line);
      ctx.stroke();
      ctx.restore();
    },
    dot(x, y, rad, role) {
      const p = new Path2D();
      p.arc(x, y, rad, 0, TAU);
      const r = style.roles[role];
      ctx.save();
      if (r.line && line) {
        ctx.fillStyle = r.line;
        glow(ctx, style, r.line);
      } else ctx.fillStyle = r.fill;
      ctx.fill(p);
      ctx.restore();
    },
  };
  return kit;
}

function glow(ctx, style, color) {
  if (style.glow) {
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
  }
}
function strokeLine(ctx, style, path, color, lw, withGlow = true) {
  // save/restore: alpha, translate, dan bayangan tidak boleh bocor ke gambar berikutnya.
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  if (withGlow) glow(ctx, style, color);
  ctx.stroke(path);
  if (style.kind === "chalk") {
    // Efek kapur: garis kedua tipis dan sedikit bergeser.
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 0.35;
    ctx.translate(1.6, 1.2);
    ctx.lineWidth = Math.max(1, lw * 0.6);
    ctx.stroke(path);
  }
  ctx.restore();
}

const rr = (x, y, w, h, r = 0) => {
  const p = new Path2D();
  p.roundRect(x, y, w, h, r);
  return p;
};
const circ = (x, y, r) => {
  const p = new Path2D();
  p.arc(x, y, r, 0, TAU);
  return p;
};
const poly = (pts) => {
  const p = new Path2D();
  p.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0], pts[i][1]);
  p.closePath();
  return p;
};

// ---------------------------------------------------------------------------
// Latar belakang
// ---------------------------------------------------------------------------
function gradFill(ctx, kit, stops, y0 = 0, y1 = GROUND) {
  if (kit.line) {
    ctx.fillStyle = kit.style.board;
  } else {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    stops.forEach(([o, c]) => g.addColorStop(o, c));
    ctx.fillStyle = g;
  }
  ctx.fillRect(0, y0, W, y1 - y0);
}

function boardBase(ctx, kit, t) {
  // Dasar gaya garis: grid redup (neon) atau debu kapur (papan).
  const s = kit.style;
  ctx.fillStyle = s.board;
  ctx.fillRect(0, 0, W, H);
  if (s.kind === "line") {
    ctx.strokeStyle = "rgba(92,242,255,0.07)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 90) (ctx.moveTo(x, 0), ctx.lineTo(x, H));
    for (let y = 0; y <= H; y += 90) (ctx.moveTo(0, y), ctx.lineTo(W, y));
    ctx.stroke();
  } else if (s.kind === "chalk") {
    ctx.fillStyle = "rgba(244,241,232,0.05)";
    for (let i = 0; i < 160; i++) ctx.fillRect(rnd(i) * W, rnd(i + 99) * H, 2 + rnd(i + 7) * 3, 2 + rnd(i + 3) * 2);
  }
}

function floorLine(ctx, kit, color, color2) {
  if (kit.line) {
    ctx.save();
    ctx.strokeStyle = kit.style.dim;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, GROUND);
    ctx.lineTo(W, GROUND);
    ctx.stroke();
    ctx.restore();
  } else {
    const g = ctx.createLinearGradient(0, GROUND, 0, H);
    g.addColorStop(0, color);
    g.addColorStop(1, color2 || color);
    ctx.fillStyle = g;
    ctx.fillRect(0, GROUND, W, H - GROUND);
  }
}

const BGS = {
  kota(ctx, kit, t, sc) {
    gradFill(ctx, kit, [[0, "#0e1a3d"], [1, "#35408a"]]);
    kit.bgs(circ(860, 360, 96), "#FFE9A8", 1);
    kit.bgs(circ(830, 340, 18), "#F2D890", 0.4);
    const layers = [[0.15, "#1b2757", 640, 130], [0.35, "#141d44", 520, 110], [0.7, "#0d1432", 400, 90]];
    layers.forEach(([sp, col, hmax, wmin], L) => {
      const off = (sc * sp) % 1500;
      for (let i = -2; i < 14; i++) {
        const seed = i + 20 + L * 50;
        const w = wmin + rnd(seed) * 70;
        const x = i * 150 - off + (L * 40);
        const h = hmax * (0.45 + rnd(seed + 1) * 0.55);
        kit.bgs(rr(x, GROUND - h, w, h + 2, 4), col, 0.5);
        if (L > 0) {
          for (let wy = 0; wy < h - 50; wy += 46)
            for (let wx = 14; wx < w - 22; wx += 34)
              if (rnd(seed * 7 + wy * 0.37 + wx) > 0.5 + (L === 2 ? 0.05 : 0)) {
                const tw = 0.7 + 0.3 * Math.sin(t * 2 + wy + wx);
                if (kit.line) kit.bgs(rr(x + wx, GROUND - h + 22 + wy, 14, 20, 2), "#FFD36B", 0.3);
                else (ctx.fillStyle = `rgba(255,214,107,${tw})`, ctx.fillRect(x + wx, GROUND - h + 22 + wy, 14, 20));
              }
        }
      }
    });
    floorLine(ctx, kit, "#0b1020", "#05070f");
  },
  kantor(ctx, kit, t, sc) {
    gradFill(ctx, kit, [[0, "#BFD8E6"], [1, "#E7F1F5"]]);
    // jendela
    kit.bgs(rr(120, 400, 360, 380, 18), "#FFFFFF", 0.8);
    kit.bgs(rr(144, 424, 312, 332, 10), "#8FD0FF", 0.5);
    for (let i = 0; i < 6; i++) kit.bgs(rr(160 + i * 50, 756 - 80 - rnd(i + 4) * 130, 40, 200, 3), "#5E86B8", 0.4);
    kit.bgs(rr(296, 424, 8, 332, 0), "#FFFFFF", 0.4);
    // jam dinding
    kit.bgs(circ(860, 470, 78), "#FFFFFF", 0.8);
    const a = t * 0.8;
    kit.stroke([[860, 470], [860 + Math.sin(a) * 50, 470 - Math.cos(a) * 50]], "ink", 6);
    kit.stroke([[860, 470], [860 + Math.sin(a / 12) * 34, 470 - Math.cos(a / 12) * 34]], "ink", 8);
    // meja dan monitor
    kit.bgs(rr(640, 1070, 400, 28, 6), "#8A5A3B", 0.8);
    kit.bgs(rr(668, 1098, 20, 112, 0), "#6F452D", 0.5);
    kit.bgs(rr(992, 1098, 20, 112, 0), "#6F452D", 0.5);
    kit.bgs(rr(730, 880, 240, 170, 12), "#1B2340", 0.8);
    kit.bgs(rr(840, 1050, 20, 22, 0), "#1B2340", 0.4);
    if (kit.line) kit.stroke([[752, 1010], [800, 970], [840, 990], [900, 930], [948, 920]], "good", 5);
    else {
      ctx.save();
      ctx.strokeStyle = "#34C98B";
      ctx.lineWidth = 7;
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(752, 1010);
      [[800, 970], [840, 990], [900, 930], [948, 920]].forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.stroke();
      ctx.restore();
    }
    // tanaman
    kit.bgs(rr(70, 1100, 90, 110, 12), "#C5693E", 0.8);
    for (let i = 0; i < 5; i++) {
      const sway = Math.sin(t * 1.4 + i) * 6;
      const p = new Path2D();
      p.moveTo(115, 1100);
      p.quadraticCurveTo(115 + (i - 2) * 50 + sway, 1000 - Math.abs(i - 2) * 10, 115 + (i - 2) * 64 + sway, 940 + Math.abs(i - 2) * 30);
      p.quadraticCurveTo(115 + (i - 2) * 30, 1010, 115, 1100);
      kit.bgs(p, "#2FA36B", 0.6);
    }
    floorLine(ctx, kit, "#C9B79C", "#9E8B70");
    if (!kit.line) {
      ctx.strokeStyle = "rgba(0,0,0,0.08)";
      ctx.lineWidth = 3;
      for (let y = GROUND + 90; y < H; y += 120) (ctx.beginPath(), ctx.moveTo(0, y), ctx.lineTo(W, y), ctx.stroke());
    }
  },
  kelas(ctx, kit, t) {
    gradFill(ctx, kit, [[0, "#EDE5CC"], [1, "#DCD1B0"]]);
    kit.bgs(rr(70, 320, 940, 560, 14), "#8B5E3C", 0.8);
    kit.bgs(rr(100, 350, 880, 500, 8), "#26443A", 0.7);
    // coretan kapur
    const ch = kit.line ? kit.style.roles.prop.line : "rgba(255,255,255,0.78)";
    ctx.save();
    ctx.strokeStyle = ch;
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const rows = [[150, 450, 560], [150, 540, 640], [150, 630, 480]];
    rows.forEach(([x, y, w], r) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let i = 0; i < w; i += 28) ctx.lineTo(x + i + 14, y + (rnd(r * 40 + i) - 0.5) * 36);
      ctx.stroke();
    });
    ctx.beginPath();
    ctx.arc(820, 540, 70, 0, TAU);
    ctx.moveTo(820, 540);
    ctx.lineTo(820, 470);
    ctx.stroke();
    ctx.restore();
    // meja
    kit.bgs(rr(620, 1060, 380, 26, 6), "#A67C52", 0.8);
    kit.bgs(rr(650, 1086, 20, 124, 0), "#8A6440", 0.5);
    kit.bgs(rr(950, 1086, 20, 124, 0), "#8A6440", 0.5);
    floorLine(ctx, kit, "#B08B5B", "#8A6A41");
  },
  kamar(ctx, kit, t, sc, scn) {
    gradFill(ctx, kit, [[0, "#3A3868"], [1, "#4C478A"]]);
    kit.bgs(rr(690, 380, 290, 420, 14), "#E8E4FF", 0.8);
    kit.bgs(rr(712, 402, 246, 376, 8), "#16204A", 0.6);
    kit.bgs(circ(880, 500, 38), "#FFE9A8", 0.5);
    kit.bgs(rr(826, 402, 8, 376, 0), "#E8E4FF", 0.4);
    // lampu gantung dan cahaya
    kit.stroke([[240, 0], [240, 400]], "prop", 5);
    kit.bgs(poly([[170, 470], [310, 470], [280, 400], [200, 400]]), "#FFCF6B", 0.7);
    if (!kit.line) {
      const g = ctx.createLinearGradient(0, 470, 0, GROUND);
      g.addColorStop(0, "rgba(255,226,140,0.30)");
      g.addColorStop(1, "rgba(255,226,140,0)");
      ctx.fillStyle = g;
      ctx.fill(poly([[190, 470], [290, 470], [520, GROUND], [-40, GROUND]]));
    }
    kit.bgs(rr(330, 560, 220, 150, 8), "#F3E9D2", 0.8);
    kit.bgs(circ(440, 635, 34), "#FFC83D", 0.6);
    // sofa
    kit.bgs(rr(620, 960, 420, 250, 40), "#6A64B0", 0.8);
    kit.bgs(rr(600, 1060, 460, 150, 34), "#58529C", 0.8);
    kit.bgs(rr(650, 990, 120, 100, 24), "#8D86D6", 0.6);
    floorLine(ctx, kit, "#2A2850", "#1B1A3A");
  },
  jalan(ctx, kit, t, sc) {
    gradFill(ctx, kit, [[0, "#9EDCFF"], [1, "#E6F6FF"]]);
    kit.bgs(circ(220, 420, 90), "#FFF3B0", 1);
    const layers = [[0.2, "#B6C8E6", 560, 140], [0.55, "#8EA6D4", 420, 120]];
    layers.forEach(([sp, col, hmax, wmin], L) => {
      const off = (sc * sp) % 1500;
      for (let i = -2; i < 14; i++) {
        const seed = i + 90 + L * 31;
        const w = wmin + rnd(seed) * 60;
        const h = hmax * (0.4 + rnd(seed + 1) * 0.6);
        const x = i * 150 - off;
        kit.bgs(rr(x, GROUND - 70 - h, w, h + 72, 6), col, 0.5);
        if (L === 1) for (let wy = 0; wy < h - 40; wy += 52) for (let wx = 16; wx < w - 30; wx += 40) kit.bgs(rr(x + wx, GROUND - 70 - h + 24 + wy, 20, 26, 3), "#EAF4FF", 0.25);
      }
    });
    floorLine(ctx, kit, "#C0C4D2", "#4A4F63");
    if (!kit.line) {
      ctx.fillStyle = "#4A4F63";
      ctx.fillRect(0, GROUND + 80, W, H - GROUND - 80);
    }
    const off = (sc * 1.2) % 260;
    for (let x = -260; x < W + 260; x += 260) kit.bgs(rr(x - off, GROUND + 320, 150, 18, 6), "#F3F3F3", 0.4);
  },
  abstrak(ctx, kit, t, sc) {
    gradFill(ctx, kit, [[0, "#1A1E4C"], [1, "#3B2F8F"]]);
    // batang naik samar
    for (let i = 0; i < 9; i++) {
      const h = 120 + i * 62 + Math.sin(t * 1.2 + i) * 14;
      if (kit.line) kit.bgs(rr(70 + i * 112, GROUND - h, 70, h, 6), "#fff", 0.4);
      else (ctx.fillStyle = "rgba(255,255,255,0.07)", ctx.fill(rr(70 + i * 112, GROUND - h, 70, h, 6)));
    }
    // bokeh melayang
    for (let i = 0; i < 9; i++) {
      const x = (rnd(i) * W + t * (8 + i * 3)) % (W + 200) - 100;
      const y = 260 + rnd(i + 30) * 700 + Math.sin(t * 0.7 + i) * 24;
      const r = 40 + rnd(i + 60) * 70;
      if (kit.line) kit.bgs(circ(x, y, r), "#fff", 0.35);
      else (ctx.fillStyle = `rgba(143,211,255,${0.06 + rnd(i + 8) * 0.08})`, ctx.fill(circ(x, y, r)));
    }
    floorLine(ctx, kit, "#2A1F6B", "#150F40");
  },
};

// ---------------------------------------------------------------------------
// Efek (hujan, bintang)
// ---------------------------------------------------------------------------
function drawEffect(ctx, kit, kind, t) {
  ctx.save();
  if (kind === "hujan") {
    ctx.strokeStyle = kit.line ? kit.style.dim : "rgba(200,225,255,0.55)";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < 90; i++) {
      const x = (rnd(i) * (W + 300) - 100 + t * 180) % (W + 100);
      const y = (rnd(i + 200) * H + t * 1500 * (0.7 + rnd(i + 9) * 0.6)) % H;
      ctx.moveTo(x, y);
      ctx.lineTo(x - 12, y + 44);
    }
    ctx.stroke();
  } else if (kind === "bintang") {
    for (let i = 0; i < 46; i++) {
      const a = 0.25 + 0.75 * Math.abs(Math.sin(t * (0.8 + rnd(i) * 1.6) + i));
      ctx.fillStyle = `rgba(255,255,255,${a * 0.85})`;
      const s = 3 + rnd(i + 5) * 5;
      ctx.fillRect(rnd(i + 1) * W, rnd(i + 2) * (GROUND - 200), s, s);
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Karakter
// ---------------------------------------------------------------------------
const SH_R = [105, -596];
const SH_L = [-105, -596];
const HIP_R = [55, -354];
const HIP_L = [-55, -354];
const ARM_A = 128;
const ARM_B = 118;
const LEG = 166;
const HEAD_C = [0, -739];

// IK dua ruas: titik siku/lutut untuk menjangkau target. side: +1 kanan, -1 kiri.
function ik(B, T, a, b, side, prefer = "down") {
  const dx = T[0] - B[0];
  const dy = T[1] - B[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(a - b) + 1, a + b - 0.5);
  const base = Math.atan2(dy, dx);
  const al = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
  const cands = [base + al, base - al].map((ang) => [B[0] + Math.cos(ang) * a, B[1] + Math.sin(ang) * a]);
  const score = (e) => (prefer === "down" ? e[1] * 0.6 + e[0] * side * 0.4 : e[0] * side);
  const E = score(cands[0]) >= score(cands[1]) ? cands[0] : cands[1];
  // posisi tangan sebenarnya (bila target terlalu jauh, ruas diluruskan)
  const dd = Math.hypot(T[0] - B[0], T[1] - B[1]);
  const k = dd > a + b - 0.5 ? (a + b - 0.5) / dd : 1;
  return [B, E, [B[0] + (T[0] - B[0]) * k, B[1] + (T[1] - B[1]) * k]];
}

function poseOf(sc, t) {
  const w = TAU * 1.7;
  const act = sc.action;
  const holdsBoth = sc.prop === "kertas" || sc.prop === "buku";
  const P = {
    bob: Math.sin(t * 2.2) * 4,
    tilt: Math.sin(t * 1.3) * 0.025,
    lean: 0,
    hands: { R: [SH_R[0] + 28, SH_R[1] + 236 + Math.sin(t * 2.2) * 4], L: [SH_L[0] - 28, SH_L[1] + 236 + Math.sin(t * 2.2 + 1) * 4] },
    feet: { R: [74, -24], L: [-74, -24] },
    lift: 0,
    shrug: 0,
  };
  if (act === "jalan") {
    const ph = t * w;
    P.bob = Math.abs(Math.cos(ph)) * -14;
    P.hands.R = [SH_R[0] + 22, SH_R[1] + 228 - Math.sin(ph) * 40];
    P.hands.L = [SH_L[0] - 22, SH_L[1] + 228 + Math.sin(ph) * 40];
    P.feet.R = [70 + Math.sin(ph) * 16, -24 - Math.max(0, Math.sin(ph)) * 44];
    P.feet.L = [-70 + Math.sin(ph + Math.PI) * 16, -24 - Math.max(0, Math.sin(ph + Math.PI)) * 44];
    P.tilt = Math.sin(ph) * 0.035;
  } else if (act === "tunjuk") {
    const k = Math.min(1, t / 0.35);
    P.hands.R = [lerp(P.hands.R[0], SH_R[0] + 175, ease(k)), lerp(P.hands.R[1], SH_R[1] - 175 + Math.sin(t * 5) * 6, ease(k))];
    P.tilt = -0.03;
  } else if (act === "angkat_bahu") {
    const k = 0.5 + 0.5 * Math.sin(t * 3);
    P.shrug = k * 16;
    P.hands.R = [SH_R[0] + 108, SH_R[1] + 118 - k * 26];
    P.hands.L = [SH_L[0] - 108, SH_L[1] + 118 - k * 26];
    P.tilt = (k - 0.5) * 0.08;
  } else if (act === "berpikir") {
    P.hands.R = [48, HEAD_C[1] + 108];
    P.hands.L = [78, -468];
    P.tilt = 0.06 + Math.sin(t * 1.6) * 0.015;
  } else if (act === "rayakan") {
    const j = Math.abs(Math.sin(t * 5.5));
    P.bob = -j * 42;
    P.lift = j * 42;
    P.hands.R = [SH_R[0] + 120 + Math.sin(t * 9) * 10, SH_R[1] - 235 - j * 18];
    P.hands.L = [SH_L[0] - 120 - Math.sin(t * 9 + 1) * 10, SH_L[1] - 235 - j * 18];
    P.feet.R = [78, -24 - j * 42];
    P.feet.L = [-78, -24 - j * 42];
    P.tilt = Math.sin(t * 5.5) * 0.05;
  } else if (act === "lambai") {
    const k = Math.min(1, t / 0.3);
    P.hands.R = [SH_R[0] + 150 + Math.sin(t * 9) * 42 * k, lerp(P.hands.R[1], SH_R[1] - 205, ease(k))];
    P.tilt = 0.03;
  }
  // Benda yang dipegang menimpa posisi tangan.
  if (sc.prop === "ponsel" && act !== "rayakan") {
    P.hands.R = [64, -486];
    if (act === "tunjuk" || act === "lambai") P.hands.L = [SH_L[0] - 28, SH_L[1] + 236];
  } else if (holdsBoth && act !== "rayakan") {
    P.hands.R = [64, -470];
    P.hands.L = [-64, -470];
  }
  return P;
}

function drawFace(kit, sc, t, talk) {
  const E = sc.emotion;
  const [hx, hy] = HEAD_C;
  const blinkPh = (t % 3.4) / 3.4;
  const blink = blinkPh > 0.965 ? 0.12 : 1;
  const eyeY = hy - 6;
  const ex = 38;
  const happy = E === "senang";
  const wide = E === "kaget";
  for (const s of [-1, 1]) {
    const x = hx + s * ex;
    if (happy) {
      const p = [];
      for (let i = 0; i <= 10; i++) {
        const a = Math.PI + (i / 10) * Math.PI;
        p.push([x + Math.cos(a) * 17, eyeY + 4 + Math.sin(a) * 15 + 12]);
      }
      kit.stroke(p, "ink", 8);
    } else {
      const r = wide ? 22 : 16;
      const ry = r * blink;
      const path = new Path2D();
      path.ellipse(x, eyeY, r, Math.max(2, ry), 0, 0, TAU);
      kit.shape(path, "eye", 0.7);
      const gx = Math.sin(t * 0.7) * 3;
      const pr = wide ? 8 : (E === "sedih" ? 8 : 9);
      if (blink > 0.5) kit.dot(x + gx, eyeY + (E === "sedih" ? 5 : 1), pr, "ink");
    }
    // alis: "inner" menggeser ujung dalam alis (positif = turun)
    let by = eyeY - (wide ? 52 : 38);
    let inner = 0;
    if (E === "sedih") inner = -12;
    else if (E === "serius") inner = 12;
    else if (E === "bingung") inner = s > 0 ? -8 : 6;
    if (E === "bingung" && s > 0) by -= 12;
    if (happy) by -= 4;
    const L = 20;
    kit.stroke([[x - s * L, by + inner], [x + s * L, by - inner * 0.4]], "hair", 8);
  }
  // pipi
  if (happy) {
    kit.dot(hx - 66, hy + 28, 14, "blush");
    kit.dot(hx + 66, hy + 28, 14, "blush");
  }
  // mulut
  const my = hy + 50;
  const open = clamp(talk, 0, 1);
  const mouth = new Path2D();
  if (E === "kaget") {
    mouth.ellipse(hx, my + 6, 18 + open * 6, 22 + open * 10, 0, 0, TAU);
    kit.shape(mouth, "mouth", 0.8);
  } else if (E === "senang") {
    mouth.moveTo(hx - 34, my - 6);
    mouth.quadraticCurveTo(hx, my + 16 + open * 28, hx + 34, my - 6);
    mouth.closePath();
    kit.shape(mouth, "mouth", 0.8);
  } else if (E === "sedih") {
    if (open > 0.35) {
      mouth.ellipse(hx, my + 10, 18, 6 + open * 10, 0, 0, TAU);
      kit.shape(mouth, "mouth", 0.8);
    } else kit.stroke([[hx - 24, my + 14], [hx, my - 2], [hx + 24, my + 14]], "ink", 7);
  } else if (E === "bingung") {
    if (open > 0.4) {
      mouth.ellipse(hx + 8, my + 4, 15, 5 + open * 12, 0, 0, TAU);
      kit.shape(mouth, "mouth", 0.8);
    } else kit.stroke([[hx - 24, my + 4], [hx - 6, my - 2], [hx + 10, my + 8], [hx + 26, my]], "ink", 7);
  } else {
    // netral / serius
    if (open > 0.25) {
      mouth.ellipse(hx, my + 4, 24, 5 + open * 16, 0, 0, TAU);
      kit.shape(mouth, "mouth", 0.8);
    } else kit.stroke(E === "serius" ? [[hx - 26, my + 4], [hx + 26, my + 4]] : [[hx - 26, my], [hx, my + 8], [hx + 26, my]], "ink", 7);
  }
}

function drawCharacter(ctx, kit, sc, t, camT) {
  const P = poseOf(sc, t);
  const talk = Math.abs(Math.sin(t * 11.3) * Math.sin(t * 4.1 + 1)) * 1.25;
  ctx.save();
  ctx.translate(CX, GROUND);
  ctx.scale(CSCALE, CSCALE);
  // bayangan lantai
  if (!kit.line) {
    ctx.fillStyle = "rgba(0,0,0,0.22)";
    ctx.beginPath();
    ctx.ellipse(0, 6, 150 - P.lift * 0.6, 22 - P.lift * 0.15, 0, 0, TAU);
    ctx.fill();
  }
  ctx.translate(0, P.bob);
  // kaki
  for (const s of [1, -1]) {
    const hip = s > 0 ? HIP_R : HIP_L;
    const foot = s > 0 ? P.feet.R : P.feet.L;
    const [, knee, ank] = ik(hip, [foot[0], foot[1]], LEG, LEG, s, "out");
    kit.limb([hip, knee, ank], 66, "pants");
    const shoe = new Path2D();
    shoe.ellipse(ank[0] + s * 12, ank[1] + 12, 50, 26, 0, 0, TAU);
    kit.shape(shoe, "shoe", 0.9);
  }
  // pinggul + badan
  kit.shape(rr(-100, -392, 200, 56, 20), "pants", 0.9);
  const torso = rr(-108, -616, 216, 270, [54, 54, 38, 38]);
  ctx.save();
  ctx.translate(0, P.bob * 0);
  kit.shape(torso, "shirt");
  if (!kit.line) {
    ctx.save();
    ctx.clip(torso);
    ctx.fillStyle = kit.style.roles.shirtShade.fill;
    ctx.fillRect(34, -616, 80, 280);
    ctx.restore();
  }
  // kerah V
  const collar = new Path2D();
  collar.moveTo(-34, -616);
  collar.lineTo(0, -560);
  collar.lineTo(34, -616);
  collar.closePath();
  kit.shape(collar, "skin", 0.8);
  // kantong
  kit.stroke([[44, -520], [92, -520], [92, -470]], "shirtShade", 5);
  ctx.restore();
  // leher
  kit.shape(rr(-24, -650, 48, 50, 10), "skinShade", 0.8);
  // kepala
  ctx.save();
  ctx.translate(HEAD_C[0], HEAD_C[1] + 105 - 0);
  ctx.rotate(P.tilt);
  ctx.translate(-HEAD_C[0], -(HEAD_C[1] + 105));
  for (const s of [-1, 1]) kit.shape(circ(s * 104, HEAD_C[1] + 6, 20), "skinShade", 0.8);
  kit.shape(circ(HEAD_C[0], HEAD_C[1], 105), "skin");
  const hair = new Path2D();
  hair.moveTo(-110, -760);
  hair.arc(0, -739, 111, Math.PI + 0.19, TAU - 0.19, false);
  hair.bezierCurveTo(96, -792, 50, -806, -4, -818);
  hair.bezierCurveTo(-52, -798, -90, -786, -110, -760);
  hair.closePath();
  kit.shape(hair, "hair");
  drawFace(kit, sc, t, talk);
  ctx.restore();
  // lengan
  const arms = [];
  for (const s of [1, -1]) {
    const sh = [(s > 0 ? SH_R : SH_L)[0], (s > 0 ? SH_R : SH_L)[1] - P.shrug];
    const hand = s > 0 ? P.hands.R : P.hands.L;
    const [, el, hd] = ik(sh, hand, ARM_A, ARM_B, s, "down");
    kit.limb([sh, el, hd], 40, "shirt");
    kit.limb([el, hd], 34, "skin");
    arms.push(hd);
  }
  // benda yang dipegang
  drawHeld(kit, sc, t, arms);
  for (const hd of arms) kit.shape(circ(hd[0], hd[1], 24), "skin", 0.9);
  ctx.restore();
}

function drawHeld(kit, sc, t, hands) {
  const [hr, hl] = hands;
  if (sc.prop === "ponsel") {
    const x = hr[0] - 4;
    const y = hr[1] - 62;
    kit.shape(rr(x - 46, y - 56, 92, 176, 16), "propDark");
    const scr = rr(x - 38, y - 44, 76, 152, 10);
    kit.shape(scr, "glow", 0.5);
    kit.stroke([[x - 20, y - 10], [x + 20, y - 10]], "ink", 5);
    kit.stroke([[x - 20, y + 20], [x + 12, y + 20]], "ink", 5);
  } else if (sc.prop === "kertas") {
    const cx = (hr[0] + hl[0]) / 2;
    kit.shape(rr(cx - 100, hr[1] - 160, 200, 250, 10), "prop");
    for (let i = 0; i < 5; i++) kit.stroke([[cx - 66, hr[1] - 114 + i * 38], [cx + 66 - (i % 2) * 36, hr[1] - 114 + i * 38]], "ink", 6);
  } else if (sc.prop === "buku") {
    const cx = (hr[0] + hl[0]) / 2;
    kit.shape(rr(cx - 120, hr[1] - 90, 240, 190, 10), "gold");
    kit.stroke([[cx, hr[1] - 90], [cx, hr[1] + 100]], "ink", 6);
    for (let i = 0; i < 3; i++) {
      kit.stroke([[cx - 98, hr[1] - 46 + i * 36], [cx - 24, hr[1] - 46 + i * 36]], "ink", 5);
      kit.stroke([[cx + 24, hr[1] - 46 + i * 36], [cx + 98, hr[1] - 46 + i * 36]], "ink", 5);
    }
  }
}

// ---------------------------------------------------------------------------
// Benda melayang (grafik, koin, lampu, tanda tanya/seru)
// ---------------------------------------------------------------------------
function drawFloating(ctx, kit, sc, t, idx) {
  const kind = sc.prop;
  if (!["grafik_naik", "grafik_turun", "koin", "lampu", "tanya", "seru"].includes(kind)) return;
  const side = idx % 2 === 0 ? 1 : -1;
  const px = CX + side * 290;
  const py = 700 + Math.sin(t * 2) * 12;
  const k = clamp((t - 0.15) / 0.5, 0, 1);
  const sc0 = outBack(k) * 1;
  if (k <= 0) return;
  ctx.save();
  ctx.translate(px, py);
  ctx.scale(sc0, sc0);
  ctx.rotate(side * -0.05 + Math.sin(t * 1.4) * 0.03);
  if (kind === "grafik_naik" || kind === "grafik_turun") {
    const up = kind === "grafik_naik";
    kit.shape(rr(-170, -130, 340, 260, 24), "prop");
    kit.stroke([[-130, 90], [140, 90]], "ink", 5);
    kit.stroke([[-130, -90], [-130, 90]], "ink", 5);
    for (let i = 0; i < 5; i++) {
      const g = clamp((t - 0.4 - i * 0.12) / 0.4, 0, 1);
      const h = (up ? 40 + i * 28 : 150 - i * 28) * ease(g);
      kit.shape(rr(-110 + i * 50, 90 - h, 34, h, 6), up ? "good" : "bad", 0.8);
    }
    const arrow = up ? [[-110, 20], [-30, -30], [20, 0], [110, -80]] : [[-110, -80], [-30, -30], [20, -50], [110, 40]];
    kit.stroke(arrow, up ? "good" : "bad", 10);
    const tip = arrow[3];
    const dir = up ? -1 : 1;
    kit.stroke([[tip[0] - 24, tip[1] - dir * -6 + (up ? 6 : -6)], tip, [tip[0] - 6, tip[1] + (up ? 28 : -28)]], up ? "good" : "bad", 10);
  } else if (kind === "koin") {
    for (let i = 2; i >= 0; i--) {
      const y = i * -34 + 40;
      kit.shape(rr(-90, y - 18, 180, 36, 18), "gold");
      kit.stroke([[-60, y], [60, y]], "ink", 4);
    }
    kit.shape(circ(0, -110 + Math.sin(t * 3) * 6, 70), "gold");
    kit.shape(circ(0, -110 + Math.sin(t * 3) * 6, 48), "glow", 0.6);
    kit.stroke([[-26, -128 + Math.sin(t * 3) * 6], [-8, -146 + Math.sin(t * 3) * 6]], "prop", 8);
  } else if (kind === "lampu") {
    if (!kit.line) {
      const g = ctx.createRadialGradient(0, 0, 20, 0, 0, 200);
      g.addColorStop(0, "rgba(255,226,122,0.55)");
      g.addColorStop(1, "rgba(255,226,122,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 200, 0, TAU);
      ctx.fill();
    }
    kit.shape(circ(0, -10, 84), "glow");
    kit.shape(rr(-34, 60, 68, 54, 12), "propDark");
    kit.stroke([[-22, 84], [22, 84]], "prop", 5);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + t;
      kit.stroke([[Math.cos(a) * 112, -10 + Math.sin(a) * 112], [Math.cos(a) * 146, -10 + Math.sin(a) * 146]], "gold", 8);
    }
  } else {
    const glyph = kind === "tanya" ? "?" : "!";
    kit.shape(circ(0, 0, 120), kind === "tanya" ? "prop" : "gold");
    ctx.save();
    ctx.font = `800 170px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const r = kit.style.roles.ink;
    ctx.fillStyle = r.fill || r.line;
    if (r.line) (ctx.shadowColor = r.line, ctx.shadowBlur = kit.style.glow ? 14 : 0);
    ctx.fillText(glyph, 0, 12);
    ctx.restore();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Teks: judul pita di atas, subtitle besar di bawah
// ---------------------------------------------------------------------------
function wrapWords(ctx, words, maxW, font) {
  ctx.font = font;
  const space = ctx.measureText(" ").width;
  const lines = [[]];
  let w = 0;
  for (const wd of words) {
    const ww = ctx.measureText(wd.w).width;
    if (w + ww > maxW && lines[lines.length - 1].length) {
      lines.push([]);
      w = 0;
    }
    lines[lines.length - 1].push({ ...wd, width: ww });
    w += ww + space;
  }
  return { lines, space };
}

function drawCaption(ctx, kit, chunk, local) {
  const a = clamp(local / 0.14, 0, 1);
  const pop = lerp(0.9, 1, outBack(a));
  let size = 78;
  let layout;
  for (; size >= 58; size -= 6) {
    layout = wrapWords(ctx, chunk.words, 930, `800 ${size}px ${FONT}`);
    if (layout.lines.length <= 2) break;
  }
  const lh = size * 1.18;
  const total = layout.lines.length * lh;
  const cy = 1430;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.translate(W / 2, cy);
  ctx.scale(pop, pop);
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  const hlColor = kit.style.kind === "fill" ? "#FFD84A" : kit.style.kind === "line" ? "#FFC857" : "#FFD36B";
  layout.lines.forEach((ln, li) => {
    const lw = ln.reduce((s, x) => s + x.width, 0) + layout.space * (ln.length - 1);
    let x = -lw / 2;
    const y = -total / 2 + lh * (li + 0.5);
    ln.forEach((wd) => {
      ctx.strokeStyle = "rgba(8,10,24,0.92)";
      ctx.lineWidth = size * 0.26;
      ctx.strokeText(wd.w, x, y);
      ctx.fillStyle = wd.hl ? hlColor : "#FFFFFF";
      ctx.fillText(wd.w, x, y);
      x += wd.width + layout.space;
    });
  });
  ctx.restore();
}

function drawTitle(ctx, kit, title, local) {
  if (!title) return;
  const a = clamp(local / 0.25, 0, 1);
  const words = title.toUpperCase().split(/\s+/).map((w) => ({ w, hl: false }));
  let size = 66;
  let layout;
  for (; size >= 44; size -= 6) {
    layout = wrapWords(ctx, words, 840, `800 ${size}px ${FONT}`);
    if (layout.lines.length <= 2) break;
  }
  const lh = size * 1.2;
  const h = layout.lines.length * lh + 44;
  const cy = 330;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.translate(W / 2, cy + (1 - ease(a)) * -40);
  ctx.rotate(-0.025);
  const band = rr(-460, -h / 2, 920, h, 18);
  if (kit.style.kind === "fill") {
    ctx.fillStyle = "#FFD84A";
    ctx.fill(band);
  } else {
    ctx.fillStyle = kit.style.occ;
    ctx.fill(band);
    strokeLine(ctx, kit.style, band, kit.style.roles.gold.line, kit.style.lw);
  }
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = kit.style.kind === "fill" ? "#171A33" : kit.style.roles.gold.line;
  layout.lines.forEach((ln, i) => ctx.fillText(ln.map((x) => x.w).join(" "), 0, -((layout.lines.length - 1) * lh) / 2 + i * lh));
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Satu adegan dan satu frame
// ---------------------------------------------------------------------------
// Foto jadi video: foto mengisi layar dengan gerak pelan (Ken Burns), lalu diberi gelap tipis di bawah agar teks terbaca.
function drawPhoto(ctx, sc, k) {
  const img = sc.photo;
  const fit = Math.max(W / img.naturalWidth, H / img.naturalHeight);
  const zoom = 1 + 0.12 * ease(k);
  const dx = sc.camera === "geser" ? lerp(-60, 60, k) : 0;
  ctx.save();
  ctx.translate(W / 2 + dx, H / 2);
  ctx.scale(fit * zoom, fit * zoom);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  ctx.restore();
  ctx.fillStyle = "rgba(0,0,0,0.12)";
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, H * 0.5, 0, H);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(0,0,0,0.72)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function drawScene(ctx, kit, sc, local, idx) {
  const k = clamp(local / sc.dur, 0, 1);
  ctx.save();
  // kamera
  let zoom = 1;
  let tx = 0;
  if (sc.camera === "zoom_masuk") zoom = 1 + 0.12 * ease(k);
  else if (sc.camera === "zoom_keluar") zoom = 1.12 - 0.12 * ease(k);
  else if (sc.camera === "geser") (zoom = 1.07, tx = lerp(-34, 34, k));
  ctx.translate(W / 2 + tx, H * 0.55);
  ctx.scale(zoom, zoom);
  ctx.translate(-W / 2, -H * 0.55);
  if (sc.photo && sc.photo.naturalWidth) {
    drawPhoto(ctx, sc, k);
    ctx.restore();
    return;
  }
  boardBase(ctx, kit, local);
  const scroll = sc.action === "jalan" ? local * 190 : local * 18;
  (BGS[sc.bg] || BGS.abstrak)(ctx, kit, local, scroll, sc);
  if (sc.effect !== "tidak_ada") drawEffect(ctx, kit, sc.effect, local);
  drawFloating(ctx, kit, sc, local, idx);
  drawCharacter(ctx, kit, sc, local, k);
  ctx.restore();
}

const kitCache = new WeakMap();
function kitFor(ctx, styleId) {
  let m = kitCache.get(ctx);
  if (!m) kitCache.set(ctx, (m = {}));
  return (m[styleId] ||= makeKit(ctx, styleOf(styleId)));
}

// Gambar satu frame pada waktu t. `tl` berasal dari buildTimeline().
// Kanvas sementara untuk efek pasca (tidak dibuat ulang tiap frame).
const post = { canvas: null, small: null, dots: null };
function postCanvas(w, h) {
  if (!post.canvas || post.canvas.width !== w || post.canvas.height !== h) {
    post.canvas = document.createElement("canvas");
    post.canvas.width = w;
    post.canvas.height = h;
  }
  return post.canvas;
}

// Gaya LEGO: setiap sel diganti satu bata dengan tonjolan (stud) dan bayangan bawah.
function drawLego(ctx, src, cell) {
  const cols = Math.floor(W / cell);
  const rows = Math.floor(H / cell);
  if (!post.small || post.small.width !== cols || post.small.height !== rows) {
    post.small = document.createElement("canvas");
    post.small.width = cols;
    post.small.height = rows;
  }
  const sc = post.small.getContext("2d", { willReadFrequently: true });
  sc.imageSmoothingEnabled = true;
  sc.drawImage(src, 0, 0, cols, rows);
  const px = sc.getImageData(0, 0, cols, rows).data;
  ctx.save();
  ctx.fillStyle = "#15131c";
  ctx.fillRect(0, 0, W, H);
  const r = cell * 0.42;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4;
      const R = px[i], G = px[i + 1], B = px[i + 2];
      const bx = x * cell + 1.5, by = y * cell + 1.5, bw = cell - 3, bh = cell - 3;
      ctx.fillStyle = `rgb(${R * 0.62 | 0},${G * 0.62 | 0},${B * 0.62 | 0})`;
      ctx.fillRect(bx, by + bh * 0.82, bw, bh * 0.18);
      ctx.fillStyle = `rgb(${R},${G},${B})`;
      ctx.fillRect(bx, by, bw, bh * 0.84);
      ctx.fillStyle = `rgba(255,255,255,0.22)`;
      ctx.fillRect(bx, by, bw, 2);
      ctx.beginPath();
      ctx.arc(x * cell + cell / 2, y * cell + cell * 0.36, r * 0.55, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${Math.min(255, R * 1.08 + 12) | 0},${Math.min(255, G * 1.08 + 12) | 0},${Math.min(255, B * 1.08 + 12) | 0})`;
      ctx.fill();
    }
  }
  ctx.restore();
}

export function drawFrame(ctx, tl, t, styleId = "flat") {
  drawFrameBase(ctx, tl, t, styleId);
  // Fade-out 0,6 detik di akhir supaya video tidak berhenti mendadak.
  const fade = clamp((t - (tl.duration - 0.6)) / 0.6, 0, 1);
  if (fade > 0) {
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
}

function drawFrameBase(ctx, tl, t, styleId = "flat") {
  const st = styleOf(styleId);
  if (!st.post) return drawFrameRaw(ctx, tl, t, styleId);
  const src = postCanvas(W, H);
  const sctx = src.getContext("2d");
  drawFrameRaw(sctx, tl, t, styleId);
  if (st.post === "pixel") {
    // Turunkan resolusi lalu perbesar tanpa penghalusan: hasilnya blok-blok pixel.
    const f = st.pixel || 8;
    const sw = Math.round(W / f);
    const sh = Math.round(H / f);
    if (!post.small || post.small.width !== sw || post.small.height !== sh) {
      post.small = document.createElement("canvas");
      post.small.width = sw;
      post.small.height = sh;
    }
    const small = post.small.getContext("2d");
    small.imageSmoothingEnabled = true;
    small.drawImage(src, 0, 0, sw, sh);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(post.small, 0, 0, sw, sh, 0, 0, W, H);
    ctx.restore();
    return;
  }
  if (st.post === "lego") {
    drawLego(ctx, src, st.cell || 24);
    return;
  }
  if (st.post === "3d") {
    // Pencahayaan lembut: sorotan dari kiri atas, bayangan di tepi bawah. Bukan model 3D sungguhan.
    ctx.save();
    ctx.filter = "contrast(1.08) saturate(1.15)";
    ctx.drawImage(src, 0, 0);
    ctx.filter = "none";
    const hi = ctx.createRadialGradient(W * 0.28, H * 0.22, 40, W * 0.28, H * 0.22, H * 0.7);
    hi.addColorStop(0, "rgba(255,255,255,0.22)");
    hi.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = hi;
    ctx.fillRect(0, 0, W, H);
    const sh = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.85);
    sh.addColorStop(0, "rgba(0,0,0,0)");
    sh.addColorStop(1, "rgba(0,0,0,0.38)");
    ctx.fillStyle = sh;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    return;
  }
  // Komik: warna lebih tegas, lalu pola titik halftone di atasnya.
  ctx.save();
  ctx.filter = "contrast(1.18) saturate(1.35)";
  ctx.drawImage(src, 0, 0);
  ctx.filter = "none";
  if (!post.dots) {
    const d = document.createElement("canvas");
    d.width = 14;
    d.height = 14;
    const dc = d.getContext("2d");
    dc.fillStyle = "rgba(0,0,0,0.22)";
    dc.beginPath();
    dc.arc(7, 7, 3.2, 0, Math.PI * 2);
    dc.fill();
    post.dots = ctx.createPattern(d, "repeat");
  }
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = post.dots;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function drawFrameRaw(ctx, tl, t, styleId = "flat") {
  const kit = kitFor(ctx, styleId);
  const i = sceneAt(tl, t);
  const sc = tl.scenes[i];
  const next = tl.scenes[i + 1];
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  const toEnd = sc.end - t;
  if (next && toEnd < TRANS) {
    const p = ease(1 - toEnd / TRANS);
    ctx.save();
    ctx.translate(-p * W * 0.3, 0);
    drawScene(ctx, kit, sc, t - sc.start, i);
    ctx.fillStyle = `rgba(0,0,0,${p * 0.35})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    ctx.save();
    ctx.translate((1 - p) * W, 0);
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    drawScene(ctx, kit, next, 0, i + 1);
    ctx.restore();
  } else drawScene(ctx, kit, sc, t - sc.start, i);
  // teks selalu di atas
  const showNext = next && toEnd < TRANS * 0.5;
  const cur = showNext ? next : sc;
  const local = showNext ? 0.2 : t - sc.start;
  drawTitle(ctx, kit, cur.title, local);
  const chunks = chunkTimes(cur, cur.dur);
  const ch = chunks.find((c) => local < c.end) || chunks[chunks.length - 1];
  if (ch) drawCaption(ctx, kit, ch, local - ch.start);
  ctx.restore();
}

export function makeTimeline(scenes, voiceSec = 0) {
  return buildTimeline(scenes, voiceSec);
}

export function preloadFonts() {
  try {
    return Promise.all([document.fonts.load(`800 60px "Bricolage Grotesque"`), document.fonts.load(`700 40px "Bricolage Grotesque"`)]).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

// ---------------------------------------------------------------------------
// Pemutar pratinjau (dengan suara dan musik opsional)
// ---------------------------------------------------------------------------
export class Player {
  constructor(canvas) {
    this.canvas = canvas;
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext("2d");
    this.tl = null;
    this.style = "flat";
    this.t = 0;
    this.playing = false;
    this.voiceEl = null;
    this.musicEl = null;
    this.musicVol = 0.15;
    this.onTick = null;
    this._raf = 0;
  }
  setup(tl, style, voiceUrl, musicUrl, musicVol) {
    this.tl = tl;
    this.style = style;
    this.musicVol = musicVol ?? 0.15;
    this.stop();
    const mk = (url, loop) => {
      if (!url) return null;
      const a = new Audio(url);
      a.loop = loop;
      return a;
    };
    this.voiceEl = mk(voiceUrl, false);
    this.musicEl = mk(musicUrl, true);
    if (this.musicEl) this.musicEl.volume = clamp(this.musicVol, 0, 1);
    this.seek(Math.min(this.t, tl.duration - 0.01));
  }
  draw() {
    if (this.tl?.scenes.length) drawFrame(this.ctx, this.tl, clamp(this.t, 0, this.tl.duration - 0.001), this.style);
    this.onTick?.(this.t, this.playing);
  }
  seek(t) {
    this.t = clamp(t, 0, this.tl?.duration || 0);
    for (const a of [this.voiceEl, this.musicEl]) if (a) a.currentTime = a === this.musicEl ? this.t % (a.duration || 1e9) : this.t;
    this.draw();
  }
  play() {
    if (!this.tl || this.playing) return;
    if (this.t >= this.tl.duration - 0.05) this.seek(0);
    this.playing = true;
    this.voiceEl?.play().catch(() => {});
    this.musicEl?.play().catch(() => {});
    let last = performance.now();
    const loop = (now) => {
      if (!this.playing) return;
      this.t += (now - last) / 1000;
      last = now;
      if (this.t >= this.tl.duration) {
        this.t = this.tl.duration;
        this.pause();
        this.draw();
        return;
      }
      this.draw();
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }
  pause() {
    this.playing = false;
    cancelAnimationFrame(this._raf);
    this.voiceEl?.pause();
    this.musicEl?.pause();
    this.onTick?.(this.t, false);
  }
  stop() {
    this.pause();
  }
  destroy() {
    this.stop();
    this.voiceEl = this.musicEl = null;
  }
}

// ---------------------------------------------------------------------------
// Ekspor video (rekam canvas + audio secara real-time)
// ---------------------------------------------------------------------------
// Hanya MP4 yang pasti H.264/AAC yang dipakai (diterima Instagram/TikTok). Selain itu jatuh ke WebM.
const MIME_TRIES = [
  ["video/mp4;codecs=avc1.640028,mp4a.40.2", "mp4"],
  ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "mp4"],
  ["video/webm;codecs=vp9,opus", "webm"],
  ["video/webm;codecs=vp8,opus", "webm"],
  ["video/webm", "webm"],
];

export function pickMime() {
  if (typeof MediaRecorder === "undefined") return null;
  for (const [m, ext] of MIME_TRIES) if (MediaRecorder.isTypeSupported(m)) return { mime: m, ext };
  return null;
}

export const canExport = () => typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement !== "undefined" && "captureStream" in HTMLCanvasElement.prototype;

async function decode(ac, file) {
  const buf = await file.arrayBuffer();
  return ac.decodeAudioData(buf);
}

// Durasi file audio (detik), atau 0 bila tidak bisa dibaca.
export async function audioDuration(file) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ac = new Ctx();
    const b = await decode(ac, file);
    ac.close();
    return b.duration;
  } catch {
    return 0;
  }
}

export async function exportVideo(tl, styleId, { voice, music, musicVol = 0.15, onProgress, signal, fps = 30, bitrate = 6_000_000 } = {}) {
  const fmt = pickMime();
  if (!fmt) throw new Error("Browser ini tidak mendukung perekaman video. Pakai Chrome atau Edge versi terbaru di komputer.");
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  await preloadFonts();
  drawFrame(ctx, tl, 0, styleId);

  const stream = canvas.captureStream(fps);
  let ac = null;
  let sources = [];
  if (voice || music) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    ac = new Ctx();
    const dest = ac.createMediaStreamDestination();
    if (voice) {
      const s = ac.createBufferSource();
      s.buffer = await decode(ac, voice);
      s.connect(dest);
      sources.push(s);
    }
    if (music) {
      const s = ac.createBufferSource();
      s.buffer = await decode(ac, music);
      s.loop = true;
      const g = ac.createGain();
      g.gain.value = clamp(musicVol, 0, 1);
      g.gain.setValueAtTime(clamp(musicVol, 0, 1), Math.max(0, tl.duration - 1.2));
      g.gain.linearRampToValueAtTime(0, tl.duration);
      s.connect(g).connect(dest);
      sources.push(s);
    }
    dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
  }
  const rec = new MediaRecorder(stream, { mimeType: fmt.mime, videoBitsPerSecond: bitrate, audioBitsPerSecond: 128000 });
  const parts = [];
  rec.ondataavailable = (e) => e.data?.size && parts.push(e.data);
  const done = new Promise((res, rej) => {
    rec.onstop = res;
    rec.onerror = (e) => rej(e.error || new Error("Perekaman gagal."));
  });
  // Audio dan video harus mulai di waktu yang sama. Pastikan AudioContext sudah "running"
  // (kalau masih suspended, jam audio belum jalan dan suara terlambat atau "tersangkut").
  if (ac) {
    if (ac.state !== "running") await ac.resume();
    if (ac.state !== "running") await new Promise((r) => setTimeout(r, 80));
  }
  const LEAD = 0.12; // jeda kecil agar buffer audio dan perekam siap sebelum frame pertama
  rec.start(500);
  const startAt = ac ? ac.currentTime + LEAD : 0;
  sources.forEach((s) => s.start(startAt));
  const t0 = performance.now() + LEAD * 1000;
  await new Promise((resolve, reject) => {
    const loop = (now) => {
      if (signal?.aborted) return reject(new DOMException("Dibatalkan", "AbortError"));
      const t = Math.max(0, (now - t0) / 1000);
      if (t >= tl.duration) {
        drawFrame(ctx, tl, tl.duration - 0.001, styleId);
        return resolve();
      }
      drawFrame(ctx, tl, t, styleId);
      onProgress?.(t / tl.duration, t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }).catch((err) => {
    try { rec.stop(); } catch { /* sudah berhenti */ }
    sources.forEach((s) => { try { s.stop(); } catch { /* belum mulai */ } });
    ac?.close();
    throw err;
  });
  await new Promise((r) => setTimeout(r, 250));
  rec.stop();
  await done;
  sources.forEach((s) => { try { s.stop(); } catch { /* sudah berhenti */ } });
  ac?.close();
  stream.getTracks().forEach((tr) => tr.stop());
  const blob = new Blob(parts, { type: fmt.mime.split(";")[0] });
  onProgress?.(1, tl.duration);
  return { blob, ext: fmt.ext, mime: blob.type, duration: tl.duration };
}
