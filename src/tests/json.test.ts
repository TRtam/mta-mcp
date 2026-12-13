import assert from "node:assert/strict";
import test from "node:test";
import { parseMtaJson } from "../json.js";

test("unwraps MTA's one-element JSON envelope", () => {
  assert.deepEqual(parseMtaJson('[ { "a": 1 } ]'), { a: 1 });
  assert.deepEqual(parseMtaJson("[ [1, 2] ]"), [1, 2]);
  assert.equal(parseMtaJson('[ "hi" ]'), "hi");
  assert.equal(parseMtaJson("[ 42 ]"), 42);
});

test("leaves normal values and non-JSON strings alone", () => {
  assert.equal(parseMtaJson("plain text"), "plain text");
  assert.equal(parseMtaJson(42), 42);
  assert.deepEqual(parseMtaJson("[1,2]"), [1, 2]);
  assert.equal(parseMtaJson("null"), null);
});
