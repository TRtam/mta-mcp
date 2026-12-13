import { startResource } from "./bridge.js";
import { filterScriptLog } from "./checks.js";
import type { Config } from "./config.js";
import { callExport, type CallExportResult, type CallSide } from "./invocation.js";
import { readLogSince, snapshotLog } from "./logs.js";
import { getResourceInfo, type ResourceInfo } from "./resources.js";
import { writeJsonReport } from "./report.js";
import { sleep } from "./time.js";

export interface RunResourceTestsOptions {
  resource: string;
  entry?: string;
  side?: CallSide;
  args?: unknown[];
  player?: string;
  start?: boolean;
  settleMs?: number;
  failOnClientErrors?: boolean;
  clientErrorResource?: string;
  reportPath?: string;
}

export interface TestSummary {
  ok: boolean | null;
  passed?: number;
  failed?: number;
  skipped?: number;
  total?: number;
  tests?: unknown;
}

export interface ResourceTestResult {
  resource: string;
  entry: string;
  side: CallSide;
  player?: string;
  state: string;
  started: boolean;
  passed: boolean;
  summary: TestSummary | null;
  error?: string;
  exportResult: CallExportResult | null;
  clientErrors: {
    count: number;
    lines: string[];
  };
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  reportPath?: string;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  return undefined;
}

/**
 * Extracts pass/fail counts from the table a test export usually returns.
 * Returns null when the value does not look like a test summary.
 */
export function summarizeTestResult(value: unknown): TestSummary | null {
  if (typeof value === "boolean") {
    return { ok: value };
  }

  if (typeof value === "string") {
    const lower = value.toLowerCase();
    if (/\b(fail|failed|error)\b/.test(lower)) {
      return { ok: false };
    }
    if (/\b(pass|passed|ok|success)\b/.test(lower)) {
      return { ok: true };
    }
    return null;
  }

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const testList = Array.isArray(record.tests)
    ? record.tests
    : Array.isArray(record.results)
      ? record.results
      : undefined;

  let derivedPassed: number | undefined;
  let derivedFailed: number | undefined;

  if (testList) {
    derivedPassed = 0;
    derivedFailed = 0;

    for (const test of testList) {
      if (typeof test === "boolean") {
        if (test) derivedPassed++;
        else derivedFailed++;
        continue;
      }

      if (test !== null && typeof test === "object") {
        const entry = test as Record<string, unknown>;
        const status =
          typeof entry.passed === "boolean"
            ? entry.passed
            : typeof entry.ok === "boolean"
              ? entry.ok
              : typeof entry.success === "boolean"
                ? entry.success
                : undefined;

        if (status === true) {
          derivedPassed++;
        } else if (status === false || entry.error !== undefined) {
          derivedFailed++;
        }
      }
    }
  }

  const passedIsBoolean = typeof record.passed === "boolean" ? record.passed : undefined;
  const passedCount =
    asNumber(record.passed) ??
    asNumber(record.passedCount) ??
    asNumber(record.passCount) ??
    derivedPassed;
  const failedCount = asNumber(record.failed) ?? derivedFailed;
  const skippedCount = asNumber(record.skipped) ?? asNumber(record.skipCount) ?? 0;
  const totalCount =
    asNumber(record.total) ??
    asNumber(record.testCount) ??
    (testList ? testList.length : undefined) ??
    (passedCount !== undefined || failedCount !== undefined
      ? (passedCount ?? 0) + (failedCount ?? 0) + skippedCount
      : undefined);

  let ok: boolean | null = null;

  if (typeof record.ok === "boolean") {
    ok = record.ok;
  } else if (typeof record.success === "boolean") {
    ok = record.success;
  } else if (passedIsBoolean !== undefined) {
    ok = passedIsBoolean;
  } else if (failedCount !== undefined) {
    ok = failedCount === 0;
  } else if (passedCount !== undefined && totalCount !== undefined) {
    ok = passedCount === totalCount;
  } else if (derivedFailed !== undefined) {
    ok = derivedFailed === 0;
  }

  if (
    ok === null &&
    passedCount === undefined &&
    failedCount === undefined &&
    testList === undefined
  ) {
    return null;
  }

  return {
    ok,
    passed: passedCount,
    failed: failedCount,
    skipped: skippedCount,
    total: totalCount,
    tests: testList,
  };
}

