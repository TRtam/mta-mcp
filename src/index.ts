import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  executeCommand,
  listPlayers,
  pingBridge,
  restartResource,
  runClientCode,
  runServerCode,
  startResource,
  stopResource,
  waitForBridge,
} from "./bridge.js";
import {
  filterScriptLog,
  waitForCondition,
} from "./checks.js";
import { loadConfig, projectRoot } from "./config.js";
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
} from "./desktop.js";
import { deployBridge } from "./deploy.js";
import { comparePngs, cropPng, getPixel } from "./images.js";
import { callExport, triggerEvent } from "./invocation.js";
import { readLogTail } from "./logs.js";
import {
  setCameraFade,
  setClientControl,
  spawnPlayer,
  walkClient,
} from "./player.js";
import {
  getManagedServerPid,
  getStatus,
  launchClient,
  launchServer,
  stopClient,
  stopServer,
  writeServerConsole,
} from "./processes.js";
import { deployResource, getResourceInfo, validateResource } from "./resources.js";
import {
  runScenario,
  runScenarioFile,
  scenarioStepSchema,
} from "./scenario.js";
import { takeScreenshot } from "./screenshot.js";
import { runResourceTests } from "./test-runner.js";

const config = loadConfig();

type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

interface TextResult {
  [key: string]: unknown;
  content: ToolContent[];
  isError?: boolean;
}

function textResult(value: unknown): TextResult {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: "text", text }] };
}

function contentResult(value: unknown, imagePaths: string[] = []): TextResult {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const content: ToolContent[] = [{ type: "text", text }];
  const maximumReturnedImages = 12;
  const existingImages = [...new Set(imagePaths)].filter((imagePath) => existsSync(imagePath));
  const shownImages = existingImages.slice(0, maximumReturnedImages);

  for (const imagePath of shownImages) {
    content.push({
      type: "image",
      data: readFileSync(imagePath).toString("base64"),
      mimeType: "image/png",
    });
  }

  if (existingImages.length > shownImages.length) {
    content.push({
      type: "text",
      text:
        `${existingImages.length - shownImages.length} more screenshot(s) were saved but not returned ` +
        "inline. Their paths are in the scenario report.",
    });
  }

  return { content };
}

function imageResult(value: unknown, imagePath: string): TextResult {
  return contentResult(value, [imagePath]);
}

function errorResult(message: string): TextResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

async function runTool(action: () => Promise<unknown>): Promise<TextResult> {
  try {
    return textResult(await action());
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}

function bridgeHint(): string {
  return (
    "Bridge not reachable. Deploy it with mta_deploy_bridge, then start the resource " +
    `(for example "start ${config.bridge.resourceName}" in the server console) ` +
    `and grant the ACL right resource.${config.bridge.resourceName}.http to the server's group.`
  );
}

interface ShutdownResult {
  client: unknown;
  server: unknown;
  errors: string[];
}

let shutdownInProgress: Promise<ShutdownResult> | undefined;

async function performShutdown(): Promise<ShutdownResult> {
  const errors: string[] = [];
  let client: unknown;
  let server: unknown;

  try {
    client = await stopClient(config);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`client: ${message}`);
    client = { error: message };
  }

  try {
    server = await stopServer();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`server: ${message}`);
    server = { error: message };
  }

  return { client, server, errors };
}

async function shutdownAll(): Promise<ShutdownResult> {
  if (shutdownInProgress) {
    return shutdownInProgress;
  }

  shutdownInProgress = performShutdown();

  try {
    return await shutdownInProgress;
  } finally {
    shutdownInProgress = undefined;
  }
}

async function handleSignal(signal: string): Promise<void> {
  console.error(`Received ${signal}; stopping MTA server and client.`);
  await shutdownAll();
  process.exit(0);
}

process.on("SIGINT", () => {
  void handleSignal("SIGINT");
});
process.on("SIGTERM", () => {
  void handleSignal("SIGTERM");
});

