import type { Config } from "./config.js";

export interface BridgeResponse {
  ok?: boolean;
  error?: string;
  [key: string]: unknown;
}

/** Calls our bridge resource over MTA's HTTP interface. */
export async function callBridge(
  config: Config,
  payload: Record<string, unknown>,
  timeoutMs?: number,
): Promise<BridgeResponse> {
  const url = `http://${config.bridge.host}:${config.bridge.port}/${config.bridge.resourceName}/call/httpCall`;
  const body = JSON.stringify([JSON.stringify(payload)]);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "api-key": config.bridge.apiKey,
      },
      body,
      signal: AbortSignal.timeout(timeoutMs ?? config.bridge.timeoutMs),
    });
  } catch (error) {
    throw new Error(
      `Could not reach the MTA bridge at ${config.bridge.host}:${config.bridge.port}. ` +
        "Is the server running, the bridge resource started, and the ACL right resource." +
        `${config.bridge.resourceName}.http granted? ` +
        `(${error instanceof Error ? error.message : String(error)})`,
    );
  }

  const text = await response.text();

  let outer: unknown;
  try {
    outer = JSON.parse(text);
  } catch {
    throw new Error(
      `The bridge answered with non-JSON (HTTP ${response.status}). ` +
        "This usually means the API key does not match or the resource is not accessible. " +
        `Response: ${text.slice(0, 500)}`,
    );
  }

  if (!response.ok) {
    throw new Error(`The bridge answered with HTTP ${response.status}: ${text.slice(0, 500)}`);
  }

  // MTA returns a JSON array of the values the exported function returned.
  // The bridge returns one JSON string, but unwrap arrays and strings until
  // an object comes out, so a single or double wrapped value is handled.
  const normalize = (value: unknown): unknown => {
    if (typeof value === "string") {
      try {
        return normalize(JSON.parse(value));
      } catch {
        return value;
      }
    }

    if (Array.isArray(value) && value.length === 1) {
      return normalize(value[0]);
    }

    return value;
  };

  const data = normalize(outer);

  if (data === null || typeof data !== "object") {
    throw new Error(`The bridge returned an unexpected value: ${String(data).slice(0, 500)}`);
  }

  const result = data as BridgeResponse;
  if (result.ok === false) {
    throw new Error(result.error ?? "The bridge reported an error without a message.");
  }

  return result;
}

export async function pingBridge(config: Config): Promise<BridgeResponse> {
  return callBridge(config, { action: "ping" }, 5000);
}

/** Returns the first string value of a bridge response, for small replies. */
export function firstResultValue(response: BridgeResponse): string | undefined {
  const results = response.results;
  if (!Array.isArray(results) || results.length === 0) {
    return undefined;
  }

  const first = results[0] as { value?: unknown };
  return first.value === undefined ? undefined : String(first.value);
}

/** Polls the bridge until it answers or the timeout passes. */
export async function waitForBridge(config: Config, timeoutMs: number): Promise<BridgeResponse> {
  const deadline = Date.now() + timeoutMs;
  let lastError: Error | undefined;

  while (Date.now() < deadline) {
    try {
      return await pingBridge(config);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  throw lastError ?? new Error("The bridge did not answer.");
}

export function runServerCode(config: Config, code: string): Promise<BridgeResponse> {
  return callBridge(config, { action: "runServer", code });
}

export async function waitForClientReady(
  config: Config,
  player?: string,
  timeoutMs = config.bridge.clientTimeoutMs,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: Error | undefined;

  while (Date.now() < deadline) {
    try {
      // The ping is a real request to the client, not a stored flag: during
      // connect, early events can be dropped before the client resource runs.
      const started = await callBridge(config, { action: "pingClient", player }, 5000);
      const requestId = started.requestId;

      if (typeof requestId !== "string") {
        throw new Error("The bridge did not return a client request id.");
      }

      const pingDeadline = Math.min(deadline, Date.now() + 3000);

      while (Date.now() < pingDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));

        try {
          const result = await callBridge(config, { action: "clientResult", requestId }, 5000);
          if (result.pending !== true) {
            return;
          }
        } catch {
          // The ping expired or the resource is not there yet; retry the ping.
          break;
        }
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  throw new Error(
    `The client did not answer a ping within ${Math.round(timeoutMs / 1000)} seconds. ` +
      "The client must be connected and the bridge resource must run its client script. " +
      (lastError ? `Last error: ${lastError.message}` : ""),
  );
}

export function runClientCode(config: Config, code: string, player?: string): Promise<BridgeResponse> {
  return waitForClientReady(config, player).then(() =>
    callBridge(config, { action: "runClient", code, player }, config.bridge.timeoutMs).then(
      async (started) => {
        const requestId = started.requestId;
        if (typeof requestId !== "string") {
          throw new Error("The bridge did not return a client request id.");
        }

        const deadline = Date.now() + config.bridge.clientTimeoutMs;

        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 150));

          const result = await callBridge(config, { action: "clientResult", requestId }, 5000);
          if (result.pending !== true) {
            return result;
          }
        }

        throw new Error(
          `The client did not answer within ${Math.round(config.bridge.clientTimeoutMs / 1000)} seconds. ` +
            "Is the client loaded and connected, and does the bridge resource run on the client?",
        );
      },
    ),
  );
}

export function executeCommand(
  config: Config,
  command: string,
  player?: string,
  args?: string,
): Promise<BridgeResponse> {
  return callBridge(config, { action: "executeCommand", command, player, arguments: args });
}

export function listPlayers(config: Config): Promise<BridgeResponse> {
  return callBridge(config, { action: "listPlayers" });
}

export function startResource(config: Config, name: string): Promise<BridgeResponse> {
  return callBridge(config, { action: "startResource", name });
}

export function stopResource(config: Config, name: string): Promise<BridgeResponse> {
  return callBridge(config, { action: "stopResource", name });
}

export function restartResource(config: Config, name: string): Promise<BridgeResponse> {
  return callBridge(config, { action: "restartResource", name });
}
