/*
 * Kogge-Stone adder (32 bits unless you ask for something else)
 *
 * A normal "+" turns into a ripple carry adder, which on GF180 at the slow
 * corner is ~20ns for 32 bits, half the clock. (I tried a carry-select adder
 * first but yosys is clever and merged it straight back into a ripple.)
 *
 * Kogge-Stone works out every carry in log2(32) = 5 steps instead of 32:
 *   g = "this bit makes a carry"      = x & y
 *   p = "this bit passes a carry on"  = x ^ y
 * then each step combines a bit with the one d places to its right
 * (d = 1, 2, 4, 8, 16):
 *   g[i] = g[i] | (p[i] & g[i-d])
 *   p[i] = p[i] & p[i-d]
 * after 5 steps g[i] is the carry out of bit i.
 */

`default_nettype none

module adder #(
    parameter W = 32
) (
    input  wire [W-1:0] x,
    input  wire [W-1:0] y,
    input  wire         cin,
    output wire [W-1:0] s,
    output wire         cout
);

  localparam STEPS = $clog2(W);   // 5 for 32 bits

  wire [W-1:0] p0 = x ^ y;

  // fold the carry in into bit 0's generate
  wire [W-1:0] g0 = (x & y) | {{(W-1){1'b0}}, p0[0] & cin};

  wire [W-1:0] g [0:STEPS];
  wire [W-1:0] p [0:STEPS];
  assign g[0] = g0;
  assign p[0] = p0;

  genvar lvl, i;
  generate
    for (lvl = 0; lvl < STEPS; lvl = lvl + 1) begin : step
      for (i = 0; i < W; i = i + 1) begin : bits
        if (i >= (1 << lvl)) begin : comb
          assign g[lvl+1][i] = g[lvl][i] | (p[lvl][i] & g[lvl][i - (1 << lvl)]);
          assign p[lvl+1][i] = p[lvl][i] & p[lvl][i - (1 << lvl)];
        end else begin : pass
          assign g[lvl+1][i] = g[lvl][i];
          assign p[lvl+1][i] = p[lvl][i];
        end
      end
    end
  endgenerate

  wire [W-1:0] carry = g[STEPS];   // carry OUT of each bit

  assign s    = p0 ^ {carry[W-2:0], cin};
  assign cout = carry[W-1];

endmodule
