// Khatam-V emulator core. Grew out of chipper (github.com/hexa3/chipper).
//
// Follows the Verilog in ../src closely enough to run real flash images:
//   cpu.v    RV32E + Zmmul, cycle counts per state (FETCH/RS1/RS2/EXEC/MEM/WB/MUL/FIX)
//   qspi.v   1-bit SPI timing, including the "keep CS low and stream" fetch trick
//   gpu.v    the khatam patterns, shape + bitmap sprites and collisions, raced
//            against the beam: pixels are drawn up to the clock of every I/O write
//   audio.v  2 square voices + LFSR noise, mixed like the PWM pin would be
//
// Everything is counted in 25 MHz clocks. One frame = 800 x 525 = 420000 clocks.
'use strict';

const KV = (() => {

const CLOCK_HZ = 25000000;
const LINE_CLKS = 800, LINES = 525, FRAME_CLKS = LINE_CLKS * LINES;
const VIS_W = 640, VIS_H = 480;

// 2-bit DAC levels for the TinyVGA pmod, RRGGBB -> 0xAABBGGRR (ImageData order)
const PALETTE32 = new Uint32Array(64);
for (let c = 0; c < 64; c++) {
  const lv = v => v * 85;
  PALETTE32[c] = 0xFF000000 | (lv(c & 3) << 16) | (lv((c >> 2) & 3) << 8) | lv((c >> 4) & 3);
}

const diag = rr => rr + (rr >> 1) - (rr >> 3);              // 1.375 * rr, 6 bit
const star = (a, b, s, rr) => (a <= rr && b <= rr) || s <= diag(rr);
const octagon = (a, b, s, rr) => a <= rr && b <= rr && s <= diag(rr);

const BG = 0, FILL = 1, FILL2 = 2, LINE = 3, ACCENT = 4;

class Khatam {
  constructor() {
    this.flash = new Uint8Array(0);
    this.ram = new Uint8Array(8 << 20);   // APS6404, 8 MB
    this.pixels = new Uint32Array(VIS_W * VIS_H);
    this.onFrame = null;                  // called with pixels at the end of every frame
    this.buttons = 0;
    this.audioEvents = [];
    this.reset();
  }

  load(bytes) { this.flash = new Uint8Array(bytes); this.reset(); }

  reset() {
    this.ram.fill(0);
    this.regs = new Int32Array(16);
    this.pc = 0;
    this.cycles = 0;
    this.drawn = 0;        // every pixel with clock < drawn has been rendered
    this.instret = 0;
    // qspi.v streaming state
    this.cont = false; this.contAddr = 0;
    // gpu.v registers, reset values
    this.pattern = 0; this.cellsize = 0; this.breathe = 1; this.patternOn = 1;
    this.radius = 20; this.scrollX = 0; this.scrollY = 0;
    this.pal = [0b111111, 0b000111, 0b000010, 0b000001, 0b001001];
    this.shapes = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, size: 0, shape: 0, on: 0, col: 0 }));
    this.bitmaps = [0, 1].map(() => ({ x: 0, y: 0, scale: 0, on: 0, col: 0, lo: 0, hi: 0 }));
    this.collide = 0;
    this.audioEvents.length = 0;
    this.audio = { cycle: 0, p: [0, 0, 0], cnt: [0, 0, 0], sq0: 0, sq1: 0, lfsr: 1, vol: 0, sampleAcc: 0, sampleN: 0, nextSample: 0, dc: 0 };
    this.pixels.fill(0xFF000000);
  }

  // ---------------- memory ----------------
  // bytes come back starting at addr, little endian (qspi.v), so misaligned works
  readMem(addr, n) {
    let v = 0;
    if (addr & 0x1000000) {
      for (let i = 0; i < n; i++) v |= this.ram[(addr + i) & 0x7FFFFF] << (8 * i);
    } else {
      const f = this.flash;
      for (let i = 0; i < n; i++) {
        const a = (addr + i) & 0xFFFFFF;
        v |= (a < f.length ? f[a] : 0xFF) << (8 * i);
      }
    }
    return v;
  }

  writeMem(addr, n, val) {
    if (!(addr & 0x1000000)) return;   // flash ignores 0x02 without a write enable
    for (let i = 0; i < n; i++) this.ram[(addr + i) & 0x7FFFFF] = (val >>> (8 * i)) & 0xFF;
  }

  // clocks a qspi.v transaction takes, from req going high to the clock the CPU sees done
  spiClocks(ram, we, addr, n) {
    addr &= 0xFFFFFF;
    let c;
    if (!ram && !we && this.cont && addr === this.contAddr) {
      c = 1 + 16 * n + 1;                     // IDLE -> DATA, just keep clocking
    } else {
      c = this.cont ? 2 : 0;                  // CLOSE: one clock with CS high
      this.cont = false;
      c += 1 + 64 + 16 * n + 1;               // command + 24 bit address, then data
    }
    if (!ram && !we) { this.cont = true; this.contAddr = (addr + n) & 0xFFFFFF; }
    return c;
  }

  // ---------------- I/O ----------------
  ioRead(off, t) {
    switch (off & 0xFF) {
      case 0xC0: return Math.floor(t / FRAME_CLKS) & 0xFFFF;
      case 0xC4: { const v = Math.floor(t / LINE_CLKS) % LINES; return (v >= VIS_H ? 0x10000 : 0) | v; }
      case 0xC8: this.renderTo(t); return this.collide;
      case 0xD0: return this.buttons & 0xFF;
      default: return 0;
    }
  }

  ioWrite(a, v, t) {
    a &= 0xFF;
    if ((a >> 4) === 0xE) { this.audioEvents.push(t, a & 0xC, v); return; }
    if ((a >> 5) === 7) return;
    this.renderTo(t + 1);   // io_wr_q: the gpu sees the write a clock later
    switch (a) {
      case 0x00: this.pattern = v & 3; this.cellsize = (v >> 2) & 3; this.breathe = (v >> 4) & 1; this.patternOn = (v >> 5) & 1; return;
      case 0x04: this.radius = v & 31; return;
      case 0x08: this.scrollX = v & 0x3FF; return;
      case 0x0C: this.scrollY = v & 0x3FF; return;
      case 0x10: case 0x14: case 0x18: case 0x1C: case 0x20: this.pal[(a - 0x10) >> 2] = v & 63; return;
      case 0xC8: this.collide = 0; return;
    }
    if ((a >> 6) === 1) {
      const s = this.shapes[(a >> 4) & 3];
      switch ((a >> 2) & 3) {
        case 0: s.x = v & 0x3FF; break;
        case 1: s.y = v & 0x3FF; break;
        case 2: s.size = v & 31; s.shape = (v >> 5) & 3; s.on = (v >> 7) & 1; s.col = (v >> 8) & 63; break;
      }
    } else if ((a >> 6) === 2) {
      const b = this.bitmaps[(a >> 5) & 1];
      switch ((a >> 2) & 7) {
        case 0: b.x = v & 0x3FF; break;
        case 1: b.y = v & 0x3FF; break;
        case 2: b.scale = v & 3; b.on = (v >> 7) & 1; b.col = (v >> 8) & 63; break;
        case 3: b.lo = v >>> 0; break;
        case 4: b.hi = v >>> 0; break;
      }
    }
  }

  // ---------------- CPU ----------------
  // one instruction, FETCH to FETCH. returns nothing, advances this.cycles
  step() {
    const R = this.regs;
    const pc = this.pc;
    let t = this.cycles + this.spiClocks(false, false, pc, 4);   // FETCH
    const ir = this.readMem(pc, 4);
    t += 3;                                                      // RS1, RS2, EXEC

    const op = ir & 0x7F, rd = (ir >> 7) & 15, f3 = (ir >> 12) & 7;
    const a = R[(ir >> 15) & 15], b = R[(ir >> 20) & 15];
    const immI = ir >> 20;
    let next = (pc + 4) & 0x3FFFFFF, res = 0, wb = true;

    switch (op) {
      case 0x37: res = ir & 0xFFFFF000; break;                                  // LUI
      case 0x17: res = (pc + (ir & 0xFFFFF000)) & 0x3FFFFFF; break;             // AUIPC
      case 0x6F: {                                                              // JAL
        const imm = ((ir >> 11) & 0xFFF00000) | (ir & 0xFF000) | ((ir >> 9) & 0x800) | ((ir >> 20) & 0x7FE);
        res = next; next = (pc + imm) & 0x3FFFFFF; break;
      }
      case 0x67: res = next; next = ((a + immI) & 0x3FFFFFF) & ~1; break;      // JALR
      case 0x63: {                                                              // BRANCH
        wb = false;
        let take;
        switch (f3) {
          case 0: take = a === b; break;
          case 1: take = a !== b; break;
          case 4: take = a < b; break;
          case 5: take = a >= b; break;
          case 6: take = (a >>> 0) < (b >>> 0); break;
          case 7: take = (a >>> 0) >= (b >>> 0); break;
          default: take = false;
        }
        if (take) {
          const imm = ((ir >> 19) & 0xFFFFF000) | ((ir << 4) & 0x800) | ((ir >> 20) & 0x7E0) | ((ir >> 7) & 0x1E);
          next = (pc + imm) & 0x3FFFFFF;
        }
        break;
      }
      case 0x03: {                                                              // LOAD
        const addr = (a + immI) & 0x3FFFFFF;
        const n = (f3 & 2) ? 4 : (f3 & 1) ? 2 : 1;
        let v;
        if (addr & 0x2000000) { v = this.ioRead(addr, t + 1); t += 2; }
        else { t += this.spiClocks(!!(addr & 0x1000000), false, addr, n); v = this.readMem(addr, n); }
        switch (f3) {
          case 0: res = (v << 24) >> 24; break;
          case 1: res = (v << 16) >> 16; break;
          case 4: res = v & 0xFF; break;
          case 5: res = v & 0xFFFF; break;
          default: res = v | 0;
        }
        break;
      }
      case 0x23: {                                                              // STORE
        wb = false;
        const imm = ((ir >> 20) & ~31) | ((ir >> 7) & 31);
        const addr = (a + imm) & 0x3FFFFFF;
        const n = (f3 & 2) ? 4 : (f3 & 1) ? 2 : 1;
        if (addr & 0x2000000) { this.ioWrite(addr, b, t + 1); t += 2; }   // whole rs2 goes to the I/O
        else { t += this.spiClocks(!!(addr & 0x1000000), true, addr, n); this.writeMem(addr, n, b); }
        break;
      }
      case 0x13: case 0x33: {                                                   // OP-IMM, OP
        const reg = op === 0x33;
        if (reg && (ir >>> 25) === 1) {                                         // Zmmul
          t += 32 + ((f3 & 3) ? 3 : 0);
          res = mul(a, b, f3 & 3);
          break;
        }
        const y = reg ? b : immI, sh = y & 31;
        switch (f3) {
          case 0: res = (reg && (ir & 0x40000000)) ? a - y : a + y; break;
          case 1: res = a << sh; break;
          case 2: res = a < y ? 1 : 0; break;
          case 3: res = (a >>> 0) < (y >>> 0) ? 1 : 0; break;
          case 4: res = a ^ y; break;
          case 5: res = (ir & 0x40000000) ? a >> sh : a >>> sh; break;
          case 6: res = a | y; break;
          default: res = a & y;
        }
        break;
      }
      default: wb = false;                                                      // FENCE, ECALL, CSR: nothing
    }

    if (wb) { t += 1; if (rd) R[rd] = res; }                                    // WB
    this.pc = next;
    this.cycles = t;
    this.instret++;
  }

  // run until the end of the current frame (and draw it)
  runFrame() {
    const end = (Math.floor(this.cycles / FRAME_CLKS) + 1) * FRAME_CLKS;
    while (this.cycles < end) this.step();
    this.renderTo(end);
    return end;
  }

  // ---------------- GPU ----------------
  renderTo(t) {
    while (this.drawn < t) {
      const frameStart = Math.floor(this.drawn / FRAME_CLKS) * FRAME_CLKS;
      const inFrame = this.drawn - frameStart;
      const v = Math.floor(inFrame / LINE_CLKS);
      const h0 = inFrame % LINE_CLKS;
      const lineEnd = frameStart + (v + 1) * LINE_CLKS;
      const stop = Math.min(t, lineEnd);
      if (v < VIS_H && h0 < VIS_W) {
        const h1 = Math.min(VIS_W, h0 + (stop - this.drawn));
        this.renderSpan(v, h0, h1, Math.floor(frameStart / FRAME_CLKS) & 0xFFFF);
      }
      this.drawn = stop;
      if (stop === frameStart + FRAME_CLKS && this.onFrame) this.onFrame(this.pixels);
    }
  }

  renderSpan(vc, h0, h1, frame) {
    const pal = this.pal, out = this.pixels;
    // per-frame values from gpu.v
    const tri = (frame & 0x80) ? (~frame & 0x7F) : (frame & 0x7F);
    const r = this.breathe ? 16 + (tri >> 4) : this.radius;
    const r3 = (r - 3) & 31, rs = ((r >> 2) + 3) & 31;
    const ro = r > 23 ? 31 : r + 8, ro3 = (ro - 3) & 31;
    const rb = (r - 6) & 31, rb3 = (rb - 3) & 31;
    const dd = r + 9;
    const f63 = (frame >> 3) & 15, f65 = (frame >> 5) & 3;
    const pattern = this.pattern, patOn = this.patternOn, cs = this.cellsize;

    const y = (vc + this.scrollY) & 0x3FF;
    let py, cy;
    if (cs === 1) { py = (y << 1) & 63; cy = (y >> 5) & 3; }
    else if (cs === 2) { py = (y >> 1) & 63; cy = (y >> 7) & 3; }
    else { py = y & 63; cy = (y >> 6) & 3; }
    const ay = (py & 32) ? (py & 31) : (~py & 31), by_ = ~ay & 31;

    // sprites that touch this line
    const shapes = [], bms = [];
    for (let i = 0; i < 4; i++) {
      const s = this.shapes[i];
      if (!s.on) continue;
      const dy = vc - s.y;
      const ady = dy < 0 ? (~dy & 0x3FF) : dy;
      if (ady > 31) continue;
      shapes.push(i);
    }
    for (let i = 0; i < 2; i++) {
      const b = this.bitmaps[i];
      if (!b.on) continue;
      const dy = vc - b.y;
      if (dy < 0) continue;
      const row = (dy & 0x3FF) >> b.scale;
      if (row > 7) continue;
      bms.push([i, ((row < 4 ? b.lo >>> (8 * row) : b.hi >>> (8 * (row - 4))) & 0xFF)]);
    }

    let collide = this.collide;
    const base = vc * VIS_W;
    for (let h = h0; h < h1; h++) {
      // ---- background ----
      const x = (h + this.scrollX) & 0x3FF;
      let px, cx;
      if (cs === 1) { px = (x << 1) & 63; cx = (x >> 5) & 3; }
      else if (cs === 2) { px = (x >> 1) & 63; cx = (x >> 7) & 3; }
      else { px = x & 63; cx = (x >> 6) & 3; }
      const ax = (px & 32) ? (px & 31) : (~px & 31);
      const sa = ax + ay;

      let kind = BG, onB = 0;
      if (pattern === 0) {
        const inStar = star(ax, ay, sa, r);
        if (inStar && !star(ax, ay, sa, r3)) kind = LINE;
        else if (octagon(ax, ay, sa, rs)) kind = ACCENT;
        else if (inStar) kind = FILL;
      } else if (pattern === 1) {
        const inOct = octagon(ax, ay, sa, ro);
        if (inOct && !octagon(ax, ay, sa, ro3)) kind = LINE;
        else if (star(ax, ay, sa, rs)) kind = ACCENT;
        else if (inOct) kind = FILL;
      } else if (pattern === 2) {
        const bx_ = ~ax & 31, sb = bx_ + by_;
        const inStar = star(ax, ay, sa, r), lineStar = inStar && !star(ax, ay, sa, r3);
        const inStarB = star(bx_, by_, sb, rb), lineStarB = inStarB && !star(bx_, by_, sb, rb3);
        if (lineStar && lineStarB) kind = ((px ^ py) & 32) ? LINE : ACCENT;
        else if (lineStar) kind = LINE;
        else if (lineStarB) kind = ACCENT;
        else if (inStar && inStarB) kind = FILL2;
        else if (inStar) kind = FILL;
        else if (inStarB) { kind = FILL; onB = 1; }
      } else {
        const inDia = sa <= dd;
        if (inDia && sa > dd - 3) kind = LINE;
        else if (sa <= rs) kind = ACCENT;
        else if (inDia) kind = ((sa + f63) & 4) ? FILL : FILL2;
      }

      let color;
      if (!patOn) color = pal[0];
      else {
        const cx2 = onB ? (cx + (px >> 5)) & 3 : cx, cy2 = onB ? (cy + (py >> 5)) & 3 : cy;
        const band = (cx2 + cy2 - f65) & 2;
        switch (kind) {
          case FILL: color = band ? pal[2] : pal[1]; break;
          case FILL2: color = band ? pal[1] : pal[2]; break;
          case LINE: color = pal[3]; break;
          case ACCENT: color = pal[4]; break;
          default: color = pal[0];
        }
      }

      // ---- sprites, front to back: bitmap 0, bitmap 1, shape 0..3 ----
      let here = 0, spriteCol = -1;
      for (let k = 0; k < shapes.length; k++) {
        const i = shapes[k], s = this.shapes[i];
        if (inShape(h, vc, s)) { here |= 1 << i; }
      }
      for (let k = 3; k >= 0; k--) if (here & (1 << k)) spriteCol = this.shapes[k].col;
      for (let k = bms.length - 1; k >= 0; k--) {
        const [i, bits] = bms[k], b = this.bitmaps[i];
        const dx = h - b.x;
        if (dx < 0) continue;
        const col = (dx & 0x3FF) >> b.scale;
        if (col > 7 || !((bits >> (7 - col)) & 1)) continue;
        here |= 16 << i;
      }
      if (here & 16) spriteCol = this.bitmaps[0].col;
      else if (here & 32) spriteCol = this.bitmaps[1].col;

      if (here) {
        if (patOn && kind === LINE) collide |= here;
        if (here & (here - 1)) collide |= here << 6;
        color = spriteCol;
      }
      out[base + h] = PALETTE32[color];
    }
    this.collide = collide;
  }

  // ---------------- audio ----------------
  // fill `out` with samples up to clock `t`. clocksPerSample = CLOCK_HZ / sampleRate
  renderAudio(t, clocksPerSample, out) {
    const A = this.audio, ev = this.audioEvents;
    let n = 0, e = 0;
    // pre == 0 every 64 clocks starting at reset
    let c = Math.ceil(A.cycle / 64) * 64;
    for (; c < t; c += 64) {
      while (e < ev.length && ev[e] <= c) {
        const reg = ev[e + 1], v = ev[e + 2];
        if (reg === 0xC) A.vol = v & 0xFFF; else A.p[reg >> 2] = v & 0xFFF;
        e += 3;
      }
      if (A.cnt[0] === 0) { A.cnt[0] = A.p[0]; if (A.p[0]) A.sq0 ^= 1; } else A.cnt[0]--;
      if (A.cnt[1] === 0) { A.cnt[1] = A.p[1]; if (A.p[1]) A.sq1 ^= 1; } else A.cnt[1]--;
      if (A.cnt[2] === 0) { A.cnt[2] = A.p[2]; A.lfsr = (((A.lfsr ^ (A.lfsr >> 1)) & 1) << 14) | (A.lfsr >> 1); }
      else A.cnt[2]--;
      const mix = (A.sq0 ? A.vol & 15 : 0) + (A.sq1 ? (A.vol >> 4) & 15 : 0) + ((A.lfsr & 1) ? (A.vol >> 8) & 15 : 0);
      A.sampleAcc += mix; A.sampleN++;
      if (c >= A.nextSample) {
        A.nextSample += clocksPerSample;
        const level = A.sampleAcc / A.sampleN / 64;   // what the RC filter on the pin sees
        A.sampleAcc = 0; A.sampleN = 0;
        A.dc += (level - A.dc) * 0.002;               // the coupling cap
        if (n < out.length) out[n++] = (level - A.dc) * 1.6;
      }
    }
    // anything left over (writes after the last tick) waits for the next call
    while (e < ev.length && ev[e] <= c) {
      const reg = ev[e + 1], v = ev[e + 2];
      if (reg === 0xC) A.vol = v & 0xFFF; else A.p[reg >> 2] = v & 0xFFF;
      e += 3;
    }
    ev.splice(0, e);
    A.cycle = c;
    return n;
  }
}

