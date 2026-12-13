import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Config } from "./config.js";

interface CommandResult {
  stdout: string;
  stderr: string;
}

function runCommand(file: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }

      resolve({ stdout, stderr });
    });
  });
}

export function isPortOpen(host: string, port: number, timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let isSettled = false;

    const finish = (isOpen: boolean) => {
      if (isSettled) {
        return;
      }

      isSettled = true;
      socket.destroy();
      resolve(isOpen);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function waitForPort(host: string, port: number, timeoutMs: number, intervalMs = 500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await isPortOpen(host, port)) {
      return true;
    }

    await sleep(intervalMs);
  }

  return false;
}

// The server process this MCP started, if any.
let managedServer: ChildProcess | null = null;
let managedServerPid: number | undefined;
const serverOutput: string[] = [];

function recordServerOutput(chunk: Buffer): void {
  const text = chunk.toString("utf8");
  for (const line of text.split(/\r?\n/)) {
    if (line.length === 0) {
      continue;
    }

    serverOutput.push(line);
    if (serverOutput.length > 300) {
      serverOutput.shift();
    }
  }
}

export function getManagedServerPid(): number | undefined {
  return managedServerPid;
}

export function getServerOutput(): string[] {
  return [...serverOutput];
}

export function writeServerConsole(command: string): boolean {
  const child = managedServer;
  if (!child || child.exitCode !== null || !child.stdin?.writable) {
    return false;
  }

  child.stdin.write(`${command}\n`);
  return true;
}

function resolveServerExecutable(config: Config): string {
  const candidates = [config.server.executable, "MTA Server.exe", "mta-server64.exe", "mta-server.exe"];

  for (const candidate of candidates) {
    const fullPath = path.isAbsolute(candidate)
      ? candidate
      : path.join(config.server.directory, candidate);

    if (existsSync(fullPath)) {
      return fullPath;
    }
  }

  throw new Error(
    `MTA server executable not found. Looked for ${candidates.join(", ")} in ${config.server.directory}. ` +
      "Set server.executable in mcp.config.json.",
  );
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve(true);
      return;
    }

    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);

    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };

    child.once("exit", onExit);
  });
}

export interface LaunchServerResult {
  alreadyRunning: boolean;
  portReady: boolean;
  pid?: number;
  bridgeResourceRequested: boolean;
  output?: string[];
}

export async function launchServer(config: Config): Promise<LaunchServerResult> {
  if (await isPortOpen(config.bridge.host, config.bridge.port)) {
    return {
      alreadyRunning: true,
      portReady: true,
      pid: managedServerPid,
      bridgeResourceRequested: false,
    };
  }

  const executable = resolveServerExecutable(config);

  const child = spawn(executable, [], {
    cwd: config.server.directory,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  managedServer = child;
  managedServerPid = child.pid;

  child.stdout?.on("data", recordServerOutput);
  child.stderr?.on("data", recordServerOutput);
  child.once("exit", () => {
    managedServer = null;
    managedServerPid = undefined;
  });

  const portReady = await waitForPort(config.bridge.host, config.bridge.port, 60000, 500);
  if (!portReady) {
    const output = getServerOutput().slice(-40).join("\n");
    throw new Error(
      `The server did not open its HTTP port ${config.bridge.port} within 60 seconds.\n` +
        `Executable: ${executable}\nRecent output:\n${output}`,
    );
  }

  // The server console reads stdin, so the bridge resource can be started
  // right after the HTTP port is open. The second command accepts the rights
  // the resource asked for in meta.xml, which cannot be granted before the
  // server has seen the resource.
  const bridgeResourceRequested = writeServerConsole(`start ${config.server.resourceName}`);
  writeServerConsole(`aclrequest allow ${config.server.resourceName} all`);

  return {
    alreadyRunning: false,
    portReady: true,
    pid: child.pid,
    bridgeResourceRequested,
  };
}

export interface StopServerResult {
  stopped: boolean;
  method: "shutdown" | "taskkill" | "not-managed";
}

export async function stopServer(): Promise<StopServerResult> {
  const child = managedServer;
  if (!child || child.exitCode !== null) {
    return { stopped: false, method: "not-managed" };
  }

  if (child.stdin?.writable) {
    child.stdin.write("shutdown\n");
    if (await waitForExit(child, 10000)) {
      return { stopped: true, method: "shutdown" };
    }
  }

  await runCommand("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"]).catch(() => undefined);
  await waitForExit(child, 5000);
  return { stopped: true, method: "taskkill" };
}

export interface ClientProcess {
  name: string;
  pid: string;
}

export async function listClientProcesses(processNames: string[]): Promise<ClientProcess[]> {
  const { stdout } = await runCommand("tasklist.exe", ["/FO", "CSV", "/NH"]);
  const wantedNames = new Set(processNames.map((name) => name.toLowerCase()));
  const processes: ClientProcess[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^"([^"]+)","([^"]+)"/);
    if (!match) {
      continue;
    }

    const name = match[1];
    if (wantedNames.has(name.toLowerCase())) {
      processes.push({ name, pid: match[2] });
    }
  }

  return processes;
}

export async function waitForClientProcess(processNames: string[], timeoutMs: number): Promise<ClientProcess[]> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const processes = await listClientProcesses(processNames);
    if (processes.length > 0) {
      return processes;
    }

    await sleep(1000);
  }

  return [];
}

export interface LaunchClientResult {
  url: string;
  started: boolean;
  processes: ClientProcess[];
}

export async function launchClient(config: Config): Promise<LaunchClientResult> {
  const url = `mtasa://127.0.0.1:${config.server.port}`;
  const escapedUrl = url.replace(/'/g, "''");

  await runCommand("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `Start-Process '${escapedUrl}'`,
  ]);

  const processes = await waitForClientProcess(config.client.processNames, 20000);

  return { url, started: true, processes };
}

export interface StopClientResult {
  killed: string[];
}

export async function stopClient(config: Config): Promise<StopClientResult> {
  const killed: string[] = [];

  for (const processName of config.client.processNames) {
    try {
      await runCommand("taskkill.exe", ["/IM", processName, "/F"]);
      killed.push(processName);
    } catch {
      // The process was not running, or taskkill refused. Keep going.
    }
  }

  return { killed };
}

export interface Status {
  httpPortOpen: boolean;
  managedServerPid?: number;
  clientProcesses: ClientProcess[];
}

export async function getStatus(config: Config): Promise<Status> {
  const [httpPortOpen, clientProcesses] = await Promise.all([
    isPortOpen(config.bridge.host, config.bridge.port),
    listClientProcesses(config.client.processNames),
  ]);

  return {
    httpPortOpen,
    managedServerPid,
    clientProcesses,
  };
}