function chooseSide(info: ResourceInfo, entry: string, requested?: CallSide): CallSide {
  if (requested) {
    return requested;
  }

  const declared = info.meta?.exports.filter((item) => item.function === entry) ?? [];

  if (declared.some((item) => item.type === "client")) {
    return "client";
  }

  if (declared.some((item) => item.type === "server")) {
    return "server";
  }

  if (info.runtimeExports.includes(entry)) {
    return "client";
  }

  const available = info.meta?.exports.map((item) => `${item.function} (${item.type})`).join(", ");
  throw new Error(
    `Export "${entry}" is not declared by "${info.name}".` +
      (available ? ` Available exports: ${available}.` : ""),
  );
}

function availableExports(info: ResourceInfo): string {
  const declared = info.meta?.exports.map((item) => `${item.function} (${item.type})`) ?? [];
  return declared.length > 0 ? declared.join(", ") : "none";
}

/**
 * Runs a resource's test export in the real client/server, captures client Lua
 * errors and turns the returned table into a pass/fail result.
 */
export async function runResourceTests(
  config: Config,
  options: RunResourceTestsOptions,
): Promise<ResourceTestResult> {
  const entry = options.entry ?? "runTests";
  const startedAt = new Date();
  const clientLogStart = snapshotLog(config.client.scriptLogFile);
  let info = await getResourceInfo(config, options.resource);

  if (!info.exists) {
    throw new Error(`Resource folder not found: ${info.path}`);
  }

  if (!info.bridgeReachable) {
    throw new Error(
      "The bridge is not reachable, so the resource cannot be tested. Start the server first.",
    );
  }

  if (info.state === "missing") {
    throw new Error(
      `The server has not scanned "${options.resource}" yet. Deploy it with mta_deploy_resource or restart the server.`,
    );
  }

  const side = chooseSide(info, entry, options.side);
  let started = false;

  if (options.start !== false && info.state !== "running") {
    const response = await startResource(config, options.resource);
    if (response.started !== true) {
      throw new Error(
        `Could not start "${options.resource}". Current state: ${info.state}. Available exports: ${availableExports(info)}`,
      );
    }

    started = true;
    await sleep(750);
    info = await getResourceInfo(config, options.resource);
  }

  let exportResult: CallExportResult | null = null;
  let callError: string | undefined;

  try {
    exportResult = await callExport(config, {
      resource: options.resource,
      exportName: entry,
      side,
      args: options.args,
      player: options.player,
    });
  } catch (error) {
    callError = error instanceof Error ? error.message : String(error);
  }

  if ((options.settleMs ?? 500) > 0) {
    await sleep(options.settleMs ?? 500);
  }

  const errorText = readLogSince(config.client.scriptLogFile, clientLogStart.offset);
  const clientErrors = filterScriptLog(
    errorText,
    {
      resource:
        options.clientErrorResource === "*" ? undefined : options.clientErrorResource ?? options.resource,
    },
    { errorsOnly: true },
  );

  const summary = exportResult ? summarizeTestResult(exportResult.values[0]?.value) : null;
  const returnedFalse =
    exportResult?.values.length === 1 &&
    exportResult.values[0].type === "boolean" &&
    exportResult.values[0].value === false;
  const countsPassed =
    summary?.failed !== undefined ? summary.failed === 0 : summary?.ok ?? undefined;
  const summaryPassed = summary?.ok ?? countsPassed;
  const passed =
    callError === undefined &&
    !returnedFalse &&
    summaryPassed !== false &&
    (options.failOnClientErrors === false || clientErrors.length === 0);

  const finishedAt = new Date();
  const result: ResourceTestResult = {
    resource: options.resource,
    entry,
    side,
    player: options.player,
    state: info.state,
    started,
    passed,
    summary,
    error:
      callError ??
      (returnedFalse
        ? "The test export returned false. It may have thrown; check the client or server log."
        : undefined),
    exportResult,
    clientErrors: {
      count: clientErrors.length,
      lines: clientErrors.slice(-50),
    },
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
  };

  if (options.reportPath) {
    result.reportPath = writeJsonReport(options.reportPath, result);
  }

  return result;
}