const server = new McpServer({ name: "mta-mcp", version: "0.1.0" });

server.registerTool(
  "mta_status",
  {
    title: "MTA status",
    description:
      "Reports whether the MTA server HTTP port is open, whether the bridge answers, and which client processes are running.",
    inputSchema: {},
  },
  async () =>
    runTool(async () => {
      const status = await getStatus(config);

      let bridge: unknown;
      if (status.httpPortOpen) {
        try {
          bridge = await pingBridge(config);
        } catch (error) {
          bridge = { reachable: false, error: error instanceof Error ? error.message : String(error) };
        }
      } else {
        bridge = { reachable: false, error: "The server HTTP port is closed." };
      }

      return {
        serverHttpPortOpen: status.httpPortOpen,
        managedServerPid: status.managedServerPid ?? getManagedServerPid(),
        clientProcesses: status.clientProcesses,
        bridge,
        serverDirectory: config.server.directory,
        serverPort: config.server.port,
        bridgePort: config.bridge.port,
      };
    }),
);

server.registerTool(
  "mta_server_start",
  {
    title: "Start MTA server",
    description:
      "Starts the configured MTA server if it is not running, waits for its HTTP port, asks the server console to start the bridge resource, and waits for the bridge to answer.",
    inputSchema: {},
  },
  async () =>
    runTool(async () => {
      const launch = await launchServer(config);

      let bridgeReady = false;
      let bridgeError: string | undefined;

      try {
        await waitForBridge(config, 15000);
        bridgeReady = true;
      } catch (error) {
        bridgeError = error instanceof Error ? error.message : String(error);
      }

      return {
        ...launch,
        bridgeReady,
        bridgeError,
        hint: bridgeReady ? undefined : bridgeHint(),
      };
    }),
);

server.registerTool(
  "mta_server_stop",
  {
    title: "Stop MTA server",
    description: "Shuts down the MTA server that this MCP started. It refuses to kill servers it did not start.",
    inputSchema: {},
  },
  async () => runTool(async () => stopServer()),
);

server.registerTool(
  "mta_server_console",
  {
    title: "Send server console command",
    description:
      "Writes a command to the console of the MTA server this MCP started. Useful for start/stop/refresh, ACL checks and diagnostics.",
    inputSchema: {
      command: z.string().min(1).describe("Console command, without a leading slash."),
    },
  },
  async ({ command }) =>
    runTool(async () => {
      const sent = writeServerConsole(command);
      return {
        sent,
        command,
        hint: sent ? undefined : "No managed server console is available.",
      };
    }),
);

server.registerTool(
  "mta_client_start",
  {
    title: "Start MTA client",
    description:
      "Opens mtasa://127.0.0.1:<server port>, which launches the MTA client and connects it to the local server, then waits for the game process.",
    inputSchema: {},
  },
  async () =>
    runTool(async () => {
      const launch = await launchClient(config);
      return {
        ...launch,
        hint:
          launch.processes.length > 0
            ? undefined
            : "The client process did not appear within 20 seconds. Check the client installation and the mtasa:// URL handler.",
      };
    }),
);

server.registerTool(
  "mta_client_stop",
  {
    title: "Stop MTA client",
    description: "Kills the configured MTA client processes (gta_sa.exe by default).",
    inputSchema: {},
  },
  async () => runTool(async () => stopClient(config)),
);

server.registerTool(
  "mta_run_server_code",
  {
    title: "Run server Lua",
    description:
      "Runs Lua on the MTA server. The code is a function body; use return to send a value back. Statements are allowed.",
    inputSchema: {
      code: z.string().min(1).describe("Lua function body. Use return to send a value back."),
    },
  },
  async ({ code }) => runTool(async () => runServerCode(config, code)),
);

server.registerTool(
  "mta_run_client_code",
  {
    title: "Run client Lua",
    description:
      "Runs Lua in a connected player's client. The code is a function body; use return to send a value back. Player defaults to the first online player.",
    inputSchema: {
      code: z.string().min(1).describe("Lua function body. Use return to send a value back."),
      player: z.string().optional().describe("Player name. Defaults to the first online player."),
    },
  },
  async ({ code, player }) => runTool(async () => runClientCode(config, code, player)),
);