function inShape(h, v, s) {
  const dx = h - s.x, dy = v - s.y;
  const adx = dx < 0 ? (~dx & 0x3FF) : dx, ady = dy < 0 ? (~dy & 0x3FF) : dy;
  if (adx > 31 || ady > 31) return false;
  const sz = s.size, sum = adx + ady;
  switch (s.shape) {
    case 0: return adx <= sz && ady <= sz;
    case 1: return sum <= sz;
    case 2: { const q = (sz - (sz >> 2) - (sz >> 4)) & 31; return (adx <= q && ady <= q) || sum <= sz; }
    default: return adx <= sz && ady <= sz && sum <= diag(sz);
  }
}

// MUL / MULH / MULHSU / MULHU (f3 & 3 = 0, 1, 2, 3)
function mul(a, b, kind) {
  if (kind === 0) return Math.imul(a, b);
  const A = kind === 3 ? BigInt(a >>> 0) : BigInt(a);
  const B = kind === 1 ? BigInt(b) : BigInt(b >>> 0);
  return Number(BigInt.asIntN(32, (A * B) >> 32n));
}

return { Khatam, CLOCK_HZ, FRAME_CLKS, LINE_CLKS, VIS_W, VIS_H };
})();

if (typeof module !== 'undefined') module.exports = KV;
