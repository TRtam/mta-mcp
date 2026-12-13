import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readLogSince, snapshotLog } from "../logs.js";

function temporaryFile(t: test.TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mta-mcp-logs-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "test.log");
}

test("reads only lines written after a snapshot", (t) => {
  const filePath = temporaryFile(t);
  writeFileSync(filePath, "one\n");
  const snapshot = snapshotLog(filePath);

  appendFileSync(filePath, "two\nthree\n");
  assert.equal(readLogSince(filePath, snapshot.offset), "two\nthree\n");

  appendFileSync(filePath, "four\n");
  assert.equal(readLogSince(filePath, snapshot.offset), "two\nthree\nfour\n");
});

test("starts from the beginning when the log was truncated", (t) => {
  const filePath = temporaryFile(t);
  writeFileSync(filePath, "old line that is longer\n");
  const snapshot = snapshotLog(filePath);

  writeFileSync(filePath, "new\n");
  assert.equal(readLogSince(filePath, snapshot.offset), "new\n");
});

test("handles a log that does not exist yet", (t) => {
  const filePath = temporaryFile(t);
  const snapshot = snapshotLog(filePath);

  assert.equal(snapshot.offset, 0);
  assert.equal(readLogSince(filePath, snapshot.offset), "");

  writeFileSync(filePath, "created later\n");
  assert.equal(readLogSince(filePath, snapshot.offset), "created later\n");
});

test("returns an empty string when nothing was appended", (t) => {
  const filePath = temporaryFile(t);
  writeFileSync(filePath, "existing\n");
  const snapshot = snapshotLog(filePath);

  assert.equal(readLogSince(filePath, snapshot.offset), "");
  assert.ok(snapshot.capturedAtMs > 0);
});
