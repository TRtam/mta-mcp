import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../config.js";

function temporaryConfig(t: test.TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mta-mcp-config-"));
  const filePath = path.join(directory, "mcp.config.json");
  const previous = process.env.MTA_MCP_CONFIG;
  process.env.MTA_MCP_CONFIG = filePath;

  t.after(() => {
    if (previous === undefined) {
      delete process.env.MTA_MCP_CONFIG;
    } else {
      process.env.MTA_MCP_CONFIG = previous;
    }
    rmSync(directory, { recursive: true, force: true });
  });

  return filePath;
}

function withApiKey(t: test.TestContext, value: string | undefined): void {
  const previous = process.env.MTA_MCP_API_KEY;

  if (value === undefined) {
    delete process.env.MTA_MCP_API_KEY;
  } else {
    process.env.MTA_MCP_API_KEY = value;
  }

  t.after(() => {
    if (previous === undefined) {
      delete process.env.MTA_MCP_API_KEY;
    } else {
      process.env.MTA_MCP_API_KEY = previous;
    }
  });
}

test("generates and saves a random key when the config has none", (t) => {
  const filePath = temporaryConfig(t);
  withApiKey(t, undefined);

  const config = loadConfig();
  const saved = JSON.parse(readFileSync(filePath, "utf8"));

  assert.match(config.bridge.apiKey, /^[0-9a-f]{64}$/);
  assert.equal(saved.bridge.apiKey, config.bridge.apiKey);
});

test("replaces the old example key", (t) => {
  const filePath = temporaryConfig(t);
  withApiKey(t, undefined);
  writeFileSync(filePath, JSON.stringify({ bridge: { apiKey: "mta-mcp-local-dev-key" } }));

  const config = loadConfig();
  const saved = JSON.parse(readFileSync(filePath, "utf8"));

  assert.notEqual(config.bridge.apiKey, "mta-mcp-local-dev-key");
  assert.match(config.bridge.apiKey, /^[0-9a-f]{64}$/);
  assert.equal(saved.bridge.apiKey, config.bridge.apiKey);
});

test("uses MTA_MCP_API_KEY without writing it", (t) => {
  const filePath = temporaryConfig(t);
  withApiKey(t, "test-env-key_123");

  const config = loadConfig();

  assert.equal(config.bridge.apiKey, "test-env-key_123");
  assert.equal(existsSync(filePath), false);
});

test("rejects the old example key from the environment", (t) => {
  temporaryConfig(t);
  withApiKey(t, "mta-mcp-local-dev-key");

  assert.throws(() => loadConfig(), /old example key/);
});

test("rejects an empty environment key", (t) => {
  temporaryConfig(t);
  withApiKey(t, "");

  assert.throws(() => loadConfig(), /set but empty/);
});

test("rejects a key with characters that are unsafe for meta.xml", (t) => {
  temporaryConfig(t);
  withApiKey(t, "not safe <key>");

  assert.throws(() => loadConfig(), /may only contain/);
});
