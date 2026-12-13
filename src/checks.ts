import { existsSync, statSync } from "node:fs";
import { listPlayers } from "./bridge.js";
import type { Config } from "./config.js";
import { probeWindowBrightness } from "./desktop.js";
import { getPixel } from "./images.js";
import { readLogSince, readLogTail, snapshotLog } from "./logs.js";
import { getClientPosition } from "./player.js";
import { sleep } from "./time.js";

export type LogSource = "server" | "client" | "client_script" | "file";
export type WaitType = "log" | "player" | "position" | "brightness" | "client_error";

export interface WaitForOptions {
  type: WaitType;
  source?: LogSource;
  text?: string;
  filePath?: string;
  player?: string;
  x?: number;
  y?: number;
  z?: number;
  radius?: number;
  minBrightness?: number;
  maxBrightness?: number;
  timeoutMs?: number;
  intervalMs?: number;
  resource?: string;
  includeWarnings?: boolean;
  ignore?: string;
  /** Internal: read only lines after this byte offset. */
  sinceOffset?: number;
}

export interface ScriptLogFilter {
  text?: string;
  resource?: string;
  includeWarnings?: boolean;
  ignore?: string;
}

export function logFileForSource(
  config: Config,
  source: LogSource | undefined,
  filePath?: string,
): string {
  if (source === "client") {
    return config.client.consoleLogFile;
  }

  if (source === "client_script") {
    return config.client.scriptLogFile;
  }

  if (source === "file") {
    if (!filePath) {
      throw new Error('Missing "path".');
    }

    return filePath;
  }

  return config.server.logFile;
}

export function isClientErrorLine(line: string, includeWarnings = false): boolean {
  return /\bERROR\b/i.test(line) || (includeWarnings && /\bWARNING\b/i.test(line));
}

function lineMentionsResource(line: string, resource: string): boolean {
  const lowerLine = line.toLowerCase();
  const lowerName = resource.toLowerCase();

  return (
    lowerLine.includes(`[${lowerName}]`) ||
    lowerLine.includes(`${lowerName}/`) ||
    lowerLine.includes(`${lowerName}\\`)
  );
}

/** Filters client script log lines by text, resource and severity. */
export function filterScriptLog(
  text: string,
  filter: ScriptLogFilter = {},
  options: { errorsOnly?: boolean } = {},
): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => {
      if (line.length === 0) {
        return false;
      }

      if (options.errorsOnly && !isClientErrorLine(line, filter.includeWarnings)) {
        return false;
      }

      if (filter.resource && !lineMentionsResource(line, filter.resource)) {
        return false;
      }

      if (filter.ignore && line.includes(filter.ignore)) {
        return false;
      }

      if (filter.text && !line.includes(filter.text)) {
        return false;
      }

      return true;
    });
}

export interface ClientErrorReport {
  passed: true;
  sinceOffset: number;
  errorCount: 0;
}

/**
 * Fails when the client wrote an ERROR (or WARNING) after the snapshot. This is
 * what makes a scenario notice a Lua exception that did not affect pixels.
 */
export function assertNoClientErrors(
  config: Config,
  sinceOffset: number,
  filter: ScriptLogFilter = {},
): ClientErrorReport {
  const text = readLogSince(config.client.scriptLogFile, sinceOffset);
  const errors = filterScriptLog(text, filter, { errorsOnly: true });

  if (errors.length > 0) {
    const shown = errors.slice(-20);
    throw new Error(
      `Found ${errors.length} new client script error${errors.length === 1 ? "" : "s"}:\n` +
        shown.join("\n"),
    );
  }

  return { passed: true, sinceOffset, errorCount: 0 };
}

export async function evaluateWaitCondition(
  config: Config,
  options: WaitForOptions,
): Promise<{ matched: boolean; value: unknown }> {
  switch (options.type) {
    case "log": {
      if (!options.text) {
        throw new Error('Missing "text".');
      }

      const log = readLogTail(logFileForSource(config, options.source, options.filePath), 400);
      return { matched: log.includes(options.text), value: log.includes(options.text) ? options.text : "not found yet" };
    }

    case "player": {
      const response = await listPlayers(config);
      const players = Array.isArray(response.players)
        ? (response.players as Array<{ name?: unknown }>)
        : [];
      const names = players.map((player) => String(player.name ?? ""));
      const matched = options.player ? names.includes(options.player) : names.length > 0;
      return { matched, value: names };
    }

    case "position": {
      const position = await getClientPosition(config, options.player);
      if (options.x === undefined || options.y === undefined || options.z === undefined) {
        throw new Error('Missing "x", "y" or "z".');
      }

      const distance = Math.sqrt(
        (position.x - options.x) ** 2 +
          (position.y - options.y) ** 2 +
          (position.z - options.z) ** 2,
      );
      const radius = options.radius ?? 3;
      return { matched: distance <= radius, value: { ...position, distance, radius } };
    }

    case "brightness": {
      const probe = await probeWindowBrightness(config);
      const minimum = options.minBrightness ?? 10;
      const maximum = options.maxBrightness ?? 255;
      return {
        matched: probe.brightness >= minimum && probe.brightness <= maximum,
        value: probe,
      };
    }

    case "client_error": {
      const text = readLogSince(config.client.scriptLogFile, options.sinceOffset ?? 0);
      const matches = filterScriptLog(
        text,
        {
          text: options.text,
          resource: options.resource,
          includeWarnings: options.includeWarnings,
          ignore: options.ignore,
        },
        { errorsOnly: true },
      );

      return { matched: matches.length > 0, value: matches.slice(-10) };
    }

    default:
      throw new Error(`Unknown wait type: ${String(options.type)}`);
  }
}