server.registerTool(
  "mta_execute_command",
  {
    title: "Execute server command",
    description:
      "Runs a server command as a player, without typing it. Command names have no leading slash.",
    inputSchema: {
      command: z.string().min(1).describe("Command name without the leading slash."),
      arguments: z.string().optional().describe("Arguments for the command."),
      player: z.string().optional().describe("Player name. Defaults to the first online player."),
    },
  },
  async ({ command, arguments: commandArguments, player }) =>
    runTool(async () => executeCommand(config, command, player, commandArguments)),
);

server.registerTool(
  "mta_list_players",
  {
    title: "List players",
    description: "Lists the players currently connected to the server.",
    inputSchema: {},
  },
  async () => runTool(async () => listPlayers(config)),
);

server.registerTool(
  "mta_resource_start",
  {
    title: "Start resource",
    description: "Starts a resource by name.",
    inputSchema: {
      name: z.string().min(1).describe("Resource name."),
    },
  },
  async ({ name }) => runTool(async () => startResource(config, name)),
);

server.registerTool(
  "mta_resource_stop",
  {
    title: "Stop resource",
    description: "Stops a resource by name. The bridge refuses to stop itself.",
    inputSchema: {
      name: z.string().min(1).describe("Resource name."),
    },
  },
  async ({ name }) => runTool(async () => stopResource(config, name)),
);

server.registerTool(
  "mta_resource_restart",
  {
    title: "Restart resource",
    description: "Restarts a resource by name. The bridge refuses to restart itself.",
    inputSchema: {
      name: z.string().min(1).describe("Resource name."),
    },
  },
  async ({ name }) => runTool(async () => restartResource(config, name)),
);

server.registerTool(
  "mta_get_logs",
  {
    title: "Get server log",
    description: "Returns the last lines of the MTA server log file.",
    inputSchema: {
      lines: z.number().int().min(1).max(2000).optional().describe("How many lines to return. Defaults to 200."),
    },
  },
  async ({ lines }) =>
    runTool(async () => {
      const lineCount = lines ?? 200;
      const output = readLogTail(config.server.logFile, lineCount);
      return output.length > 0
        ? output
        : `The server log is empty or missing: ${config.server.logFile}`;
    }),
);

server.registerTool(
  "mta_deploy_bridge",
  {
    title: "Deploy bridge resource",
    description:
      "Copies the bridge resource into the configured MTA server resources folder and writes the configured API key into it.",
    inputSchema: {},
  },
  async () =>
    runTool(async () => {
      const result = deployBridge(config);
      return {
        ...result,
        apiKeyResource: config.bridge.resourceName,
        hint:
          "Deployed. If the server is running, start or restart the resource " +
          `with "start ${config.bridge.resourceName}" in the server console. ` +
          `The bridge also needs the ACL right resource.${config.bridge.resourceName}.http.`,
      };
    }),
);

server.registerTool(
  "mta_desktop_window",
  {
    title: "Desktop window info",
    description:
      "Lists the MTA client windows with their position, size and handle, and reports which one is in the foreground.",
    inputSchema: {},
  },
  async () => runTool(async () => getWindowInfo(config)),
);

server.registerTool(
  "mta_desktop_focus",
  {
    title: "Focus MTA window",
    description: "Brings the MTA client window to the foreground. Real keyboard and mouse input needs this first.",
    inputSchema: {},
  },
  async () => runTool(async () => focusWindow(config)),
);

server.registerTool(
  "mta_desktop_cursor",
  {
    title: "Get cursor position",
    description: "Returns the current absolute screen position of the mouse cursor.",
    inputSchema: {},
  },
  async () => runTool(async () => getCursorPosition()),
);

