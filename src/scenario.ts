import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  executeCommand,
  listPlayers,
  restartResource,
  runClientCode,
  runServerCode,
  startResource,
  stopResource,
} from "./bridge.js";
import {
  assertBrightnessRange,
  assertFileExists,
  assertNoClientErrors,
  assertPixelColor,
  assertPositionNear,
  assertTextContains,
  filterScriptLog,
  waitForCondition,
  type LogSource,
} from "./checks.js";
import { projectRoot, type Config } from "./config.js";
import {
  clickMouse,
  focusWindow,
  getCursorPosition,
  getWindowInfo,
  keyEvent,
  mouseButton,
  moveCursorSmooth,
  typeText,
  type KeyState,
  type MouseButtonState,
} from "./desktop.js";
import { callExport, triggerEvent } from "./invocation.js";
import { readLogSince, readLogTail, snapshotLog, type LogSnapshot } from "./logs.js";
import {
  setCameraFade,
  setClientControl,
  spawnPlayer,
  walkClient,
} from "./player.js";
import { deployResource, getResourceInfo, validateResource } from "./resources.js";
import { resolveReportPath, writeJsonReport } from "./report.js";
import { takeScreenshot } from "./screenshot.js";
import { sleep } from "./time.js";

export const scenarioActions = [
  "wait",
  "focus",
  "move",
  "click",
  "mouse",
  "key",
  "type",
  "screenshot",
  "cursor",
  "window",
  "server_code",
  "client_code",
  "client_control",
  "client_walk",
  "spawn_player",
  "fade_camera",
  "wait_for",
  "assert_text",
  "assert_position",
  "assert_brightness",
  "assert_pixel",
  "assert_file",
  "assert_no_client_errors",
  "validate_resource",
  "deploy_resource",
  "resource_info",
  "call_export",
  "trigger_event",
  "command",
  "resource_start",
  "resource_stop",
  "resource_restart",
  "players",
  "logs",
  "client_logs",
  "client_script_logs",
] as const;

export const scenarioStepSchema = z.object({
  action: z.enum(scenarioActions),
  ms: z.number().int().min(0).max(60000).optional(),
  code: z.string().optional(),
  player: z.string().optional(),
  command: z.string().optional(),
  arguments: z.string().optional(),
  name: z.string().optional(),
  control: z.string().optional(),
  key: z.string().optional(),
  state: z.string().optional(),
  text: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  z: z.number().optional(),
  button: z.enum(["left", "right", "middle"]).optional(),
  double: z.boolean().optional(),
  smooth: z.boolean().optional(),
  lines: z.number().int().min(1).max(2000).optional(),
  path: z.string().optional(),
  method: z.enum(["auto", "client", "desktop"]).optional(),
  holdMs: z.number().int().min(0).max(60000).optional(),
  durationMs: z.number().int().min(1).max(60000).optional(),
  rotation: z.number().optional(),
  skin: z.number().int().min(0).optional(),
  interior: z.number().int().min(0).optional(),
  dimension: z.number().int().min(0).optional(),
  fade: z.boolean().optional(),
  timeMs: z.number().int().min(0).max(60000).optional(),
  source: z.enum(["server", "client", "client_script", "file"]).optional(),
  negative: z.boolean().optional(),
  minBrightness: z.number().optional(),
  maxBrightness: z.number().optional(),
  radius: z.number().optional(),
  timeoutMs: z.number().int().min(0).max(120000).optional(),
  intervalMs: z.number().int().min(50).max(60000).optional(),
  waitType: z.enum(["log", "player", "position", "brightness", "client_error"]).optional(),
  color: z.string().optional(),
  tolerance: z.number().int().min(0).max(255).optional(),
  sourcePath: z.string().optional(),
  restart: z.boolean().optional(),
  resource: z.string().optional(),
  exportName: z.string().optional(),
  event: z.string().optional(),
  side: z.enum(["server", "client"]).optional(),
  direction: z.enum(["local", "toClient", "toServer"]).optional(),
  eventSource: z.enum(["root", "resourceRoot", "localPlayer"]).optional(),
  args: z.array(z.unknown()).optional(),
  includeWarnings: z.boolean().optional(),
  ignore: z.string().optional(),
  errorsOnly: z.boolean().optional(),
});

export type ScenarioStep = z.infer<typeof scenarioStepSchema>;

export interface ScenarioStepOutcome {
  index: number;
  action: string;
  result?: unknown;
  error?: string;
}

export interface ScenarioArtifacts {
  screenshots: string[];
  reportPath?: string;
}

export interface ScenarioReport {
  completed: boolean;
  failedSteps: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  scenarioFile?: string;
  steps: ScenarioStepOutcome[];
  artifacts: ScenarioArtifacts;
  clientErrors: {
    count: number;
    lines: string[];
  };
}

export interface RunScenarioOptions {
  steps: ScenarioStep[];
  stopOnError?: boolean;
  failOnClientErrors?: boolean;
  reportPath?: string;
  scenarioFile?: string;
}

export interface ScenarioContext {
  clientLogStart: LogSnapshot;
  screenshots: string[];
}