export interface WaitResult {
  matched: true;
  elapsedMs: number;
  type: WaitType;
  value: unknown;
}

export async function waitForCondition(config: Config, options: WaitForOptions): Promise<WaitResult> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const intervalMs = options.intervalMs ?? 500;
  const effectiveOptions =
    options.type === "client_error" && options.sinceOffset === undefined
      ? { ...options, sinceOffset: snapshotLog(config.client.scriptLogFile).offset }
      : options;
  const startedAt = Date.now();
  let lastValue: unknown = "no attempt";
  let lastError: string | undefined;

  while (true) {
    try {
      const evaluation = await evaluateWaitCondition(config, effectiveOptions);
      lastValue = evaluation.value;
      lastError = undefined;

      if (evaluation.matched) {
        return {
          matched: true,
          elapsedMs: Date.now() - startedAt,
          type: options.type,
          value: evaluation.value,
        };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(
        `Timed out after ${timeoutMs} ms waiting for ${options.type}. ` +
          `Last value: ${JSON.stringify(lastValue)}` +
          (lastError ? `. Last error: ${lastError}` : ""),
      );
    }

    await sleep(intervalMs);
  }
}

export function parseColor(value: string): { r: number; g: number; b: number } {
  const match = value.trim().match(/^#?([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/);

  if (!match) {
    throw new Error(`Colour "${value}" is not in #RRGGBB format.`);
  }

  return {
    r: Number.parseInt(match[1], 16),
    g: Number.parseInt(match[2], 16),
    b: Number.parseInt(match[3], 16),
  };
}

export function assertTextContains(
  config: Config,
  source: LogSource,
  text: string,
  filePath?: string,
  negative = false,
  lines = 400,
): { passed: true; source: LogSource; text: string } {
  const log = readLogTail(logFileForSource(config, source, filePath), lines);
  const found = log.includes(text);

  if (negative ? found : !found) {
    throw new Error(
      `Expected ${negative ? "not to find" : "to find"} "${text}" in the ${source} log, but ` +
        (negative ? "it is there." : "it is missing."),
    );
  }

  return { passed: true, source, text };
}

export async function assertPositionNear(
  config: Config,
  player: string | undefined,
  x: number,
  y: number,
  z: number,
  radius: number,
): Promise<{ passed: true; distance: number; position: unknown }> {
  const position = await getClientPosition(config, player);
  const distance = Math.sqrt((position.x - x) ** 2 + (position.y - y) ** 2 + (position.z - z) ** 2);

  if (distance > radius) {
    throw new Error(
      `Player is ${distance.toFixed(2)} units from ${x},${y},${z}; the limit is ${radius}. ` +
        `Position: ${position.raw}`,
    );
  }

  return { passed: true, distance, position };
}

export async function assertBrightnessRange(
  config: Config,
  minimum: number,
  maximum: number,
): Promise<{ passed: true; brightness: number; method: string }> {
  const probe = await probeWindowBrightness(config);

  if (probe.brightness < minimum || probe.brightness > maximum) {
    throw new Error(
      `Window brightness is ${probe.brightness}; expected between ${minimum} and ${maximum}.`,
    );
  }

  return { passed: true, brightness: probe.brightness, method: probe.method };
}

export function assertPixelColor(
  filePath: string,
  x: number,
  y: number,
  color: string,
  tolerance: number,
): { passed: true; pixel: unknown; expected: unknown } {
  const pixel = getPixel(filePath, x, y);
  const expected = parseColor(color);
  const deltas = [
    Math.abs(pixel.r - expected.r),
    Math.abs(pixel.g - expected.g),
    Math.abs(pixel.b - expected.b),
  ];

  if (Math.max(...deltas) > tolerance) {
    throw new Error(
      `Pixel ${x},${y} is rgb(${pixel.r},${pixel.g},${pixel.b}); expected rgb(${expected.r},${expected.g},${expected.b}) within tolerance ${tolerance}.`,
    );
  }

  return { passed: true, pixel, expected };
}

export function assertFileExists(filePath: string): { passed: true; path: string; bytes: number } {
  if (!existsSync(filePath)) {
    throw new Error(`File does not exist: ${filePath}`);
  }

  return { passed: true, path: filePath, bytes: statSync(filePath).size };
}
