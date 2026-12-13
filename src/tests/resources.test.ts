import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { validateResource, readResourceMeta } from "../resources.js";

function resourceWith(t: test.TestContext, files: Record<string, string>): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mta-mcp-resource-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  for (const [name, contents] of Object.entries(files)) {
    const filePath = path.join(directory, name);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, contents);
  }

  return directory;
}

const validMeta = `<meta>
    <script src="server.lua" type="server" />
</meta>`;

test("accepts a valid resource", async (t) => {
  const directory = resourceWith(t, {
    "meta.xml": validMeta,
    "server.lua": "addEventHandler('onResourceStart', resourceRoot, function() end)\n",
  });

  const validation = await validateResource(directory);

  assert.equal(validation.ok, true);
  assert.equal(validation.metaFile, true);
  assert.deepEqual(validation.luaFiles, ["server.lua"]);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.missingReferences, []);
});

test("reports Lua syntax errors with the file name", async (t) => {
  const directory = resourceWith(t, {
    "meta.xml": validMeta,
    "server.lua": "function broken(\n",
  });

  const validation = await validateResource(directory);

  assert.equal(validation.ok, false);
  assert.equal(validation.errors.length, 1);
  assert.equal(validation.errors[0].file, "server.lua");
  assert.ok(validation.errors[0].error.length > 0);
});

test("requires meta.xml", async (t) => {
  const directory = resourceWith(t, { "server.lua": "return true\n" });

  const validation = await validateResource(directory);

  assert.equal(validation.ok, false);
  assert.equal(validation.metaFile, false);
});

test("reports files referenced by meta.xml that do not exist", async (t) => {
  const directory = resourceWith(t, {
    "meta.xml": `<meta><script src="server.lua" type="server" /><script src="missing.lua" type="client" /></meta>`,
    "server.lua": "return true\n",
  });

  const validation = await validateResource(directory);

  assert.equal(validation.ok, false);
  assert.deepEqual(validation.missingReferences, ["missing.lua"]);
});

test("rejects a missing resource folder", async () => {
  await assert.rejects(() => validateResource("definitely-not-a-resource-folder"), /Resource folder not found/);
});

test("reads scripts, exports and info from meta.xml", (t) => {
  const directory = resourceWith(t, {
    "meta.xml": `<meta>
      <info author="Ada" type="script" description="Test resource" />
      <script src="server.lua" type="server" />
      <script src="client.lua" type="client" />
      <export function="runTests" type="client" />
      <export function="getValue" type="server" http="true" />
    </meta>`,
  });

  const meta = readResourceMeta(directory);

  assert.ok(meta);
  assert.equal(meta.info.author, "Ada");
  assert.deepEqual(meta.scripts, [
    { src: "server.lua", type: "server" },
    { src: "client.lua", type: "client" },
  ]);
  assert.deepEqual(meta.exports, [
    { function: "runTests", type: "client", http: false },
    { function: "getValue", type: "server", http: true },
  ]);
  assert.equal(readResourceMeta(resourceWith(t, { "server.lua": "return true" })), null);
});
