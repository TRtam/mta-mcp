import { firstResultValue, runClientCode, runServerCode, type BridgeResponse } from "./bridge.js";
import type { Config } from "./config.js";
import { parseMtaJson } from "./json.js";
import { luaLongString, luaString } from "./lua.js";

export type CallSide = "server" | "client";
export type EventDirection = "local" | "toClient" | "toServer";
export type EventSource = "root" | "resourceRoot" | "localPlayer";

export interface CallExportOptions {
  resource: string;
  exportName: string;
  side: CallSide;
  args?: unknown[];
  player?: string;
}

export interface ExportValue {
  type: string;
  value: unknown;
  raw?: string;
}

export interface CallExportResult {
  resource: string;
  exportName: string;
  side: CallSide;
  values: ExportValue[];
}

export interface TriggerEventOptions {
  event: string;
  side: CallSide;
  direction?: EventDirection;
  resource?: string;
  source?: EventSource;
  player?: string;
  args?: unknown[];
}

export interface TriggerEventResult {
  event: string;
  side: CallSide;
  direction: EventDirection;
  source: EventSource;
  triggered: boolean;
  broadcast?: boolean;
  player?: string;
}

function argsCode(args: unknown[] | undefined): string {
  const json = JSON.stringify({ args: args ?? [] });
  return `local parsed = fromJSON(${luaLongString(json)}) or {}
local args = {}
if type(parsed) == "table" and type(parsed.args) == "table" then args = parsed.args end`;
}

function resourceGuard(resource: string): string {
  return `local target = getResourceFromName(${luaString(resource)})
if not target then return { ok = false, error = "resource not found: " .. ${luaString(resource)} } end`;
}

function sourceExpression(
  side: CallSide,
  resource: string | undefined,
  source: EventSource | undefined,
  direction: EventDirection,
): string {
  if (source === "root") {
    return "root";
  }

  if (source === "localPlayer") {
    if (side !== "client") {
      throw new Error('The "localPlayer" event source is only available on the client.');
    }

    return "localPlayer";
  }

  if (source === "resourceRoot") {
    if (resource) {
      return `(getResourceRootElement(target) or root)`;
    }

    return side === "client" ? "resourceRoot" : "root";
  }

  // A client-to-server event with a client-side resource root would not map to
  // the server element, so localPlayer is the useful default there.
  if (direction === "toServer") {
    return "localPlayer";
  }

  if (resource) {
    return `(getResourceRootElement(target) or root)`;
  }

  return side === "client" ? "localPlayer" : "root";
}

function parseWrapper(response: BridgeResponse, label: string): Record<string, unknown> {
  const raw = firstResultValue(response);

  if (!raw) {
    throw new Error(`${label} returned no result.`);
  }

  let parsed: unknown;
  try {
    parsed = parseMtaJson(raw);
  } catch {
    throw new Error(`${label} returned an unexpected value: ${raw.slice(0, 500)}`);
  }

  if (parsed === null || typeof parsed !== "object") {
    throw new Error(`${label} returned an unexpected value: ${raw.slice(0, 500)}`);
  }

  const result = parsed as Record<string, unknown>;
  if (result.ok !== true) {
    throw new Error(String(result.error ?? `${label} failed without a message.`));
  }

  return result;
}

/** Builds the Lua used by callExport; exported for unit tests. */
export function buildCallExportCode(options: CallExportOptions): string {
  return `${argsCode(options.args)}
if type(args) ~= "table" then return { ok = false, error = "args must be an array" } end
${resourceGuard(options.resource)}
if type(getResourceExportedFunctions) == "function" then
    local exported = getResourceExportedFunctions(target) or {}
    local found = false
    for _, name in ipairs(exported) do
        if name == ${luaString(options.exportName)} then
            found = true
            break
        end
    end
    if not found then
        return { ok = false, error = "export not declared: " .. ${luaString(options.exportName)} }
    end
end
local results = { pcall(call, target, ${luaString(options.exportName)}, unpack(args)) }
if not results[1] then
    return { ok = false, error = tostring(results[2]) }
end
local values = {}
for index = 2, table.maxn(results) do
    local value = results[index]
    local kind = type(value)
    if isElement(value) then
        value = "element:" .. getElementType(value)
    elseif kind == "table" then
        value = toJSON(value) or tostring(value)
    end
    values[#values + 1] = { value = value, type = kind }
end
return { ok = true, values = values }`;
}

