import assert from "node:assert/strict";
import test from "node:test";
import { summarizeTestResult } from "../test-runner.js";

test("accepts boolean and string results", () => {
  assert.deepEqual(summarizeTestResult(true), { ok: true });
  assert.deepEqual(summarizeTestResult(false), { ok: false });
  assert.deepEqual(summarizeTestResult("12 passed"), { ok: true });
  assert.deepEqual(summarizeTestResult("1 failed, 3 passed"), { ok: false });
  assert.equal(summarizeTestResult("something else"), null);
});

test("reads pass/fail counts", () => {
  assert.deepEqual(summarizeTestResult({ passed: 118, failed: 2, skipped: 0 }), {
    ok: false,
    passed: 118,
    failed: 2,
    skipped: 0,
    total: 120,
    tests: undefined,
  });
});

test("derives counts from a tests array", () => {
  const summary = summarizeTestResult({
    tests: [
      { name: "one", passed: true },
      { name: "two", passed: false, error: "boom" },
      { name: "three", ok: true },
    ],
  });

  assert.equal(summary?.passed, 2);
  assert.equal(summary?.failed, 1);
  assert.equal(summary?.total, 3);
  assert.equal(summary?.ok, false);
});

test("honours explicit success fields", () => {
  assert.equal(summarizeTestResult({ success: true })?.ok, true);
  assert.equal(summarizeTestResult({ ok: false, passed: 5 })?.ok, false);
  assert.equal(summarizeTestResult({ passed: true, total: 3 })?.ok, true);
});

test("returns null for unrelated values", () => {
  assert.equal(summarizeTestResult(null), null);
  assert.equal(summarizeTestResult(42), null);
  assert.equal(summarizeTestResult([{ passed: true }]), null);
  assert.equal(summarizeTestResult({ hello: "world" }), null);
});
