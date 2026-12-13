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
     "mcp": {
       "servers": {
         "mta": {
           "type": "local",
           "command": ["node", "C:\\Users\\you\\projects\\mta-mcp\\dist\\index.js"]
         }
       }
     }
   }
   ```

6. Run the tests:

   ```
   npm test
   ```

## Tools

All tools use the `mta_` prefix.

- Process: `status`, `server_start`, `server_stop`, `client_start`,
  `client_stop`, `shutdown_all`, `server_console`
- Code and logs: `run_server_code`, `run_client_code`, `execute_command`,
  `list_players`, `get_logs`, `client_logs`, `client_script_logs`
- Resources: `deploy_bridge`, `validate_resource`, `deploy_resource`,
  `resource_info`, `resource_start`, `resource_stop`, `resource_restart`
- Resource API: `call_export`, `trigger_event`, `run_resource_tests`
- Player: `player_spawn`, `client_fade_camera`, `client_control`,
  `client_walk`
- Input: `desktop_window`, `desktop_focus`, `desktop_cursor`, `desktop_move`,
  `desktop_click`, `desktop_mouse`, `desktop_key`, `desktop_type`
- Screenshots: `screenshot`, `screenshot_pixel`, `screenshot_crop`,
  `screenshot_compare`
- Checks: `wait_for`, `run_scenario`, `run_scenario_file`

## Notes

- Windows only. The input and window layer uses `user32.dll` and PowerShell.
- The bridge executes arbitrary Lua. Keep MTA's HTTP port local and firewalled.
  The API key is a bearer token, not encryption.
- Screenshots capture the focused game window. They prefer `CopyFromScreen`
  because `PrintWindow` can miss the dx layer.
- `mta_client_stop` and `mta_shutdown_all` stop the configured client processes.
- One client is supported.

## License

MIT. See [LICENSE](LICENSE).
