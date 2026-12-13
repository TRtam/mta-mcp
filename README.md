# mta-mcp

MCP server for local MTA:SA development on Windows. It starts the server and
client, runs Lua, controls resources, sends desktop input, takes screenshots
and runs scenarios.

Requires Windows 10/11, MTA:SA 1.6 and Node.js 20 or newer.

## Setup

1. Install and build:

   ```
   npm install
   npm run build
   ```

2. Copy `mcp.config.example.json` to `mcp.config.json` and set the server and
   client paths. Leave `bridge.apiKey` empty. A random key is generated on the
   first run and written to `mcp.config.json`.

   `MTA_MCP_API_KEY` overrides the key without writing it to the file. The old
   example key `mta-mcp-local-dev-key` is rejected. To rotate, empty
   `bridge.apiKey` and run `npm run deploy-bridge` again.

3. Deploy the bridge:

   ```
   npm run deploy-bridge
   ```

   This copies `bridge/` into the server's `resources` folder and writes the
   key into its `meta.xml`.

4. Give the bridge HTTP access. Add this to the `Default` ACL and restart the
   server:

   ```xml
   <right name="resource.mtamcpbridge.http" access="true" />
   ```

   `mta_server_start` sends `aclrequest allow mtamcpbridge all` for the bridge's
   function rights: `loadstring`, resource control and
   `executeCommandHandler`.

5. Register the MCP server, for example in OpenCode:

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "mcp": {
       "servers": {
         "mta": {
           "type": "local",
           "command": ["node", "C:\\Users\\you\\projects\\mta-mcp\\dist\\index.js"],
           "cwd": "C:\\Users\\you\\projects\\mta-mcp"
         }
       }
     }
   }
   ```

   `cwd` keeps relative screenshot and crop paths rooted in the mta-mcp
   project even when OpenCode is opened in another workspace.

6. Run the tests:

   ```
   npm test
   ```

## Tools

All tools use the `mta_` prefix.

### Process and logs

| Tool | What it does |
| --- | --- |
| `mta_status` | Reports the HTTP port, bridge ping, managed server PID, client processes and configured ports. |
| `mta_server_start` | Starts the server, waits for its HTTP port, starts the bridge and sends the ACL request. |
| `mta_server_stop` | Stops the server this MCP started; refuses servers it does not manage. |
| `mta_server_console` | Writes a command to the managed server console, such as `start`, `stop` or `refresh`. |
| `mta_client_start` | Opens `mtasa://127.0.0.1:<port>` and waits for the client process. |
| `mta_client_stop` | Kills the configured MTA client processes. |
| `mta_shutdown_all` | Stops the configured client and managed server; SIGINT/SIGTERM use the same cleanup. |
| `mta_get_logs` | Returns the last lines of the server log. |
| `mta_client_logs` | Returns the last lines of the client console log. |
| `mta_client_script_logs` | Returns client script log lines, optionally errors only and filtered by resource. |
| `mta_deploy_bridge` | Copies the bridge resource into the server and writes the configured API key into its `meta.xml`. |

### Code and players

| Tool | What it does |
| --- | --- |
| `mta_run_server_code` | Runs a Lua function body on the server and returns its values. |
| `mta_run_client_code` | Runs a Lua function body on a connected client, waiting for the client bridge if needed. |
| `mta_execute_command` | Runs a server command handler as a player. |
| `mta_list_players` | Lists connected players with their names and serials. |

### Resources

| Tool | What it does |
| --- | --- |
| `mta_resource_start` | Starts a resource by name. |
| `mta_resource_stop` | Stops a resource by name; the bridge refuses to stop itself. |
| `mta_resource_restart` | Restarts a resource by name; the bridge refuses to restart itself. |
| `mta_validate_resource` | Compiles every Lua file with Lua 5.1 and checks the files referenced by `meta.xml`. |
| `mta_deploy_resource` | Validates, copies, refreshes, starts or restarts a resource and reports its state and load errors. |
| `mta_resource_info` | Reports the resource path, file count, meta scripts and exports, runtime state and live exports. |
| `mta_run_resource_tests` | Calls a test export, extracts pass/fail counts and captures new client Lua errors. |
| `mta_call_export` | Calls a resource export on the server or client with JSON arguments and returns its values. |
| `mta_trigger_event` | Triggers a local, server-to-client or client-to-server event with JSON arguments. |

### Player and camera

| Tool | What it does |
| --- | --- |
| `mta_player_spawn` | Spawns a player, targets the camera and fades the client camera in. |
| `mta_client_fade_camera` | Fades the client camera in or out. |
| `mta_client_control` | Holds or releases an MTA control through `setControlState`. |
| `mta_client_walk` | Holds a movement control for a duration and returns the position before and after. |

### Desktop input

| Tool | What it does |
| --- | --- |
| `mta_desktop_window` | Returns window handles, position, size and foreground state. |
| `mta_desktop_focus` | Brings the MTA game window to the foreground. |
| `mta_desktop_cursor` | Returns the current absolute cursor position. |
| `mta_desktop_move` | Moves the cursor to absolute screen coordinates with an ease-in-out curve; `smooth: false` or `durationMs: 0` moves instantly. |
| `mta_desktop_click` | Clicks left, right or middle at the cursor or given coordinates, with optional double click. Coordinate moves use cursor smoothing. |
| `mta_desktop_mouse` | Holds or releases a mouse button for dragging. |
| `mta_desktop_key` | Presses, holds or releases a letter, digit, F1-F24 or named key. |
| `mta_desktop_type` | Types Unicode text; newlines and tabs become Enter and Tab. |

### Screenshots

| Tool | What it does |
| --- | --- |
| `mta_screenshot` | Captures the focused game window to a PNG and returns the image and brightness. |
| `mta_screenshot_pixel` | Reads one RGBA pixel from a PNG. |
| `mta_screenshot_crop` | Copies a rectangle of a PNG into a new image. |
| `mta_screenshot_compare` | Compares two PNGs and reports changed pixels, fraction, mean delta and bounding box. |

### Checks and scenarios

| Tool | What it does |
| --- | --- |
| `mta_wait_for` | Polls for log text, an online player, a client position, window brightness or a client error. |
| `mta_run_scenario` | Runs ordered steps and returns step results; screenshot steps are returned as images. |
| `mta_run_scenario_file` | Runs a JSON scenario file and optionally overrides `stopOnError`, `failOnClientErrors` and the report path. |

## Notes

- Windows only. The input and window layer uses `user32.dll` and PowerShell.
- The bridge executes arbitrary Lua. Keep MTA's HTTP port local and firewalled.
  The API key is a bearer token, not encryption.
- Screenshots capture the focused game window. They prefer `CopyFromScreen`
  because `PrintWindow` can miss the dx layer.
- Cursor moves are eased over 200 ms by default. Set `desktop.smoothCursor` to
  `false` or `MTA_MCP_CURSOR_SMOOTH=0` for instant movement. Change the duration
  with `desktop.smoothCursorMs` or `MTA_MCP_CURSOR_SMOOTH_MS`.
- `mta_client_stop` and `mta_shutdown_all` stop the configured client processes.
- One client is supported.

## License

MIT. See [LICENSE](LICENSE).