function required<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Missing "${name}".`);
  }

  return value;
}

function releaseMouseButtons(): void {
  for (const button of ["left", "right", "middle"] as const) {
    try {
      mouseButton(button, "up");
    } catch {
      // Ignore release errors during cleanup.
    }
  }
}

export async function runScenarioStep(
  config: Config,
  step: ScenarioStep,
  context: ScenarioContext,
): Promise<unknown> {
  switch (step.action) {
    case "wait":
      await sleep(step.ms ?? 500);
      return { waited: step.ms ?? 500 };

    case "focus":
      return focusWindow(config);

    case "move":
      return moveCursorSmooth(config, required(step.x, "x"), required(step.y, "y"), {
        smooth: step.smooth,
        durationMs: step.durationMs,
      });

    case "click": {
      const hasPosition = step.x !== undefined && step.y !== undefined;
      return clickMouse(config, step.button ?? "left", {
        x: hasPosition ? step.x : undefined,
        y: hasPosition ? step.y : undefined,
        double: step.double,
        smooth: step.smooth,
        durationMs: step.durationMs,
      });
    }

    case "mouse":
      return mouseButton(step.button ?? "left", required(step.state, "state") as MouseButtonState);

    case "key":
      return keyEvent(
        required(step.key, "key"),
        (step.state as KeyState | undefined) ?? "press",
        step.holdMs ?? step.ms ?? 0,
      );

    case "type":
      return typeText(required(step.text, "text"));

    case "screenshot": {
      const shot = await takeScreenshot(config, { path: step.path, method: step.method });
      context.screenshots.push(shot.path);
      return shot;
    }

    case "cursor":
      return getCursorPosition();

    case "window":
      return getWindowInfo(config);

    case "server_code":
      return runServerCode(config, required(step.code, "code"));

    case "client_code":
      return runClientCode(config, required(step.code, "code"), step.player);

    case "client_control":
      return setClientControl(
        config,
        required(step.control, "control"),
        required(step.state, "state") === "down" ? "down" : "up",
        step.player,
      );

    case "client_walk":
      return walkClient(
        config,
        step.control ?? "forwards",
        step.durationMs ?? step.ms ?? 1000,
        step.player,
      );

    case "spawn_player":
      return spawnPlayer(config, {
        player: step.player,
        x: step.x,
        y: step.y,
        z: step.z,
        rotation: step.rotation,
        skin: step.skin,
        interior: step.interior,
        dimension: step.dimension,
      });

    case "fade_camera":
      return setCameraFade(config, step.fade !== false, step.timeMs ?? 1000, step.player);

    case "wait_for":
      return waitForCondition(config, {
        type: required(step.waitType, "waitType"),
        source: step.source,
        text: step.text,
        filePath: step.path,
        player: step.player,
        x: step.x,
        y: step.y,
        z: step.z,
        radius: step.radius,
        minBrightness: step.minBrightness,
        maxBrightness: step.maxBrightness,
        timeoutMs: step.timeoutMs,
        intervalMs: step.intervalMs,
        resource: step.resource,
        includeWarnings: step.includeWarnings,
        ignore: step.ignore,
      });

    case "assert_text":
      return assertTextContains(
        config,
        (step.source ?? "server") as LogSource,
        required(step.text, "text"),
        step.path,
        step.negative ?? false,
        step.lines ?? 400,
      );

    case "assert_position":
      return assertPositionNear(
        config,
        step.player,
        required(step.x, "x"),
        required(step.y, "y"),
        required(step.z, "z"),
        step.radius ?? 3,
      );

    case "assert_brightness":
      return assertBrightnessRange(config, step.minBrightness ?? 1, step.maxBrightness ?? 255);

    case "assert_pixel":
      return assertPixelColor(
        required(step.path, "path"),
        required(step.x, "x"),
        required(step.y, "y"),
        required(step.color, "color"),
        step.tolerance ?? 0,
      );

    case "assert_file":
      return assertFileExists(required(step.path, "path"));

    case "assert_no_client_errors":
      return assertNoClientErrors(config, context.clientLogStart.offset, {
        resource: step.resource,
        includeWarnings: step.includeWarnings,
        ignore: step.ignore,
      });

    case "validate_resource":
      return validateResource(required(step.sourcePath, "sourcePath"));

    case "deploy_resource":
      return deployResource(config, required(step.sourcePath, "sourcePath"), {
        name: step.name,
        restart: step.restart,
      });

    case "resource_info":
      return getResourceInfo(config, required(step.resource ?? step.name, "resource"));

    case "call_export":
      return callExport(config, {
        resource: required(step.resource ?? step.name, "resource"),
        exportName: required(step.exportName, "exportName"),
        side: step.side ?? "client",
        args: step.args,
        player: step.player,
      });

    case "trigger_event":
      return triggerEvent(config, {
        event: required(step.event, "event"),
        side: step.side ?? "server",
        direction: step.direction,
        resource: step.resource,
        source: step.eventSource,
        player: step.player,
        args: step.args,
      });

    case "command":
      return executeCommand(config, required(step.command, "command"), step.player, step.arguments);

    case "resource_start":
      return startResource(config, required(step.name, "name"));

    case "resource_stop":
      return stopResource(config, required(step.name, "name"));

    case "resource_restart":
      return restartResource(config, required(step.name, "name"));

    case "players":
      return listPlayers(config);

    case "logs":
      return readLogTail(config.server.logFile, step.lines ?? 100);

    case "client_logs":
      return readLogTail(config.client.consoleLogFile, step.lines ?? 100);

    case "client_script_logs": {
      const text = readLogTail(config.client.scriptLogFile, step.lines ?? 200);
      const lines = step.errorsOnly
        ? filterScriptLog(
            text,
            {
              resource: step.resource,
              includeWarnings: step.includeWarnings,
              ignore: step.ignore,
              text: step.text,
            },
            { errorsOnly: true },
          )
        : filterScriptLog(text, {
            resource: step.resource,
            includeWarnings: step.includeWarnings,
            ignore: step.ignore,
            text: step.text,
          });

      return {
        file: config.client.scriptLogFile,
        count: lines.length,
        lines,
      };
    }

    default:
      throw new Error(`Unknown scenario action: ${String(step.action)}`);
  }
}

/** Runs an ordered scenario and optionally writes a JSON report. */
export async function runScenario(
  config: Config,
  options: RunScenarioOptions,
): Promise<ScenarioReport> {
  const startedAt = new Date();
  const context: ScenarioContext = {
    clientLogStart: snapshotLog(config.client.scriptLogFile),
    screenshots: [],
  };
  const results: ScenarioStepOutcome[] = [];
  const shouldStop = options.stopOnError !== false;
  let failedSteps = 0;

  for (let index = 0; index < options.steps.length; index++) {
    const step = options.steps[index];

    try {
      results.push({
        index,
        action: step.action,
        result: await runScenarioStep(config, step, context),
      });
    } catch (error) {
      failedSteps++;
      results.push({
        index,
        action: step.action,
        error: error instanceof Error ? error.message : String(error),
      });

      if (shouldStop) {
        releaseMouseButtons();
        break;
      }
    }
  }

  const clientErrorText = readLogSince(config.client.scriptLogFile, context.clientLogStart.offset);
  const clientErrors = filterScriptLog(clientErrorText, {}, { errorsOnly: true });

  let reportPath: string | undefined;
  const finishedAt = new Date();
  const completedBySteps = failedSteps === 0;
  const completedByErrors = !(options.failOnClientErrors === true && clientErrors.length > 0);
  const report: ScenarioReport = {
    completed: completedBySteps && completedByErrors,
    failedSteps,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    scenarioFile: options.scenarioFile,
    steps: results,
    artifacts: {
      screenshots: context.screenshots,
    },
    clientErrors: {
      count: clientErrors.length,
      lines: clientErrors.slice(-50),
    },
  };

  if (options.reportPath) {
    reportPath = resolveReportPath(options.reportPath);
    report.artifacts.reportPath = reportPath;
    writeJsonReport(reportPath, report);
  }

  return report;
}

const scenarioFileSchema = z.union([
  z.array(scenarioStepSchema).min(1).max(200),
  z.object({
    name: z.string().optional(),
    steps: z.array(scenarioStepSchema).min(1).max(200),
    stopOnError: z.boolean().optional(),
    failOnClientErrors: z.boolean().optional(),
    reportPath: z.string().optional(),
  }),
]);

export interface ScenarioFileOptions {
  stopOnError?: boolean;
  failOnClientErrors?: boolean;
  reportPath?: string;
}

/** Loads a JSON scenario file, relative to the project when not absolute. */
export function loadScenarioFile(filePath: string): { filePath: string; options: RunScenarioOptions } {
  const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);

  if (!existsSync(resolved)) {
    throw new Error(`Scenario file not found: ${resolved}`);
  }

  let data: unknown;
  try {
    data = JSON.parse(readFileSync(resolved, "utf8"));
  } catch (error) {
    throw new Error(
      `Could not parse ${resolved}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const parsed = scenarioFileSchema.parse(data);
  const scenario = Array.isArray(parsed) ? { steps: parsed } : parsed;

  return {
    filePath: resolved,
    options: {
      steps: scenario.steps,
      stopOnError: scenario.stopOnError,
      failOnClientErrors: scenario.failOnClientErrors,
      reportPath: scenario.reportPath,
      scenarioFile: resolved,
    },
  };
}

/** Runs a scenario file and applies tool-call options on top of its defaults. */
export async function runScenarioFile(
  config: Config,
  filePath: string,
  overrides: ScenarioFileOptions = {},
): Promise<ScenarioReport> {
  const loaded = loadScenarioFile(filePath);

  return runScenario(config, {
    ...loaded.options,
    stopOnError: overrides.stopOnError ?? loaded.options.stopOnError,
    failOnClientErrors: overrides.failOnClientErrors ?? loaded.options.failOnClientErrors,
    reportPath: overrides.reportPath ?? loaded.options.reportPath,
    scenarioFile: loaded.filePath,
  });
}
