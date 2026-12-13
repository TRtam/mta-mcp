import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectRoot, type Config } from "./config.js";

const bridgeFiles = ["meta.xml", "server.lua", "client.lua"];

export interface DeployResult {
  destination: string;
  files: string[];
}

/**
 * Copies the bridge resource into the configured MTA server, replacing the API
 * key placeholder in meta.xml with the configured key.
 */
export function deployBridge(config: Config): DeployResult {
  if (!config.bridge.apiKey) {
    throw new Error(
      "The bridge API key is empty. Set bridge.apiKey in mcp.config.json or MTA_MCP_API_KEY.",
    );
  }

  const sourceDirectory = path.join(projectRoot, "bridge");
  const destinationDirectory = path.join(
    config.server.directory,
    "mods",
    "deathmatch",
    "resources",
    config.bridge.resourceName,
  );

  mkdirSync(destinationDirectory, { recursive: true });

  for (const file of bridgeFiles) {
    let content = readFileSync(path.join(sourceDirectory, file), "utf8");

    if (file === "meta.xml") {
      content = content.split("{{API_KEY}}").join(config.bridge.apiKey);
    }

    writeFileSync(path.join(destinationDirectory, file), content, "utf8");
  }

  return {
    destination: destinationDirectory,
    files: bridgeFiles,
  };
}