server.registerTool(
  "mta_desktop_move",
  {
    title: "Move mouse cursor",
    description:
      "Moves the mouse cursor to absolute screen coordinates with an ease-in-out curve. Set smooth to false or durationMs to 0 for an instant move.",
    inputSchema: {
      x: z.number().describe("Absolute screen X."),
      y: z.number().describe("Absolute screen Y."),
      smooth: z.boolean().optional().describe("Override desktop.smoothCursor for this move."),
      durationMs: z.number().int().min(0).max(10000).optional().describe("Override desktop.smoothCursorMs. 0 moves instantly."),
    },
  },
  async ({ x, y, smooth, durationMs }) =>
    runTool(async () => moveCursorSmooth(config, x, y, { smooth, durationMs })),
);

server.registerTool(
  "mta_desktop_click",
  {
    title: "Click mouse",
    description:
      "Clicks a mouse button at the current cursor position, or at the given coordinates. Coordinates move with the cursor smoothing setting. Focus the MTA window first.",
    inputSchema: {
      button: z.enum(["left", "right", "middle"]).optional().describe("Defaults to left."),
      x: z.number().optional().describe("Optional absolute screen X."),
      y: z.number().optional().describe("Optional absolute screen Y."),
      double: z.boolean().optional().describe("Double click."),
      smooth: z.boolean().optional().describe("Override desktop.smoothCursor for the move to the click."),
      durationMs: z.number().int().min(0).max(10000).optional().describe("Override desktop.smoothCursorMs. 0 moves instantly."),
    },
  },
  async ({ button, x, y, double, smooth, durationMs }) =>
    runTool(async () => {
      const hasPosition = x !== undefined && y !== undefined;
      return clickMouse(config, button ?? "left", {
        x: hasPosition ? x : undefined,
        y: hasPosition ? y : undefined,
        double,
        smooth,
        durationMs,
      });
    }),
);

server.registerTool(
  "mta_desktop_mouse",
  {
    title: "Mouse button down/up",
    description: "Holds or releases a mouse button, for dragging and holding.",
    inputSchema: {
      button: z.enum(["left", "right", "middle"]).optional().describe("Defaults to left."),
      state: z.enum(["down", "up"]),
    },
  },
  async ({ button, state }) => runTool(async () => mouseButton(button ?? "left", state)),
);

server.registerTool(
  "mta_desktop_key",
  {
    title: "Press a key",
    description:
      "Presses, holds or releases a key: letters, digits, F1-F24 or named keys such as enter, escape, space, tab, shift, ctrl, alt, up, down, left, right.",
    inputSchema: {
      key: z.string().min(1).describe("Key name, for example enter, escape, space, f8, w or 5."),
      state: z.enum(["press", "down", "up"]).optional().describe("Defaults to press."),
      holdMs: z.number().int().min(0).max(60000).optional().describe("Hold duration for a press."),
    },
  },
  async ({ key, state, holdMs }) =>
    runTool(async () => keyEvent(key, (state as KeyState | undefined) ?? "press", holdMs ?? 0)),
);

server.registerTool(
  "mta_desktop_type",
  {
    title: "Type text",
    description:
      "Types text as Unicode input into the focused window. Newlines and tabs are typed as Enter and Tab.",
    inputSchema: {
      text: z.string().min(1),
    },
  },
  async ({ text }) => runTool(async () => typeText(text)),
);

server.registerTool(
  "mta_screenshot",
  {
    title: "Screenshot MTA",
    description:
      "Takes a screenshot of the MTA client. It first tries the client's takeScreenshot function and falls back to capturing the game window. The file is copied into the project's screenshots folder.",
    inputSchema: {
      path: z.string().optional().describe("Destination file path. Defaults to screenshots/mta-<time>.png."),
      method: z.enum(["auto", "client", "desktop"]).optional().describe("Defaults to auto."),
      focus: z.boolean().optional().describe("Focus the game before capturing. Defaults to true."),
    },
  },
  async ({ path: filePath, method, focus }) => {
    try {
      const shot = (await takeScreenshot(config, { path: filePath, method, focus })) as { path: string };
      return imageResult(shot, shot.path);
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : String(error));
    }
  },
);