/** Calls an exported resource function through MTA's call(). */
export async function callExport(
  config: Config,
  options: CallExportOptions,
): Promise<CallExportResult> {
  const code = buildCallExportCode(options);
  const response =
    options.side === "server"
      ? await runServerCode(config, code)
      : await runClientCode(config, code, options.player);
  const parsed = parseWrapper(response, "call_export");
  const rawValues = Array.isArray(parsed.values) ? parsed.values : [];
  const values: ExportValue[] = rawValues.map((entry) => {
    const record = entry as { value?: unknown; type?: unknown };
    const type = String(record.type ?? "unknown");
    let value = record.value;

    if (type === "table" && typeof value === "string") {
      value = parseMtaJson(value);
    }

    return { type, value };
  });

  return {
    resource: options.resource,
    exportName: options.exportName,
    side: options.side,
    values,
  };
}

/** Builds the Lua used by triggerEvent; exported for unit tests. */
export function buildTriggerEventCode(options: TriggerEventOptions): string {
  const direction = options.direction ?? "local";
  const side = options.side;
  const source = sourceExpression(side, options.resource, options.source, direction);

  let body: string;

  if (direction === "toClient") {
    if (side !== "server") {
      throw new Error('"toClient" events must be triggered from the server.');
    }

    body = options.player
      ? `local target = getPlayerFromName(${luaString(options.player)})
if not isElement(target) then return { ok = false, error = "player not found: " .. ${luaString(options.player)} } end
local results = { pcall(triggerClientEvent, target, ${luaString(options.event)}, source, unpack(args)) }
if not results[1] then return { ok = false, error = tostring(results[2]) } end
return { ok = true, triggered = results[2] == true, broadcast = false }`
      : `local results = { pcall(triggerClientEvent, ${luaString(options.event)}, source, unpack(args)) }
if not results[1] then return { ok = false, error = tostring(results[2]) } end
return { ok = true, triggered = results[2] == true, broadcast = true }`;
  } else if (direction === "toServer") {
    if (side !== "client") {
      throw new Error('"toServer" events must be triggered from the client.');
    }

    body = `local results = { pcall(triggerServerEvent, ${luaString(options.event)}, source, unpack(args)) }
if not results[1] then return { ok = false, error = tostring(results[2]) } end
return { ok = true, triggered = results[2] == true }`;
  } else {
    body = `local results = { pcall(triggerEvent, ${luaString(options.event)}, source, unpack(args)) }
if not results[1] then return { ok = false, error = tostring(results[2]) } end
return { ok = true, triggered = results[2] == true }`;
  }

  return `${argsCode(options.args)}
if type(args) ~= "table" then return { ok = false, error = "args must be an array" } end
${options.resource ? resourceGuard(options.resource) : "local target = nil"}
local source = ${source}
${body}`;
}

/** Triggers a local or cross-side event with JSON arguments. */
export async function triggerEvent(
  config: Config,
  options: TriggerEventOptions,
): Promise<TriggerEventResult> {
  const direction = options.direction ?? "local";
  const code = buildTriggerEventCode(options);
  const response =
    options.side === "server"
      ? await runServerCode(config, code)
      : await runClientCode(config, code, options.player);
  const parsed = parseWrapper(response, "trigger_event");

  return {
    event: options.event,
    side: options.side,
    direction,
    source:
      options.source ??
      (direction === "toServer"
        ? "localPlayer"
        : options.resource
          ? "resourceRoot"
          : options.side === "client"
            ? "localPlayer"
            : "root"),
    triggered: parsed.triggered === true,
    broadcast: typeof parsed.broadcast === "boolean" ? parsed.broadcast : undefined,
    player: options.player,
  };
}
