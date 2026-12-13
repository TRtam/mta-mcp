import assert from "node:assert/strict";
import test from "node:test";
import { easeInOutCubic } from "../easing.js";

test("eases from 0 to 1 through the midpoint", () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.equal(easeInOutCubic(1), 1);
});

test("starts and ends slower than linear", () => {
  assert.ok(easeInOutCubic(0.25) < 0.25);
  assert.ok(easeInOutCubic(0.75) > 0.75);
});

test("clamps values outside the 0-1 range", () => {
  assert.equal(easeInOutCubic(-1), 0);
  assert.equal(easeInOutCubic(2), 1);
});