server.registerTool(
  "mta_screenshot_pixel",
  {
    title: "Read a screenshot pixel",
    description: "Returns the RGBA colour of one pixel of a PNG screenshot.",
    inputSchema: {
      path: z.string().min(1).describe("PNG file path."),
      x: z.number().int().min(0),
      y: z.number().int().min(0),
    },
  },
  async ({ path: filePath, x, y }) => runTool(async () => getPixel(filePath, x, y)),
);

server.registerTool(
  "mta_screenshot_crop",
  {
    title: "Crop a screenshot",
    description: "Copies a rectangular region of a PNG screenshot into a new image.",
    inputSchema: {
      path: z.string().min(1).describe("Source PNG file path."),
      x: z.number().int().min(0),
      y: z.number().int().min(0),
      width: z.number().int().min(1),
      height: z.number().int().min(1),
      destination: z.string().optional().describe("Destination path. Defaults to screenshots/crop-<time>.png."),
    },
  },
  async ({ path: sourcePath, x, y, width, height, destination }) => {
    try {
      const target = destination ?? path.join(projectRoot, "screenshots", `crop-${Date.now()}.png`);
      const result = cropPng(sourcePath, x, y, width, height, target);
      return imageResult(result, result.path);
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : String(error));
    }
  },
);

server.registerTool(
  "mta_screenshot_compare",
  {
    title: "Compare screenshots",
    description:
      "Compares two PNG screenshots pixel by pixel and reports changed pixels, fraction, mean delta and the changed bounding box.",
    inputSchema: {
      before: z.string().min(1).describe("First PNG path."),
      after: z.string().min(1).describe("Second PNG path."),
      tolerance: z.number().int().min(0).max(255).optional().describe("Per-channel difference to ignore. Defaults to 0."),
    },
  },
  async ({ before, after, tolerance }) =>
    runTool(async () => comparePngs(before, after, tolerance ?? 0)),
);

server.registerTool(
  "mta_client_logs",
  {
    title: "Client console log",
    description: "Returns the last lines of the MTA client console log.",
    inputSchema: {
      lines: z.number().int().min(1).max(2000).optional().describe("Defaults to 200."),
    },
  },
  async ({ lines }) =>
    runTool(async () => {
      const output = readLogTail(config.client.consoleLogFile, lines ?? 200);
      return output.length > 0
        ? output
        : `The client console log is empty or missing: ${config.client.consoleLogFile}`;
    }),
);

server.registerTool(
  "mta_client_script_logs",
  {
    title: "Client script log",
    description:
      "Returns client script log lines (clientscript.log), optionally only ERROR/WARNING lines for a resource.",
    inputSchema: {
      lines: z.number().int().min(1).max(2000).optional().describe("Defaults to 200."),
      errorsOnly: z.boolean().optional().describe("Only return ERROR lines, plus WARNING when includeWarnings is true."),
      includeWarnings: z.boolean().optional().describe("Include WARNING lines when errorsOnly is true."),
      resource: z.string().optional().describe("Only lines mentioning this resource."),
      ignore: z.string().optional().describe("Drop lines containing this text."),
      text: z.string().optional().describe("Only lines containing this text."),
    },
  },
  async ({ lines, errorsOnly, includeWarnings, resource, ignore, text: matchText }) =>
    runTool(async () => {
      const output = readLogTail(config.client.scriptLogFile, lines ?? 200);
      const filtered = filterScriptLog(
        output,
        { resource, includeWarnings, ignore, text: matchText },
        { errorsOnly },
      );

      return {
        file: config.client.scriptLogFile,
        count: filtered.length,
        lines: filtered,
      };
    }),
);

