import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertNoClientErrors, filterScriptLog } from "../checks.js";
import type { Config } from "../config.js";
import { snapshotLog } from "../logs.js";

function temporaryDirectory(t: test.TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mta-mcp-checks-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function configWithLog(filePath: string): Config {
  return {
    server: { directory: "", executable: "", port: 0, logFile: "", resourceName: "" },
    client: {
      executable: "",
      processNames: [],
      screenshotsDirectory: "",
      consoleLogFile: "",
      scriptLogFile: filePath,
    },
    bridge: { host: "127.0.0.1", port: 0, apiKey: "", resourceName: "", timeoutMs: 1, clientTimeoutMs: 1 },
    desktop: { smoothCursor: false, smoothCursorMs: 0 },
  };
}

test("filters script errors by resource and severity", () => {
  const text = [
    "[2026-01-01 00:00:00] INFO: [SolidDx] started",
    "[2026-01-01 00:00:01] ERROR: [SolidDx] boom",
    "[2026-01-01 00:00:02] WARNING: [Other] not ours",
    "[2026-01-01 00:00:03] WARNING: [SolidDx] watch out",
  ].join("\n");

  const errors = filterScriptLog(text, { resource: "SolidDx" }, { errorsOnly: true });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /boom/);

  const withWarnings = filterScriptLog(
    text,
    { resource: "SolidDx", includeWarnings: true },
    { errorsOnly: true },
  );
  assert.equal(withWarnings.length, 2);

  const ignored = filterScriptLog(text, { ignore: "watch out" }, { errorsOnly: false });
  assert.equal(ignored.length, 3);
});

test("asserts there are no new client errors since a snapshot", (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, "clientscript.log");
  writeFileSync(filePath, "[2026-01-01 00:00:00] ERROR: old failure\n");
  const snapshot = snapshotLog(filePath);
  const config = configWithLog(filePath);

  assert.equal(assertNoClientErrors(config, snapshot.offset).passed, true);

  appendFileSync(filePath, "[2026-01-01 00:00:01] WARNING: [SolidDx] only a warning\n");
  assert.equal(
    assertNoClientErrors(config, snapshot.offset, { resource: "SolidDx" }).passed,
    true,
  );

  appendFileSync(filePath, "[2026-01-01 00:00:02] ERROR: [SolidDx] real failure\n");
  assert.throws(
    () => assertNoClientErrors(config, snapshot.offset, { resource: "SolidDx" }),
    /Found 1 new client script error[\s\S]*real failure/,
  );

  assert.throws(
    () => assertNoClientErrors(config, snapshot.offset, { includeWarnings: true }),
    /Found 2 new client script errors/,
  );
});

test("ignores errors from before the snapshot", (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, "clientscript.log");
  writeFileSync(filePath, "[2026-01-01 00:00:00] ERROR: old failure\n");
  const snapshot = snapshotLog(filePath);
  const config = configWithLog(filePath);

  assert.equal(assertNoClientErrors(config, snapshot.offset).passed, true);
});
