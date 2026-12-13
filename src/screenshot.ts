import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { firstResultValue, runClientCode } from "./bridge.js";
import { projectRoot, type Config } from "./config.js";
import { captureDesktopScreenshot, focusWindow } from "./desktop.js";
import { luaString } from "./lua.js";
import { sleep } from "./time.js";

export interface ScreenshotOptions {
  path?: string;
  method?: "auto" | "client" | "desktop";
  focus?: boolean;
}

export interface ScreenshotResult {
  path: string;
  source: "client" | "desktop";
  width?: number;
  height?: number;
  brightness?: number;
  method?: "PrintWindow" | "CopyFromScreen";
  window?: string;
  bytes?: number;
  clientPath?: string;
  clientError?: string;
}

function waitForFile(filePath: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve) => {
    const check = () => {
      if (existsSync(filePath)) {
        resolve(true);
        return;
      }

      if (Date.now() >= deadline) {
        resolve(false);
        return;
      }

      setTimeout(check, 100);
    };

    check();
  });
}

/**
 * Captures the game to a PNG. A client-side takeScreenshot is attempted first
 * when it exists; otherwise the Windows game window is captured.
 */
export async function takeScreenshot(config: Config, options: ScreenshotOptions): Promise<ScreenshotResult> {
  const targetPath = options.path
    ? path.resolve(options.path)
    : path.join(projectRoot, "screenshots", `mta-${Date.now()}.png`);
  const method = options.method ?? "auto";
  const shouldFocus = options.focus !== false;
  let clientError: string | undefined;

  if (method !== "desktop") {
    try {
      const typeResponse = await runClientCode(config, "return type(takeScreenshot)");
      const isFunction = firstResultValue(typeResponse) === "function";

      if (isFunction) {
        if (shouldFocus) {
          await focusWindow(config);
        }

        const clientFileName = path.basename(targetPath);
        const shotResponse = await runClientCode(
          config,
          `local result = takeScreenshot(${luaString(clientFileName)}); return tostring(result)`,
        );
        const clientPathValue = firstResultValue(shotResponse);

        const candidates: string[] = [];
        if (clientPathValue && clientPathValue !== "nil") {
          candidates.push(clientPathValue);
        }
        candidates.push(path.join(config.client.screenshotsDirectory, clientFileName));

        for (const candidate of candidates) {
          if (await waitForFile(candidate, 3000)) {
            mkdirSync(path.dirname(targetPath), { recursive: true });
            if (path.resolve(candidate) !== path.resolve(targetPath)) {
              copyFileSync(candidate, targetPath);
            }

            return {
              path: targetPath,
              source: "client",
              clientPath: candidate,
              bytes: statSync(targetPath).size,
            };
          }
        }

        clientError = "takeScreenshot ran, but the file was not found in the screenshots folder.";
      } else {
        clientError = "The client does not expose takeScreenshot.";
      }
    } catch (error) {
      clientError = error instanceof Error ? error.message : String(error);
      if (method === "client") {
        throw error;
      }
    }
  }

  if (shouldFocus) {
    try {
      await focusWindow(config);
    } catch {
      // The desktop capture below will report a missing window.
    }
    await sleep(400);
  }

  if (method === "client" && clientError) {
    throw new Error(clientError);
  }

  const desktop = await captureDesktopScreenshot(config, targetPath);
  const result: ScreenshotResult = { ...desktop, source: "desktop" };

  // An auto fallback is not an error, so only surface the client note when the
  // caller explicitly asked for a client-side capture.
  if (clientError && method !== "auto") {
    result.clientError = clientError;
  }

  return result;
}