server.registerTool(
  "mta_wait_for",
  {
    title: "Wait for a condition",
    description:
      "Polls until a log line appears, a player is online, a client position is reached, the game window brightness enters a range, or a new client script error appears.",
    inputSchema: {
      type: z.enum(["log", "player", "position", "brightness", "client_error"]),
      source: z.enum(["server", "client", "client_script", "file"]).optional().describe("Log source for type log. Defaults to server."),
      text: z.string().optional().describe("Text to look for when type is log or client_error."),
      path: z.string().optional().describe("File path when log source is file."),
      player: z.string().optional().describe("Player name for player/position waits."),
      x: z.number().optional(),
      y: z.number().optional(),
      z: z.number().optional(),
      radius: z.number().optional().describe("Distance for position waits. Defaults to 3."),
      minBrightness: z.number().optional().describe("Minimum brightness for brightness waits. Defaults to 10."),
      maxBrightness: z.number().optional().describe("Maximum brightness for brightness waits. Defaults to 255."),
      resource: z.string().optional().describe("Only match client errors mentioning this resource."),
      includeWarnings: z.boolean().optional().describe("Treat client WARNING lines as errors."),
      ignore: z.string().optional().describe("Ignore client errors containing this text."),
      timeoutMs: z.number().int().min(0).max(120000).optional().describe("Defaults to 15000."),
      intervalMs: z.number().int().min(50).max(60000).optional().describe("Defaults to 500."),
    },
  },
  async ({ type, source, text, path: filePath, player, x, y, z, radius, minBrightness, maxBrightness, resource, includeWarnings, ignore, timeoutMs, intervalMs }) =>
    runTool(async () =>
      waitForCondition(config, {
        type,
        source,
        text,
        filePath,
        player,
        x,
        y,
        z,
        radius,
        minBrightness,
        maxBrightness,
        resource,
        includeWarnings,
        ignore,
        timeoutMs,
        intervalMs,
      }),
    ),
);

server.registerTool(
  "mta_validate_resource",
  {
    title: "Validate a resource",
    description:
      "Compiles every Lua file with Lua 5.1 and checks that the files referenced by meta.xml exist. Does not copy anything.",
    inputSchema: {
      sourcePath: z.string().min(1).describe("Resource folder, absolute or relative to the project."),
    },
  },
  async ({ sourcePath }) => runTool(async () => validateResource(sourcePath)),
);

server.registerTool(
  "mta_deploy_resource",
  {
    title: "Deploy a resource",
    description:
      "Validates a resource folder, copies it into the server's resources, refreshes the server and restarts or starts it. Reports syntax errors, load errors and the final resource state.",
    inputSchema: {
      sourcePath: z.string().min(1).describe("Resource folder, absolute or relative to the project."),
      name: z.string().optional().describe("Resource name. Defaults to the folder name."),
      restart: z.boolean().optional().describe("Restart or start after deploying. Defaults to true."),
    },
  },
  async ({ sourcePath, name, restart }) =>
    runTool(async () => deployResource(config, sourcePath, { name, restart })),
);

server.registerTool(
  "mta_client_control",
  {
    title: "Set a client control state",
    description:
      'Holds or releases a player control through setControlState, for example "forwards", "jump", "sprint" or "enter_exit".',
    inputSchema: {
      control: z.string().min(1).describe('MTA control name, for example "forwards".'),
      state: z.enum(["down", "up"]),
      player: z.string().optional().describe("Player name. Defaults to the first online player."),
    },
  },
  async ({ control, state, player }) =>
    runTool(async () => setClientControl(config, control, state, player)),
);

server.registerTool(
  "mta_player_spawn",
  {
    title: "Spawn the player",
    description:
      "Spawns a player on the server (a fresh server has no spawnmanager), targets the camera and fades the client camera in. Defaults to Grove Street.",
    inputSchema: {
      player: z.string().optional().describe("Player name. Defaults to the first online player."),
      x: z.number().optional().describe("Spawn X. Defaults to 1544."),
      y: z.number().optional().describe("Spawn Y. Defaults to -1675."),
      z: z.number().optional().describe("Spawn Z. Defaults to 13."),
      rotation: z.number().optional().describe("Facing rotation. Defaults to 0."),
      skin: z.number().int().min(0).optional().describe("Skin model. Defaults to 0."),
      interior: z.number().int().min(0).optional().describe("Interior. Defaults to 0."),
      dimension: z.number().int().min(0).optional().describe("Dimension. Defaults to 0."),
    },
  },
  async ({ player, x, y, z, rotation, skin, interior, dimension }) =>
    runTool(async () =>
      spawnPlayer(config, { player, x, y, z, rotation, skin, interior, dimension }),
    ),
);

