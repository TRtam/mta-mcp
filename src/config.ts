import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ServerConfig {
  directory: string;
  executable: string;
  port: number;
  logFile: string;
  resourceName: string;
}

export interface ClientConfig {
  executable: string;
  processNames: string[];
  screenshotsDirectory: string;
  consoleLogFile: string;
  scriptLogFile: string;
}

export interface BridgeConfig {
  host: string;
  port: number;
  apiKey: string;
  resourceName: string;
  timeoutMs: number;
  clientTimeoutMs: number;
}

export interface DesktopConfig {
  smoothCursor: boolean;
  smoothCursorMs: number;
}

export interface Config {
  server: ServerConfig;
  client: ClientConfig;
  bridge: BridgeConfig;
  desktop: DesktopConfig;
}

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));

/** The project root, also used to find the bridge resource. */
export const projectRoot = path.resolve(moduleDirectory, "..");

const defaultServerDirectory = "C:\\Program Files (x86)\\MTA San Andreas 1.6\\server";

const defaults: Config = {
  server: {
    directory: defaultServerDirectory,
    executable: "mta-server64.exe",
    port: 22003,
    logFile: path.join(defaultServerDirectory, "mods", "deathmatch", "logs", "server.log"),
    resourceName: "mtamcpbridge",
  },
  client: {
    executable: "C:\\Program Files (x86)\\MTA San Andreas 1.6\\Multi Theft Auto.exe",
    processNames: ["gta_sa.exe", "Multi Theft Auto.exe"],
    screenshotsDirectory: "C:\\Program Files (x86)\\MTA San Andreas 1.6\\screenshots",
    consoleLogFile: "C:\\Program Files (x86)\\MTA San Andreas 1.6\\MTA\\logs\\console.log",
    scriptLogFile: "C:\\Program Files (x86)\\MTA San Andreas 1.6\\MTA\\logs\\clientscript.log",
  },
  bridge: {
    host: "127.0.0.1",
    port: 22005,
    apiKey: "",
    resourceName: "mtamcpbridge",
    timeoutMs: 10000,
    clientTimeoutMs: 20000,
  },
  desktop: {
    smoothCursor: true,
    smoothCursorMs: 200,
  },
};

const legacyApiKey = "mta-mcp-local-dev-key";
const safeApiKey = /^[A-Za-z0-9._~-]+$/;

interface RawConfig {
  server?: Partial<ServerConfig>;
  client?: Partial<ClientConfig>;
  bridge?: Partial<BridgeConfig>;
  desktop?: Partial<DesktopConfig>;
}

function readConfigFile(filePath: string): RawConfig {
  if (!existsSync(filePath)) {
    return {};
  }

  try {
    const text = readFileSync(filePath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, "")) as RawConfig;
  } catch (error) {
    throw new Error(`Could not parse ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function numberFromEnv(name: string): number | undefined {
  const value = process.env[name];
  if (value === undefined) {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a number, got "${value}"`);
  }

  return parsed;
}

function saveApiKey(filePath: string, raw: RawConfig, apiKey: string): void {
  const bridge = raw.bridge && typeof raw.bridge === "object" ? raw.bridge : {};
  const next: RawConfig = { ...raw, bridge: { ...bridge, apiKey } };

  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  } catch (error) {
    throw new Error(
      `Could not save the generated bridge API key to ${filePath}: ` +
        (error instanceof Error ? error.message : String(error)),
    );
  }
}

