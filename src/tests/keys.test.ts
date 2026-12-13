import assert from "node:assert/strict";
import test from "node:test";
import { resolveKey } from "../keys.js";

test("letters map to their uppercase virtual keys", () => {
  assert.deepEqual(resolveKey("w"), { virtualKey: 0x57, extended: false });
  assert.deepEqual(resolveKey(" Q "), { virtualKey: 0x51, extended: false });
});

test("digits map to their character codes", () => {
  assert.deepEqual(resolveKey("0"), { virtualKey: 0x30, extended: false });
  assert.deepEqual(resolveKey("9"), { virtualKey: 0x39, extended: false });
});

test("function keys map from F1 to F24", () => {
  assert.deepEqual(resolveKey("F1"), { virtualKey: 0x70, extended: false });
  assert.deepEqual(resolveKey("f12"), { virtualKey: 0x7b, extended: false });
  assert.deepEqual(resolveKey("F24"), { virtualKey: 0x87, extended: false });
});

test("named keys map to Windows virtual keys", () => {
  assert.deepEqual(resolveKey("enter"), { virtualKey: 0x0d, extended: false });
  assert.deepEqual(resolveKey("esc"), { virtualKey: 0x1b, extended: false });
  assert.deepEqual(resolveKey("space"), { virtualKey: 0x20, extended: false });
  assert.deepEqual(resolveKey("shift"), { virtualKey: 0x10, extended: false });
});

test("navigation and numpad keys are marked extended", () => {
  assert.deepEqual(resolveKey("left"), { virtualKey: 0x25, extended: true });
  assert.deepEqual(resolveKey("pgdn"), { virtualKey: 0x22, extended: true });
  assert.deepEqual(resolveKey("numlock"), { virtualKey: 0x90, extended: true });
  assert.deepEqual(resolveKey("divide"), { virtualKey: 0x6f, extended: true });
});

test("unknown keys throw a helpful error", () => {
  assert.throws(() => resolveKey("hyper"), /Unknown key "hyper"/);
  assert.throws(() => resolveKey("f25"), /Unknown key "f25"/);
});