server.registerTool(
  "mta_client_fade_camera",
  {
    title: "Fade the client camera",
    description:
      "Fades the local camera in or out. A fresh client starts faded to black until the camera is faded in.",
    inputSchema: {
      fadeIn: z.boolean().describe("True to fade in, false to fade out."),
      timeMs: z.number().int().min(0).max(60000).optional().describe("Fade time in milliseconds. Defaults to 1000."),
      player: z.string().optional().describe("Player name. Defaults to the first online player."),
    },
  },
  async ({ fadeIn, timeMs, player }) =>
    runTool(async () => setCameraFade(config, fadeIn, timeMs ?? 1000, player)),
);

server.registerTool(
  "mta_client_walk",
  {
    title: "Walk for a duration",
    description:
      'Holds a movement control for a while and releases it, returning the position before and after. Defaults to "forwards" for one second.',
    inputSchema: {
      control: z.string().optional().describe('Control to hold. Defaults to "forwards".'),
      durationMs: z.number().int().min(1).max(60000).optional().describe("Defaults to 1000."),
      player: z.string().optional().describe("Player name. Defaults to the first online player."),
    },
  },
  async ({ control, durationMs, player }) =>
    runTool(async () => walkClient(config, control ?? "forwards", durationMs ?? 1000, player)),
);

server.registerTool(
  "mta_run_scenario",
  {
    title: "Run a scenario",
    description:
      "Runs ordered steps that combine server/client Lua, desktop input, player control, screenshots, assertions and resource control. Screenshot steps are returned as images. By default the run stops at the first error.",
    inputSchema: {
      steps: z.array(scenarioStepSchema).min(1).max(200),
      stopOnError: z.boolean().optional().describe("Defaults to true."),
      failOnClientErrors: z.boolean().optional().describe("Fail when the client logs a new Lua error. Defaults to false; use assert_no_client_errors for an explicit check."),
      reportPath: z.string().optional().describe("Optional JSON report path, absolute or relative to the project."),
    },
  },
  async ({ steps, stopOnError, failOnClientErrors, reportPath }) => {
    try {
      const report = await runScenario(config, {
        steps,
        stopOnError,
        failOnClientErrors,
        reportPath,
      });
      return contentResult(report, report.artifacts.screenshots);
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : String(error));
    }
  },
);

server.registerTool(
  "mta_run_scenario_file",
  {
    title: "Run a scenario file",
    description:
      "Loads a JSON scenario (an array of steps, or {steps, stopOnError, failOnClientErrors, reportPath}) and runs it. Relative paths resolve against the project.",
    inputSchema: {
      path: z.string().min(1).describe("Scenario JSON path, absolute or relative to the project."),
      stopOnError: z.boolean().optional().describe("Overrides the file default."),
      failOnClientErrors: z.boolean().optional().describe("Overrides the file default."),
      reportPath: z.string().optional().describe("Overrides the file report path."),
    },
  },
  async ({ path: scenarioPath, stopOnError, failOnClientErrors, reportPath }) => {
    try {
      const report = await runScenarioFile(config, scenarioPath, {
        stopOnError,
        failOnClientErrors,
        reportPath,
      });
      return contentResult(report, report.artifacts.screenshots);
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : String(error));
    }
  },
);