/** Reads mcp.config.json and applies MTA_MCP_* environment overrides. */
export function loadConfig(): Config {
  const filePath = process.env.MTA_MCP_CONFIG ?? path.join(projectRoot, "mcp.config.json");
  const raw = readConfigFile(filePath);

  const server = { ...defaults.server, ...raw.server };
  const client = { ...defaults.client, ...raw.client };
  const bridge = { ...defaults.bridge, ...raw.bridge };
  const desktop = { ...defaults.desktop, ...raw.desktop };

  if (server.logFile === defaults.server.logFile && server.directory !== defaults.server.directory) {
    server.logFile = path.join(server.directory, "mods", "deathmatch", "logs", "server.log");
  }

  if (process.env.MTA_MCP_SERVER_DIR !== undefined) {
    server.directory = process.env.MTA_MCP_SERVER_DIR;
  }
  if (process.env.MTA_MCP_SERVER_EXE !== undefined) {
    server.executable = process.env.MTA_MCP_SERVER_EXE;
  }
  if (process.env.MTA_MCP_SERVER_PORT !== undefined) {
    server.port = Number(process.env.MTA_MCP_SERVER_PORT);
  }
  if (process.env.MTA_MCP_LOG_FILE !== undefined) {
    server.logFile = process.env.MTA_MCP_LOG_FILE;
  }
  if (process.env.MTA_MCP_RESOURCE_NAME !== undefined) {
    server.resourceName = process.env.MTA_MCP_RESOURCE_NAME;
  }

  if (process.env.MTA_MCP_CLIENT_EXE !== undefined) {
    client.executable = process.env.MTA_MCP_CLIENT_EXE;
  }
  if (process.env.MTA_MCP_CLIENT_PROCESSES !== undefined) {
    client.processNames = process.env.MTA_MCP_CLIENT_PROCESSES.split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
  }
  if (process.env.MTA_MCP_SCREENSHOTS_DIR !== undefined) {
    client.screenshotsDirectory = process.env.MTA_MCP_SCREENSHOTS_DIR;
  }
  if (process.env.MTA_MCP_CLIENT_LOG !== undefined) {
    client.consoleLogFile = process.env.MTA_MCP_CLIENT_LOG;
  }
  if (process.env.MTA_MCP_CLIENT_SCRIPT_LOG !== undefined) {
    client.scriptLogFile = process.env.MTA_MCP_CLIENT_SCRIPT_LOG;
  }

  if (process.env.MTA_MCP_BRIDGE_HOST !== undefined) {
    bridge.host = process.env.MTA_MCP_BRIDGE_HOST;
  }
  const bridgePort = numberFromEnv("MTA_MCP_BRIDGE_PORT");
  if (bridgePort !== undefined) {
    bridge.port = bridgePort;
  }

  const envApiKey = process.env.MTA_MCP_API_KEY;
  if (envApiKey !== undefined) {
    if (envApiKey.length === 0) {
      throw new Error("MTA_MCP_API_KEY is set but empty.");
    }
    if (envApiKey === legacyApiKey) {
      throw new Error("MTA_MCP_API_KEY uses the old example key. Set a random key instead.");
    }
    if (!safeApiKey.test(envApiKey)) {
      throw new Error("MTA_MCP_API_KEY may only contain letters, digits, dot, underscore, tilde or dash.");
    }
    bridge.apiKey = envApiKey;
  } else if (typeof bridge.apiKey !== "string" || bridge.apiKey.length === 0 || bridge.apiKey === legacyApiKey) {
    bridge.apiKey = randomBytes(32).toString("hex");
    saveApiKey(filePath, raw, bridge.apiKey);
    console.error(`Generated a new bridge API key in ${filePath}`);
  } else if (!safeApiKey.test(bridge.apiKey)) {
    throw new Error("bridge.apiKey may only contain letters, digits, dot, underscore, tilde or dash.");
  }

  if (process.env.MTA_MCP_BRIDGE_RESOURCE !== undefined) {
    bridge.resourceName = process.env.MTA_MCP_BRIDGE_RESOURCE;
  }
  const bridgeTimeout = numberFromEnv("MTA_MCP_TIMEOUT_MS");
  if (bridgeTimeout !== undefined) {
    bridge.timeoutMs = bridgeTimeout;
  }
  const clientTimeout = numberFromEnv("MTA_MCP_CLIENT_TIMEOUT_MS");
  if (clientTimeout !== undefined) {
    bridge.clientTimeoutMs = clientTimeout;
  }

  if (process.env.MTA_MCP_CURSOR_SMOOTH !== undefined) {
    const value = process.env.MTA_MCP_CURSOR_SMOOTH.trim().toLowerCase();
    if (value === "1" || value === "true" || value === "on" || value === "yes") {
      desktop.smoothCursor = true;
    } else if (value === "0" || value === "false" || value === "off" || value === "no") {
      desktop.smoothCursor = false;
    } else {
      throw new Error(`MTA_MCP_CURSOR_SMOOTH must be a boolean, got "${process.env.MTA_MCP_CURSOR_SMOOTH}"`);
    }
  }
  const smoothCursorMs = numberFromEnv("MTA_MCP_CURSOR_SMOOTH_MS");
  if (smoothCursorMs !== undefined) {
    desktop.smoothCursorMs = smoothCursorMs;
  }

  if (typeof desktop.smoothCursor !== "boolean") {
    throw new Error("desktop.smoothCursor must be a boolean.");
  }
  if (!Number.isFinite(desktop.smoothCursorMs) || desktop.smoothCursorMs < 0 || desktop.smoothCursorMs > 10000) {
    throw new Error("desktop.smoothCursorMs must be a number between 0 and 10000.");
  }

  return { server, client, bridge, desktop };
}
