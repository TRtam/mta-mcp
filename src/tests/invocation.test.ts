import assert from "node:assert/strict";
import test from "node:test";
import { Lua } from "wasmoon-lua5.1";
import {
  buildCallExportCode,
  buildTriggerEventCode,
  type TriggerEventOptions,
} from "../invocation.js";
import { luaLongString } from "../lua.js";

async function compilesAsLua51(code: string): Promise<boolean> {
  const lua = await Lua.create();

  try {
    const context = lua.ctx as unknown as Record<string, unknown>;
    context.luaSource = code;
    const result = await lua.doString(
      'local chunk, err = loadstring(luaSource); if chunk then return "ok" else return err end',
    );
    return result === "ok";
  } finally {
    lua.global.close();
  }
}

test("long strings survive Lua and JSON delimiters", () => {
  assert.equal(luaLongString("plain"), "[[plain]]");
  assert.equal(luaLongString("a]]b"), "[=[a]]b]=]");
  assert.equal(luaLongString("a]=]b"), "[[a]=]b]]");
  assert.equal(luaLongString("[true,5]"), "[=[[true,5]]=]");
});

test("builds a syntactically valid export call", async () => {
  const code = buildCallExportCode({
    resource: "SolidDx",
    exportName: "runTests",
    side: "client",
    args: [{ nested: [1, "two"] }],
  });

  assert.match(code, /getResourceFromName\("SolidDx"\)/);
  assert.match(code, /export not declared/);
  assert.match(code, /pcall\(call, target, "runTests"/);
  assert.equal(await compilesAsLua51(code), true);
});

test("builds a syntactically valid broadcast client event", async () => {
  const code = buildTriggerEventCode({
    event: "SolidDx:test",
    side: "server",
    direction: "toClient",
    resource: "SolidDx",
    args: [true, 5],
  });

  assert.match(code, /pcall\(triggerClientEvent, "SolidDx:test"/);
  assert.match(code, /getResourceRootElement\(target\)/);
  assert.equal(await compilesAsLua51(code), true);
});

test("builds a syntactically valid targeted client event", async () => {
  const code = buildTriggerEventCode({
    event: "SolidDx:test",
    side: "server",
    direction: "toClient",
    player: "Alice",
    args: [],
  });

  assert.match(code, /getPlayerFromName\("Alice"\)/);
  assert.match(code, /triggerClientEvent, target/);
  assert.equal(await compilesAsLua51(code), true);
});

test("builds a syntactically valid client-to-server event", async () => {
  const code = buildTriggerEventCode({
    event: "SolidDx:submit",
    side: "client",
    direction: "toServer",
    resource: "SolidDx",
    args: [{ value: 1 }],
  });

  assert.match(code, /triggerServerEvent/);
  assert.match(code, /local source = localPlayer/);
  assert.equal(await compilesAsLua51(code), true);
});

test("builds a syntactically valid local event on both sides", async () => {
  const server = buildTriggerEventCode({ event: "a", side: "server" });
  const client = buildTriggerEventCode({ event: "b", side: "client" });

  assert.match(server, /local source = root/);
  assert.match(client, /local source = localPlayer/);
  assert.equal(await compilesAsLua51(server), true);
  assert.equal(await compilesAsLua51(client), true);
});

test("rejects directions that belong to the other side", () => {
  const badClient: TriggerEventOptions = { event: "a", side: "client", direction: "toClient" };
  const badServer: TriggerEventOptions = { event: "a", side: "server", direction: "toServer" };

  assert.throws(() => buildTriggerEventCode(badClient), /must be triggered from the server/);
  assert.throws(() => buildTriggerEventCode(badServer), /must be triggered from the client/);
});
