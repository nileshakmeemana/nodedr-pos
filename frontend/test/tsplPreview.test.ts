import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { parseTspl, snapMm } from "../lib/tsplPreview.ts";

// The exact programs the backend sends, so preview and printer can't drift apart.
const require = createRequire(import.meta.url);
const labels = require("../../backend/src/lib/labels.js");

test("reads a real 3-across label program: size, gaps, shift, one row of shapes", () => {
  const program = labels.buildTspl({
    product: { name: 'Tank "Cleaner", 1L', barcode: "2021230674685", sellingPrice: 3000 },
    symbol: "Rs.",
    copies: 5,
    size: "30x20x3",
    gap: 3,
    rowGap: 3,
    offsetX: 0.5,
    offsetY: 2.75,
  });
  const p = parseTspl(program);
  assert.deepEqual([p.widthMm, p.heightMm, p.rowGapMm, p.shift, p.rows], [96, 20, 3, 22, 2]);
  const texts = p.shapes.filter((s) => s.type === "text");
  const codes = p.shapes.filter((s) => s.type === "barcode");
  assert.equal(texts.length, 6, "name + price on 3 stickers");
  assert.equal(codes.length, 3);
  assert.deepEqual(codes[0], { type: "barcode", x: codes[0].x, y: 32, kind: "EAN13", height: codes[0].height, narrow: 2, code: "2021230674685" });
  // quotes in the name were cleaned by the backend; commas survive parsing
  assert.equal(texts[0].type === "text" && texts[0].text, "Tank Cleaner , 1L");
  assert.equal(texts[1].type === "text" && texts[1].text, "Rs. 3,000.00");
});

test("reads the alignment test boxes and crosses", () => {
  const p = parseTspl(labels.alignmentProgram("tspl", { size: "30x20x3", gap: 3, rowGap: 3, offsetY: -1 }));
  assert.equal(p.shift, -8);
  assert.equal(p.rows, 3);
  assert.deepEqual(
    p.shapes.filter((s) => s.type === "box").map((b) => b.type === "box" && [b.x1, b.y1, b.x2, b.y2]),
    [
      [8, 8, 232, 152],
      [272, 8, 496, 152],
      [536, 8, 760, 152],
    ]
  );
  assert.equal(p.shapes.filter((s) => s.type === "bar").length, 6);
});

test("offsets snap to 0.25 mm", () => {
  assert.equal(snapMm(1.13), 1.25);
  assert.equal(snapMm(-2.62), -2.5);
});
