// Khatam-V emulator core. Grew out of chipper (github.com/hexa3/chipper).
//
// Follows the Verilog in ../src closely enough to run real flash images:
//   cpu.v    RV32E + Zmmul, cycle counts per state (FETCH/RS1/RS2/EXEC/MEM/WB/MUL/FIX)
//   qspi.v   1-bit SPI timing, including the "keep CS low and stream" fetch trick
//
// Everything is counted in 25 MHz clocks. One frame = 800 x 525 = 420000 clocks.
'use strict';

const KV = (() => {

const CLOCK_HZ = 25000000;
const LINE_CLKS = 800, LINES = 525, FRAME_CLKS = LINE_CLKS * LINES;
const VIS_W = 640, VIS_H = 480;

class Khatam {
  constructor() {
    this.flash = new Uint8Array(0);
    this.ram = new Uint8Array(8 << 20);   // APS6404, 8 MB
    this.buttons = 0;
    this.reset();
  }

  load(bytes) { this.flash = new Uint8Array(bytes); this.reset(); }

  reset() {
    this.ram.fill(0);
    this.regs = new Int32Array(16);
    this.pc = 0;
    this.cycles = 0;
    this.instret = 0;
    // qspi.v streaming state
    this.cont = false; this.contAddr = 0;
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
      case 0xD0: return this.buttons & 0xFF;
      default: return 0;
    }
  }

  ioWrite(a, v, t) {
    // no gpu or audio yet, writes to I/O are ignored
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

  // run until the end of the current frame
  runFrame() {
    const end = (Math.floor(this.cycles / FRAME_CLKS) + 1) * FRAME_CLKS;
    while (this.cycles < end) this.step();
    return end;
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
