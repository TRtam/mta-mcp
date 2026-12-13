import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectRoot } from "./config.js";

export function resolveReportPath(reportPath: string): string {
  return path.isAbsolute(reportPath) ? reportPath : path.resolve(projectRoot, reportPath);
}

/** Writes a JSON report and returns the absolute path. */
export function writeJsonReport(reportPath: string, value: unknown): string {
  const resolved = resolveReportPath(reportPath);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, JSON.stringify(value, null, 2));
  return resolved;
}
