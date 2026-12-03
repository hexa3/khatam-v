# khatam-v

**[▶ Play Starfall in your browser](https://hexa3.github.io/khatam-v/)** · [writeup](https://sheheryar.xyz/khatam-v/) · [3D chip viewer](https://gds-viewer.tinytapeout.com/?pdk=gf180mcuD&model=https%3A%2F%2Fraw.githubusercontent.com%2Fhexa3%2Fkhatam-v%2Fmain%2Fgds%2Fkhatam-v.oas) · [all my projects](https://sheheryar.xyz/projects)

writeup on my website: [sheheryar.xyz/khatam-v](https://sheheryar.xyz/khatam-v/)

a game console on one [tiny tapeout](https://tinytapeout.com/) chip. khatam is the 8 pointed star in islamic geometry, and the whole screen background is made of them

## Intro

So i made Khatam-V, a game console on one Tiny Tapeout chip. It’s an [RISC-V](https://riscv.org/) CPU, and it runs C from SPI flash. The gpu is used to draw islamic star patterns and sprites on VGA with absolutely no framebuffer. Khatam-v also has a small sound chip and run starfall. Which runs on both FPGA and simulations.

The inspo for this project was my mosaic art that i used to do (and still sometimes do), along with some islamic art that ive been getting into lately. Khatam is the 8 pointed star in islamic geometry. And the screen background is made of them.

I’ll likely make some more games since the design allows for that to happen. But i just wanted my first one (and the reason this chip exists) to be smth that’s part of my culture.

Also it took me 2 weeks to go from VGA test stripes to a playable game :)

## FPGA

For the FPGA, its the same verilog, with no changes. Its run on <a href="https://github.com/opilitethesmartdev">opilite</a>’s [icepi zero](https://github.com/cheyao/icepi-zero).

Its a 25 MHZ pixel clock with a faster HDMI clock. 2 block RAMS fake the SPI flash and the PSRAM. There is a TMDS encoder which encodes from VGA to HDMI since the board doesnt have VGA.

the board has 2 buttons. Left and right. Once you die (or if u wanna play the game), you press them both at the same time which restarts it.

Theres audio on the header pin (which ill get tested out soon). The sims use the same fake SPI chips btw

<img src="images/starfall-icepi.gif" width="480" alt="Animated capture of Starfall on the Icepi Zero over HDMI">

<img src="images/icepi-photo.jpg" width="800" alt="Phone photo of a monitor showing Starfall running on the Icepi Zero">

## Features

It has a CPU that is [RV32E](https://github.com/riscv/riscv-isa-manual) and it uses [Zmmul](https://github.com/riscv/riscv-isa-manual) and is multi cycle. It doesn’t have any pipeline and the normal clang complices C.

for the memory, it code in SPI flash. The RAM is in SPI PSRAM and its on both the QSPI Pmod and it also run code solely and straight from the flash.

For the graphics, its a 640x480 VGA 60hz. And every pixel is calcualted in 1 clock with 4 different star patterns and 4 different shape sprites. There’s also 2 bitmap sprites and hardware collision detection.

The sound comes from 2 square voice and one noise voice. With 1 PWM pin.

The game, [starfall](games/starfall.c) is around 200 lines of C. and the project takes up 4x2 tiles on [GF180](https://gf180mcu-pdk.readthedocs.io/). With 25 Mhz with it passing all the 12 TT prechecks

## To be implemented

I need to fix the timing at the slow corner. It has slow transistors and 125C. With low voltage. Its around 18 MHz instead of 25 and i gotta fix the list in ASIC section.

I also need faster fetch, quad SPI or small instruction cache works. For now, starfall runs without problem but in the future when i code bigger games, they would face some pretty hefty problem.

Also i need more games :)))

## CPU

So this is my CPU, in [cpu.v](src/cpu.v). in RV32E there are 15 registers instead of 31 with each register being 32 flip flops.

Theres no pipeline beecause the spi fetch is 65 to 130 clocks. And decode + run is around 3-4 clocks. Pipeline would speed up the wrong part. Also the state machine is small and makes timing on slow gf180.

Theres 8 states. FETCH, RS1, RS2, EXEC, (MEM for loads/stores), (32x MUL + 3x FIX for multiplies), WB, back to FETCH. FETCH waits for instructions. RS1 and RS2 read source regs one at a time. RS2 also picks reg or immediate, and inverts for subtract.

The EXEC is one adder and one shifter. The result is stored into lo. WB is lo into register file after 1 clock. This is infact on purpose since it makes it so that only 1 flop drives the reg writes. ALU path doesn’t drive all write enales.

The register file takes up around one third of all the flops on the chip. WAYYY more than the whole GPU. there is only 1 read port cuz the with the second, there is a 15 way mux on every operand. Which is not worth it with more than 60 clock fetched.

Sub is a + \~b + 1. Equal is (a ^ \~b) all 1s. If its unsigned less than, there is no carry out. If it is signed less than, if the signs differ, a is smaller if it's the negative one. Its a smaller if negative, and otherwise, its an unsigned answer.

The ripple carry is half the clock at the slow corner. I tried carry select ut yosys merged it back to ripple.

The [kogge stone](https://en.wikipedia.org/wiki/Kogge%E2%80%93Stone_adder) (which is in [adder.v](src/adder.v)) all carries in 5 steps. Not 32. And d= 1,2,4,8,16. G makes a carry. P passes a carry. A new g is g OR (p AND g from d over). A new p is p AND p from d over. After 5 rounds g is carry out .

there is also one right shifter for all the three shifts. Sra fills the sign it. Left shift is flip bits in and out.

a\*b is a huge multiplier. So its shift and add. Hi + lo is one 64 bit shift reg. Lo starts as a multiplier. For each clock, if lo it 0 equals 1, add a into hi. Shift right. 32 clocks = 64 it answer with the same adder.

Mulh ad mulhsu are unsigned high words, minus b if a is -ve. Minus a if b is -ve. There are upto 2 extra subtracts.

<img src="images/wave_mul.png" width="800" alt="real mulhu from sim. rs2 = 0x0EA0EA0F (clang magic number for x % 560). 32 MUL steps, FIX0 to FIX2, WB. multiplier drains out bottom of lo, answer shifts in top. matched Python">

*real mulhu from sim. rs2 = 0x0EA0EA0F (clang magic number for x % 560). 32 MUL steps, FIX0 to FIX2, WB. multiplier drains out bottom of lo, answer shifts in top. matched Python*

<img src="images/cpi.png" width="800" alt="~50% streamed (69 to 72 clocks), ~49% after a branch (133 to 138 clocks), multiply + PSRAM under 1%">

*\~50% streamed (69 to 72 clocks), \~49% after a branch (133 to 138 clocks), multiply + PSRAM under 1%*

## Memory over 4 wires

This is all code plus the RAM through the 4 wires. [Qspi.v](src/qspi.v) decided the console speed.

Its a 1 bit SPI on mode zero. SCK is half the clock. The flash and PSRAM are the same commands. 0x03 read. 0x02 write. Its one state machine.

For the transaction, its an 8 it command, a 24 bit address. And data. The MSB is 1st. The bytes come in address order. The IO2 and IO3 are held high (flash write protect plus hold off).

For the streaming, after flash read CS stays low. And the controller remembers the address. The next address is skip command plus address. It just keep clocking. This gives us around 2x faster fetches.

Anything else like the jump, psram, and write is in CLOSE state, CS high 1 lock then new command. Io doesnt touch the SPI controller. So the GPU reads dont break the streaming.

The result is a few 100 thousand instructions every second. Which is slow. But its fine for a game that waits for vblank (and some other games im gonna write in the future).

<img src="images/wave_boot.png" width="800" alt="first fetch after reset, Icarus Verilog. 0x03 on MOSI, zero address, data on MISO. first instruction = auipc from &quot;la sp, _stack_top&quot; in startup code">

*first fetch after reset, Icarus Verilog. 0x03 on MOSI, zero address, data on MISO. first instruction = auipc from "la sp, \_stack\_top" in startup code*

<img src="images/wave_seq.png" width="800" alt="CS low whole time, no command/address, 32 bits per instruction">

*CS low whole time, no command/address, 32 bits per instruction*

result: few hundred thousand instructions/sec, slow but fine for a game that waits for vblank

## GPU

So there is not framebuffer. 640x480 x 6 bits is way more than the whole chip has. The pixel colour is from the eam position. And the frame counter and the register. Its 1 clock, and 1 flop to the the pins.

The VGA is 800 clock per line (with porches and sync). Consists of 500 lines approx.

screen is split into square cells. The pixels is folded into distance from cell middle. The right half remains as is. The left half flips bits with \~. \~ instead of negative saves an adder per axis. The pattern is centered on half a pixel.

The 8 pointed star is a square plus the same square turned 45 degrees. In star if the ax and ay are both less than or equal to r, or the ax plus ay is less than 1.375 times r. It should be sqrt(2). 1.375 = 1 +0.5 -⅛. Shifts and adds.

The octagon is the same two shapes with AND not OR. the outline is inside at r but not at r -3 equals 3 pixel line. There is no edge detection.

The patterns consist of a star cross, octagons, interlaced and diamonds. If u need descriptions of them all, im pretty sure i highlight them all in this writeup.

The interlaced is the favourite. The 2nd star set uses opposite fold. It sits on cell corners with two patterns for a few inverters.

For breathing, star size is equal to the slow triangle wave from the frame counter after every few seconds. The shimmer is produced when 2 fill colours swap in diagonal bands. They move every half second (or 0.158 nanocenturies for my american audience).

Scrolling is offset added to beam position before all the maths. Starfall (my game) slowly scrolls sideways.

There are 4 shape sprites (square, diamond, star and octagon). And the same distance maths form the sprite center.

<img src="images/frames.png" width="800" alt="real Verilog not emulator. testbench read pins every clock, turned VGA back into colors. frame 19 to 159, ~2.7 s. stars breathing, lantern right then left, red bombs falling">

*real Verilog not emulator. testbench read pins every clock, turned VGA back into colors. frame 19 to 159, \~2.7 s. stars breathing, lantern right then left, red bombs falling*

## Sound

Sound is from [audio.v](src/audio.v). there are 3 voices with 100 flops approx. with 1 pin. There is a prescaler after every 64 clocks. And the noise is a 15 bit [LFSR](https://en.wikipedia.org/wiki/Linear-feedback_shift_register). with [NES](https://www.nesdev.org/wiki/APU_Noise) long noise taps. And the period sets the step speed.

I included 4 bit volume each, compared to the 6 bit counter it is PWN at a few 100 kHZ which is too high to hear. The RC filter is on pin also.

So the counter really takes period plus 1 ticks. NOTE() rounds down. They almost cancel which is imo a very lucky accident.

<img src="images/wave_audio.png" width="800" alt="top: PWM pin per clock, high while counter below mix. volume 6 = 6 of 64 clocks, 390.6 kHz. bottom: after low pass, bass G2, measured 98.00 Hz, matches formula">

*top: PWM pin per clock, high while counter below mix. volume 6 = 6 of 64 clocks, 390.6 kHz. bottom: after low pass, bass G2, measured 98.00 Hz, matches formula*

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

So starfall is basically game where you catch falling stars with lanterns and avoid red octagons. Its written in around 200 lines of code. And its a couple of kilobytes (yes i like to say the full form).

Every 10 stars ,you level up. With new patterns, new colours and faster stars. But you only have 3 lives.

catch falling stars with lantern, avoid red octagons

## Web player

u can play starfall without the chip, the FPGA or a simulator: **[play it in ur browser](https://hexa3.github.io/khatam-v/)**.

its in [web/](web/), a JS emulator of the same chip. the cpu, the spi fetch timing, the gpu and the sound chip, all counted in 25 MHz clocks. the core grew out of my [chipper](https://github.com/hexa3/chipper) CHIP-8 emulator. its accurate enough that frame 100 in the browser has the stars and bombs in the same places as frame 99 from the real verilog testbench (the random seed comes from the beam position, so the timing has to be right).

<img src="images/web-player.png" width="700" alt="The Khatam-V web player running Starfall: blue eight-pointed stars on white, a yellow falling star, a lantern at the bottom, and left, start and right buttons">

*starfall in the web player. arrow keys move, enter restarts after a game over. `make web` copies ur own game into it, or load any .bin on the page*

## ASIC Synthesis

The CI uses [Librelane](https://librelane.readthedocs.io/) on the GF180. DRC passes with the router taking a few tries. The LVS and antenna passes. In the antenna, the router added diodes. All the 12 prechecks aso pass. And hold pass everywhere.

Setup passes at typical plus fast. But it fails at slow and hot.

It is 4x2 tiles. Asically (get it, basically but asic) a long thin strip around 1.5mm wide. It is 71 percent full. Also its all over half a metre of wire (or 2.81 bananas for my american audience).

For the power, its tens of milliwatts.

I matched every flop to its verilog, then i plotted the placement. Also i didnt tell tools to seperate but they ofc did anyways.

<img src="images/placement.png" width="800" alt="Scatter plot of every flip-flop's placed position, coloured by block: audio, GPU, QSPI controller, CPU datapath and CPU register file each in their own band from left to right">

As u can see, from left to right, there is audio, then GPU, then SPI, CPU logic and last and least, the register file.

At its typical room temp, it reaches 25 MHZ easily. With it reaching 35 MHz. The fast corner is better. At its slow corner, with slow transistors, and 125C with low V, it misses a lot and it comes more like 18 MHZ. as a desk chip its fine, but a slow hot chip? Maybe not.

<img src="images/slack.png" width="800" alt="Bar chart of worst setup slack at a 40 ns clock for nine corners: fast and typical positive, slow corners 12 to 15 ns negative">

As u can see in the pic, the worst setup slack is at 40 ns. Fast is around 19.5ns. With the typical being from 10.6 ns to 12.4 ns. Slow is from -12 ns to -15 ns.

At its slowest path, the whole pixel calc in 1 clock. We have the line counter, scroll adder, fold. Also there are few ns per gate at slow corner, with weak buffers driving lots.

Theres some more things that are failing slow. Like the EXEC result path. And the RS2 operand path.

## Design challenges / bugs

Every module alone was easy. The hard bugs were introduced between modules. Some of these notably include spi timing, byte order, signals randomly going there and back in the same clock.

The first instruction was the first byte backwards (MSB first). When that was fixed, after the first couple bytes right, then rest was garbage. Delaying MISO made it worse, the real fix was reading MISO just before SCK falls, not when it rises.

Then after that, the bytes were in the wrong oder. The jumps also broke everything. The CS was still low from streaming. The jump sent new command into running read. The CLOSE state fixed it.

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