server.registerTool(
  "mta_run_resource_tests",
  {
    title: "Run resource tests",
    description:
      "Calls a resource's test export in the real client or server, captures client Lua errors and reports structured pass/fail counts. The export defaults to runTests.",
    inputSchema: {
      resource: z.string().min(1).describe("Resource name."),
      entry: z.string().optional().describe('Exported function to call. Defaults to "runTests".'),
      side: z.enum(["server", "client"]).optional().describe("Which side runs the export. Defaults to the meta.xml declaration, preferring client."),
      args: z.array(z.unknown()).optional().describe("JSON arguments passed to the export."),
      player: z.string().optional().describe("Client player name. Defaults to the first online player."),
      start: z.boolean().optional().describe("Start the resource when it is not running. Defaults to true."),
      settleMs: z.number().int().min(0).max(60000).optional().describe("Wait after the call for client logs and frames. Defaults to 500."),
      failOnClientErrors: z.boolean().optional().describe("Treat new client Lua errors as a failure. Defaults to true."),
      clientErrorResource: z.string().optional().describe('Resource name used to filter client errors, or "*" for all. Defaults to the tested resource.'),
      reportPath: z.string().optional().describe("Optional JSON report path."),
    },
  },
  async ({ resource, entry, side, args, player, start, settleMs, failOnClientErrors, clientErrorResource, reportPath }) =>
    runTool(async () =>
      runResourceTests(config, {
        resource,
        entry,
        side,
        args,
        player,
        start,
        settleMs,
        failOnClientErrors,
        clientErrorResource,
        reportPath,
      }),
    ),
);

server.registerTool(
  "mta_call_export",
  {
    title: "Call a resource export",
    description:
      "Calls an exported resource function with JSON arguments, on the server or a connected client. Returns every returned value.",
    inputSchema: {
      resource: z.string().min(1).describe("Resource name."),
      exportName: z.string().min(1).describe("Exported function name."),
      side: z.enum(["server", "client"]).optional().describe("Defaults to client."),
      args: z.array(z.unknown()).optional().describe("JSON arguments."),
      player: z.string().optional().describe("Client player name. Defaults to the first online player."),
    },
  },
  async ({ resource, exportName, side, args, player }) =>
    runTool(async () => callExport(config, { resource, exportName, side: side ?? "client", args, player })),
);

server.registerTool(
  "mta_trigger_event",
  {
    title: "Trigger an event",
    description:
      "Triggers a local or cross-side MTA event with JSON arguments. Cross-side events use toClient from the server or toServer from the client.",
    inputSchema: {
      event: z.string().min(1).describe("Event name."),
      side: z.enum(["server", "client"]).optional().describe("Where the event runs. Defaults to server."),
      direction: z.enum(["local", "toClient", "toServer"]).optional().describe("Defaults to local."),
      resource: z.string().optional().describe("Use this resource's root as the default event source."),
      eventSource: z.enum(["root", "resourceRoot", "localPlayer"]).optional().describe("Override the source element."),
      player: z.string().optional().describe("Target player for toClient; client player for local client calls."),
      args: z.array(z.unknown()).optional().describe("JSON event arguments."),
    },
  },
  async ({ event, side, direction, resource, eventSource, player, args }) =>
    runTool(async () =>
      triggerEvent(config, {
        event,
        side: side ?? "server",
        direction,
        resource,
        source: eventSource,
        player,
        args,
      }),
    ),
);

server.registerTool(
  "mta_resource_info",
  {
    title: "Inspect a resource",
    description:
      "Reports a resource's path, file count, meta.xml scripts and exports, and its runtime state and exported functions when the server is reachable.",
    inputSchema: {
      name: z.string().min(1).describe("Resource name."),
    },
  },
  async ({ name }) => runTool(async () => getResourceInfo(config, name)),
);

server.registerTool(
  "mta_shutdown_all",
  {
    title: "Shut down MTA",
    description:
      "Stops the managed MTA server and the configured client processes. The same cleanup runs on SIGINT/SIGTERM.",
    inputSchema: {},
  },
  async () => runTool(async () => shutdownAll()),
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("mta-mcp server ready");
