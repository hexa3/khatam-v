// node web/test.js : the same program and checks as test/test.py, on the emulator
'use strict';
const { Khatam } = require('./khatam.js');

const PROGRAM = [
  0x01000537, 0x123455B7, 0x67858593, 0x00B52023, 0x00700613, 0x00600693,
  0x02D60733, 0x00E52223, 0x00000613, 0x00A00693, 0x00D60633, 0xFFF68693,
  0xFE069CE3, 0x00C52423, 0x00052703, 0x01075713, 0x00E51623, 0x020007B7,
  0x0D07A283, 0x00550723, 0x0000006F,
];
const BUTTONS = 0xA5;

const flash = new Uint8Array(256);
PROGRAM.forEach((w, i) => new DataView(flash.buffer).setUint32(i * 4, w >>> 0, true));

const k = new Khatam();
k.load(flash);
k.buttons = BUTTONS;
for (let i = 0; i < 200 && k.pc !== 0x50; i++) k.step();

const ram = k.ram, word = a => ram[a] | ram[a + 1] << 8 | ram[a + 2] << 16 | ram[a + 3] << 24;
const checks = [
  ['lui/addi/sw', word(0) >>> 0, 0x12345678],
  ['mul', word(4), 42],
  ['loop', word(8), 55],
  ['lw/srli/sh', ram[12] | ram[13] << 8, 0x1234],
  ['buttons', ram[14], BUTTONS],
];
let ok = true;
for (const [name, got, want] of checks) {
  const pass = got === want;
  ok = ok && pass;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}: ${got.toString(16)} (want ${want.toString(16)})`);
}
console.log(`${k.instret} instructions, ${k.cycles} clocks, CPI ${(k.cycles / k.instret).toFixed(1)}`);
process.exit(ok ? 0 : 1);
