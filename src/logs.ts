import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";

const maximumBytes = 256 * 1024;

export interface LogSnapshot {
  filePath: string;
  offset: number;
  capturedAtMs: number;
}

/** Remembers the current end of a log so later calls can read only new lines. */
export function snapshotLog(filePath: string): LogSnapshot {
  const offset = existsSync(filePath) ? statSync(filePath).size : 0;
  return { filePath, offset, capturedAtMs: Date.now() };
}

/**
 * Reads the part of a log written after a snapshot. If the file shrank, it was
 * rotated or truncated, so the read starts from the beginning.
 */
export function readLogSince(filePath: string, offset: number): string {
  if (!existsSync(filePath)) {
    return "";
  }

  const fileSize = statSync(filePath).size;
  let start = fileSize < offset ? 0 : offset;
  start = Math.max(start, fileSize - maximumBytes);

  const length = fileSize - start;
  if (length <= 0) {
    return "";
  }

  const buffer = Buffer.alloc(length);
  const descriptor = openSync(filePath, "r");

  try {
    readSync(descriptor, buffer, 0, length, start);
  } finally {
    closeSync(descriptor);
  }

  return buffer.toString("utf8");
}

/** Returns the last lines of a text file, or an empty string when it does not exist. */
export function readLogTail(filePath: string, lineCount: number): string {
  if (!existsSync(filePath)) {
    return "";
  }

  const fileSize = statSync(filePath).size;
  const start = Math.max(0, fileSize - maximumBytes);
  const length = fileSize - start;

  if (length === 0) {
    return "";
  }

  const buffer = Buffer.alloc(length);
  const descriptor = openSync(filePath, "r");

  try {
    readSync(descriptor, buffer, 0, length, start);
  } finally {
    closeSync(descriptor);
  }

  const lines = buffer.toString("utf8").split(/\r?\n/);
  return lines.slice(Math.max(0, lines.length - lineCount)).join("\n");
}
