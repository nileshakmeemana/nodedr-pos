import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Resolve the app's "@/…" imports to files, as Next does.
const root = new URL("../", import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`${specifier.slice(2)}.ts`, root).href, context);
    return next(specifier, context);
  },
});

// localStorage stand-in for loadLabelSettings / saveLabelSettings.
const store = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  },
};

const { loadLabelSettings, directLabelOptions, effectiveOffsets, setAsZero } = await import("../lib/labelPrint.ts");
const KEY = "storely-pos-label-printer";

test("settings from before the zero point: the working offsets become the zero point, offsets read 0", () => {
  store.set(
    KEY,
    JSON.stringify({ v: 2, method: "usb", size: "30x20x3", gapMm: 3, offsetMm: -1.5, offsetYMm: -3.75, columnOffsets: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0.75, y: -0.5 }] })
  );
  const s = loadLabelSettings();
  assert.equal(s.offsetMm, 0);
  assert.equal(s.offsetYMm, 0);
  assert.deepEqual(s.columnOffsets, []);
  assert.deepEqual(s.calibration, { x: -1.5, y: -3.75, columns: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0.75, y: -0.5 }] });
  // …and the printer still gets exactly what worked
  const o = directLabelOptions(s);
  assert.equal(o.offsetX, -1.5);
  assert.equal(o.offsetY, -3.75);
  assert.deepEqual(o.columns[2], { x: 0.75, y: -0.5 });
});

test("v3 settings keep their zero point and offsets as saved", () => {
  store.set(KEY, JSON.stringify({ v: 3, method: "usb", size: "30x20x3", offsetMm: 0.5, offsetYMm: 0, calibration: { x: -1.5, y: -3.75, columns: [] } }));
  const s = loadLabelSettings();
  assert.equal(s.offsetMm, 0.5);
  assert.deepEqual(effectiveOffsets(s), { x: -1, y: -3.75, columns: [] });
});

test("set current position as zero: same print, offsets back to 0", () => {
  store.set(KEY, JSON.stringify({ v: 3, method: "usb", size: "30x20x3", offsetMm: 0.25, offsetYMm: -0.5, columnOffsets: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: -0.25, y: 0 }], calibration: { x: -1.5, y: -3.75, columns: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0.75, y: -0.5 }] } }));
  const s = loadLabelSettings();
  const before = directLabelOptions(s);
  const after = { ...s, ...setAsZero(s) };
  assert.deepEqual([after.offsetMm, after.offsetYMm, after.columnOffsets], [0, 0, []]);
  assert.deepEqual(after.calibration, { x: -1.25, y: -4.25, columns: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0.5, y: -0.5 }] });
  assert.deepEqual(directLabelOptions(after), before);
});
