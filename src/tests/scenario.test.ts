import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadScenarioFile } from "../scenario.js";

function temporaryDirectory(t: test.TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mta-mcp-scenario-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeScenario(t: test.TestContext, contents: unknown): string {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, "scenario.json");
  writeFileSync(filePath, JSON.stringify(contents));
  return filePath;
}

test("loads an array of steps", (t) => {
  const filePath = writeScenario(t, [
    { action: "wait", ms: 10 },
    { action: "server_code", code: "return true" },
  ]);

  const loaded = loadScenarioFile(filePath);

  assert.equal(loaded.filePath, filePath);
  assert.equal(loaded.options.steps.length, 2);
  assert.equal(loaded.options.scenarioFile, filePath);
});

test("loads an object with options", (t) => {
  const filePath = writeScenario(t, {
    steps: [{ action: "wait", ms: 10 }],
    stopOnError: false,
    failOnClientErrors: true,
    reportPath: "reports/scenario.json",
  });

  const loaded = loadScenarioFile(filePath);

  assert.equal(loaded.options.stopOnError, false);
  assert.equal(loaded.options.failOnClientErrors, true);
  assert.equal(loaded.options.reportPath, "reports/scenario.json");
});

test("rejects unknown actions", (t) => {
  const filePath = writeScenario(t, [{ action: "explode" }]);
  assert.throws(() => loadScenarioFile(filePath));
});

test("rejects missing and invalid files", (t) => {
  const directory = temporaryDirectory(t);
  assert.throws(
    () => loadScenarioFile(path.join(directory, "missing.json")),
    /Scenario file not found/,
  );

  const invalid = path.join(directory, "invalid.json");
  writeFileSync(invalid, "{not json");
  assert.throws(() => loadScenarioFile(invalid), /Could not parse/);
});
