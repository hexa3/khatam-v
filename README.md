# khatam-v

**[▶ Play Starfall in your browser](https://hexa3.github.io/khatam-v/)** · [writeup](https://sheheryar.xyz/khatam-v/) · [3D chip viewer](https://gds-viewer.tinytapeout.com/?pdk=gf180mcuD&model=https%3A%2F%2Fraw.githubusercontent.com%2Fhexa3%2Fkhatam-v%2Fmain%2Fgds%2Fkhatam-v.oas) · [all my projects](https://sheheryar.xyz/projects)

writeup on my website: [sheheryar.xyz/khatam-v](https://sheheryar.xyz/khatam-v/)

a game console on one [tiny tapeout](https://tinytapeout.com/) chip. khatam is the 8 pointed star in islamic geometry, and the whole screen background is made of them

## Intro

So i made Khatam-V, a game console on one Tiny Tapeout chip. It’s a [RISC-V](https://riscv.org/) CPU that runs C straight from SPI flash. The gpu draws islamic star patterns and sprites on VGA with absolutely no framebuffer. Khatam-V also has a small sound chip, and it runs starfall, my game, on both an FPGA and in simulation.

The inspo for this project was my mosaic art that i used to do (and still sometimes do), along with some islamic art that ive been getting into lately. Khatam is the 8 pointed star in islamic geometry. And the screen background is made of them.

I’ll likely make some more games since the design allows for that to happen. But i just wanted my first one (and the reason this chip exists) to be smth that’s part of my culture.

Also it took me 2 weeks to go from VGA test stripes to a playable game :)

## FPGA

For the FPGA, its the same verilog with no changes. It runs on <a href="https://github.com/opilitethesmartdev">opilite</a>’s [icepi zero](https://github.com/cheyao/icepi-zero).

It uses a 25 MHz pixel clock plus a faster clock for HDMI. 2 block RAMs pretend to be the SPI flash and the PSRAM. There is a TMDS encoder that turns the VGA signals into HDMI, since the board doesnt have a VGA port.

the board has 2 buttons, left and right. Once you die (or if u wanna start a game), you press both at the same time and it restarts.

Theres audio on a header pin too (which ill test soon). The sims use the same fake SPI chips btw

<img src="images/starfall-icepi.gif" width="480" alt="starfall on the icepi zero over hdmi">

<img src="images/icepi-photo.jpg" width="800" alt="phone pic of my monitor, starfall running on the icepi zero">

## Features

It has a [RV32E](https://github.com/riscv/riscv-isa-manual) CPU with [Zmmul](https://github.com/riscv/riscv-isa-manual) (multiply), and it’s multi cycle. It doesn’t have a pipeline, and normal clang compiles C for it.

for the memory, the code lives in SPI flash and the RAM is SPI PSRAM, both on the QSPI Pmod. The CPU runs code straight from the flash, nothing gets copied first.

For the graphics, its 640x480 VGA at 60hz. Every pixel is calculated in 1 clock, with 4 different star patterns and 4 different shape sprites. There’s also 2 bitmap sprites and hardware collision detection.

The sound comes from 2 square wave voices and one noise voice, all mixed onto 1 PWM pin.

The game, [starfall](games/starfall.c), is around 200 lines of C. The project takes up 4x2 tiles on [GF180](https://gf180mcu-pdk.readthedocs.io/), runs at 25 MHz and passes all 12 TT prechecks.

## To be implemented

I need to fix the timing at the slow corner (slow transistors, 125C and low voltage). There it only makes around 18 MHz instead of 25. More on that in the ASIC section.

I also need faster fetching, either quad SPI or a small instruction cache. For now starfall runs without problems, but bigger games i code in the future would run into it pretty hard.

Also i need more games :)))

## CPU

So this is my CPU, in [cpu.v](src/cpu.v). RV32E has 15 registers instead of 31, and each register is 32 flip flops.

Theres no pipeline because an spi fetch takes 65 to 130 clocks, while decode + execute is only around 3-4 clocks. A pipeline would speed up the wrong part. Also a small state machine makes timing on slow gf180 a lot easier.

Theres 8 states. FETCH, RS1, RS2, EXEC, (MEM for loads/stores), (32x MUL + 3x FIX for multiplies), WB, back to FETCH. FETCH waits for the instruction. RS1 and RS2 read the source regs one at a time. RS2 also picks between a reg and the immediate, and inverts it for a subtract.

EXEC is one adder and one shifter, and the result goes into lo. WB writes lo into the register file 1 clock later. This is on purpose: only 1 flop ever drives the register writes, so the ALU path never has to reach all the write enables.

The register file takes up around one third of all the flops on the chip. WAYYY more than the whole GPU. There is only 1 read port, because a second one means another 15 way mux on a 32 bit operand. Not worth it when every fetch takes over 60 clocks anyway.

Sub is a + \~b + 1. Equal is when (a ^ \~b) is all 1s. For unsigned less than, a is smaller if there is no carry out (the subtract borrowed). For signed less than, if the signs are different, a is smaller if its the negative one. If the signs are the same, its just the unsigned answer.

The ripple carry adder takes half the clock at the slow corner. I tried a carry select adder but yosys merged it right back into a ripple.

The [kogge stone](https://en.wikipedia.org/wiki/Kogge%E2%80%93Stone_adder) adder (which is in [adder.v](src/adder.v)) works out all the carries in 5 steps, not 32. Each step looks d bits to the right, with d = 1,2,4,8,16. G means this bit makes a carry. P means this bit passes a carry on. The new g is g OR (p AND the g from d bits over). The new p is p AND the p from d bits over. After 5 rounds, g is the carry out of every bit.

there is also only one right shifter for all three shifts. For SRA it fills in copies of the sign bit. For a left shift, the bits get flipped around on the way in and flipped back on the way out, so a right shift does the job.

A full a\*b multiplier would be huge. So its shift and add instead. Hi + lo make one 64 bit shift register, and lo starts out holding the multiplier. Every clock, if bit 0 of lo is 1, a gets added into hi, then the whole thing shifts right. After 32 clocks thats the 64 bit answer, using the same adder.

Mulh and mulhsu start from the unsigned high word, then fix it up: subtract b if a is negative (mulh, mulhsu), and subtract a if b is negative (mulh only). So upto 2 extra subtracts.

<img src="images/wave_mul.png" width="800" alt="real mulhu from sim. rs2 = 0x0EA0EA0F (clang magic number for x % 560). 32 MUL steps, FIX0 to FIX2, WB. multiplier drains out bottom of lo, answer shifts in top. result 0x0067476D, same as Python">

*real mulhu from sim. rs2 = 0x0EA0EA0F (clang magic number for x % 560). 32 MUL steps, FIX0 to FIX2, WB. multiplier drains out bottom of lo, answer shifts in top. result 0x0067476D, same as Python*

<img src="images/cpi.png" width="800" alt="starfall on the whole chip in Icarus, 7993 instructions in 839729 clocks, CPI 105.1. 50% streamed (69 to 72 clocks), 48% after a jump (133 to 138 clocks), PSRAM 1.8%, multiply and flash loads 0.2% each">

*starfall on the whole chip in Icarus, 7993 instructions in 839729 clocks, CPI 105.1. 50% streamed (69 to 72 clocks), 48% after a jump (133 to 138 clocks), PSRAM 1.8%, multiply and flash loads 0.2% each*

## Memory over 4 wires

All the code plus the RAM go through these 4 wires. [qspi.v](src/qspi.v) decides how fast the console is.

Its 1 bit SPI in mode zero. SCK is half the clock. The flash and the PSRAM use the same commands, 0x03 read and 0x02 write, so its one state machine for both.

A transaction is an 8 bit command, a 24 bit address, and then the data. MSB first, and the bytes come in address order. IO2 and IO3 are held high (flash write protect plus hold off).

For the streaming, CS stays low after a flash read and the controller remembers where it stopped. If the next fetch is at that address, it skips the command plus address and just keeps clocking. This gives us around 2x faster fetches.

Anything else, like a jump, a psram access or a write, goes through the CLOSE state: CS high for 1 clock, then a new command. IO doesnt touch the SPI controller at all, so talking to the GPU doesnt break the streaming.

The result is around 238 thousand instructions every second (about 105 clocks each on average). Which is slow. But its fine for a game that waits for vblank (and some other games im gonna write in the future).

<img src="images/wave_boot.png" width="800" alt="first fetch after reset, Icarus Verilog. 0x03 on MOSI, zero address, data on MISO. first instruction = auipc from &quot;la sp, _stack_top&quot; in startup code">

*first fetch after reset, Icarus Verilog. 0x03 on MOSI, zero address, data on MISO. first instruction = auipc from "la sp, \_stack\_top" in startup code*

<img src="images/wave_seq.png" width="800" alt="CS low whole time, no command/address, 32 bits per instruction">

*CS low whole time, no command/address, 32 bits per instruction*

## GPU

So there is no framebuffer. 640x480 x 6 bits is way more memory than the whole chip has. Instead the pixel colour is worked out from the beam position, the frame counter and the registers. Its 1 clock, and then 1 flop to the pins.

The VGA is 800 clocks per line (with porches and sync), and 525 lines.

The screen is split into square cells. Every pixel gets folded into its distance from the middle of its cell. The right half stays as is, the left half flips its bits with \~. Using \~ instead of a negative saves an adder per axis. It does mean the pattern is centered on half a pixel.

The 8 pointed star is a square plus the same square turned 45 degrees. A pixel is in the star if ax and ay are both less than or equal to r, or if ax plus ay is less than 1.375 times r. It should really be sqrt(2), but 1.375 = 1 + 0.5 - ⅛, which is just shifts and adds.

The octagon is the same two shapes with AND instead of OR. The outline is the pixels that are inside at r but not at r - 3, so the line is 3 pixels wide. No edge detection needed.

The patterns are a star cross, octagons, interlaced and diamonds. If u need descriptions of them all, im pretty sure i went over them all in the [writeup](https://sheheryar.xyz/khatam-v/).

The interlaced is my favourite. The 2nd set of stars uses the opposite fold, so it sits on the cell corners. Two patterns for the price of a few inverters.

For breathing, the star size follows a slow triangle wave from the frame counter, so it grows and shrinks every few seconds. The shimmer is the 2 fill colours swapping in diagonal bands. They move every half second (or 0.158 nanocenturies for my american audience).

Scrolling is an offset added to the beam position before all the maths. Starfall (my game) slowly scrolls sideways.

There are 4 shape sprites (square, diamond, star and octagon). They use the same distance maths, just from the sprite center.

<img src="images/frames.png" width="800" alt="real Verilog not emulator. testbench read pins every clock, turned VGA back into colors. frame 19 to 159, ~2.7 s. stars breathing, lantern right then left, red bombs falling">

*real Verilog not emulator. testbench read pins every clock, turned VGA back into colors. frame 19 to 159, \~2.7 s. stars breathing, lantern right then left, red bombs falling*

## Sound

Sound is from [audio.v](src/audio.v). There are 3 voices in around 100 flops, all on 1 pin. A prescaler ticks every 64 clocks. The noise is a 15 bit [LFSR](https://en.wikipedia.org/wiki/Linear-feedback_shift_register) with the [NES](https://www.nesdev.org/wiki/APU_Noise) long noise taps, and its period sets how fast it steps.

Each voice has a 4 bit volume. The mix gets compared against a 6 bit counter, so its PWM at around 390 kHz, which is way too high to hear. An RC filter on the pin smooths it into sound.

So the counter actually takes period plus 1 ticks, and NOTE() rounds down. The two errors almost cancel out, which is imo a very lucky accident.

<img src="images/wave_audio.png" width="800" alt="top: PWM pin per clock, high while counter below mix. volume 6 = 6 of 64 clocks, 390.6 kHz. bottom: after low pass, bass A2, measured 109.97 Hz, formula says 110.0">

*top: PWM pin per clock, high while counter below mix. volume 6 = 6 of 64 clocks, 390.6 kHz. bottom: after low pass, bass A2, measured 109.97 Hz, formula says 110.0*

## Memory map

- flash at 0 (read only, program starts here)
- PSRAM at 0x1000000 (variables + stack)
- I/O at 0x2000000
- 0x00 PATTERN: pattern, cell size, breathing on/off, pattern on/off
- 0x04 RADIUS: star size when breathing off
- 0x08 SCROLLX, 0x0C SCROLLY
- 0x10 to 0x20: 5 palette colors (background, fill, fill 2, line, accent)
- 0x40 + 16n: shape sprite n (X, Y, control: size, shape, on/off, color)
- 0x80 + 32n: bitmap sprite n (X, Y, control: scale, on/off, color, then 8 rows)
- 0xC0 FRAME (read), 0xC4 LINE + vblank (read)
- 0xC8 COLLIDE (read, write anything to clear)
- 0xD0 BUTTONS (read)
- 0xE0 to 0xEC: voice 0, voice 1, noise, volumes

## Pins

So these are the pins and what they serve as.

- ui[7:0]: 8 buttons (Starfall: left, right, start)
- uo[7:0]: [TinyVGA Pmod](https://github.com/mole99/tiny-vga)
- uio[0]: flash CS
- uio[1], uio[2], uio[3]: MOSI, MISO, SCK
- uio[4], uio[5]: held high (IO2, IO3)
- uio[6]: PSRAM CS
- uio[7]: audio PWM
- reset low = all uio inputs, so RP2040 on demo board can program flash

## Software

- game = 1 C file, clang + lld (-march=rv32e\_zmmul -Os), written to flash at 0, no OS
- [crt0.S](sdk/crt0.S): stack, copy data flash to PSRAM, clear .bss, call main
- [link.ld](sdk/link.ld): code in flash, variables in RAM, data stored right after code (binary once had a 16 MB hole)
- [khatam.h](sdk/khatam.h): register names + shape(), bitmap(), background(), wait\_vblank()
- [khatam.c](sdk/khatam.c): software divide, memset, memcpy, random(), sound\_off()
- make = build/starfall.bin. own game: games/mygame.c, make GAME=mygame
- web/ = the browser player linked at the top. a JS emulator of the same chip (cpu, spi fetch timing, gpu, sound), started from my [chipper](https://github.com/hexa3/chipper) CHIP-8 core. `make web` copies your build into it, or load any .bin on the page

## Starfall

So starfall is basically a game where you catch falling stars with a lantern and avoid red octagons. Its around 200 lines of C. And its a couple of kilobytes (yes i like to say the full form).

Every 10 stars, you level up, with new patterns, new colours and faster stars. But you only have 3 lives.

## Web player

u can play starfall without the chip, the FPGA or a simulator: **[play it in ur browser](https://hexa3.github.io/khatam-v/)**.

its in [web/](web/), a JS emulator of the same chip. the cpu, the spi fetch timing, the gpu and the sound chip, all counted in 25 MHz clocks. the core grew out of my [chipper](https://github.com/hexa3/chipper) CHIP-8 emulator. its accurate enough that frame 100 in the browser has the stars and bombs in the same places as frame 99 from the real verilog testbench (the random seed comes from the beam position, so the timing has to be right).

<img src="images/web-player.png" width="700" alt="starfall in the web player. stars falling, the lantern at the bottom, left / start / right buttons">

*starfall in the web player. arrow keys move, enter restarts after a game over. `make web` copies ur own game into it, or load any .bin on the page*

## ASIC Synthesis

The CI uses [Librelane](https://librelane.readthedocs.io/) on GF180. DRC passes, with the router taking a few tries. LVS and antenna pass too (the router added diodes for the antenna check). All 12 prechecks also pass, and hold passes everywhere.

Setup passes at typical plus fast. But it fails at slow and hot.

It is 4x2 tiles. Asically (get it, basically but asic) a long thin strip around 1.5mm wide. It is 71 percent full. And theres over half a metre of wire in it (or 2.81 bananas for my american audience).

For the power, its tens of milliwatts.

At typical (room temp), it makes 25 MHz easily, and could go up to around 35 MHz. The fast corner is even better. At the slow corner, with slow transistors, 125C and low V, it misses by a lot and comes out more like 18 MHz. As a chip on a desk its fine, but a slow hot chip? Maybe not.

<img src="images/slack.png" width="800" alt="librelane STA summary after place and route. worst setup slack at 40 ns for all 9 corners, fast and typical positive, slow 12 to 15 ns negative">

As u can see in the pic (straight from the librelane run), this is the worst setup slack at a 40 ns clock. Fast is around 19.5 ns, typical is 10.6 ns to 12.4 ns, and slow is -12 ns to -15 ns.

The slowest path is the whole pixel calculation in 1 clock: the line counter, the scroll adder, the fold and the star maths. At the slow corner each gate takes a few ns, and weak buffers have to drive a lot.

Theres a few more paths that fail at slow. Like the EXEC result path, and the RS2 operand path.

## Design challenges / bugs

Every module alone was easy. The hard bugs were between modules. Some of these notably include spi timing, byte order, and signals going there and back in the same clock.

The first instruction came in with its bits backwards (SPI sends MSB first, and i read them the other way round). When that was fixed, the first couple bytes were right, then the rest was garbage. Delaying MISO made it worse, the real fix was reading MISO just before SCK falls, not when it rises.

Then after that, the bytes were in the wrong order. The jumps also broke everything. CS was still low from streaming, so a jump sent its new command into a read that was still running. The CLOSE state fixed it.

There were a lot more problems i ran into so plz <a href="mailto:hello@sheheryar.xyz">email</a> if you like reading horror.

<img src="images/wave_jump.png" width="800" alt="CLOSE raises CS 1 clock, fresh 0x03 + address, ~2x as long as streamed">

*CLOSE raises CS 1 clock, fresh 0x03 + address, \~2x as long as streamed*

[3D chip viewer](https://gds-viewer.tinytapeout.com/?pdk=gf180mcuD&model=https%3A%2F%2Fraw.githubusercontent.com%2Fhexa3%2Fkhatam-v%2Fmain%2Fgds%2Fkhatam-v.oas)

## Acknowledgments

- [Tiny Tapeout](https://tinytapeout.com/) for the shuttle, the template and the [GF180 actions](https://github.com/TinyTapeout/tt-gds-action)
- <a href="https://github.com/opilitethesmartdev">opilite</a> for the [icepi zero](https://github.com/cheyao/icepi-zero) the FPGA build runs on
- [mole99](https://github.com/mole99) for the [TinyVGA](https://github.com/mole99/tiny-vga) and [QSPI](https://github.com/mole99/qspi-pmod) pmods

## Contact

if u have any questions plz <a href="mailto:hello@sheheryar.xyz">email</a> me :)

---

[home](https://sheheryar.xyz) · [all projects](https://sheheryar.xyz/projects) · [repository](https://github.com/hexa3/khatam-v)
