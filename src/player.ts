import { firstResultValue, runClientCode, runServerCode, type BridgeResponse } from "./bridge.js";
import type { Config } from "./config.js";
import { luaString } from "./lua.js";
import { sleep } from "./time.js";

const clientPositionCode =
  "local x, y, z = getElementPosition(localPlayer); return string.format('%.2f,%.2f,%.2f', x, y, z)";

export interface PlayerPosition {
  x: number;
  y: number;
  z: number;
  raw: string;
}

/** Reads the local player's position from the client. */
export async function getClientPosition(config: Config, player?: string): Promise<PlayerPosition> {
  const response = await runClientCode(config, clientPositionCode, player);
  const raw = firstResultValue(response) ?? "";
  const parts = raw.split(",").map((part) => Number(part));

  if (parts.length !== 3 || parts.some((part) => Number.isNaN(part))) {
    throw new Error(`Could not read the client position: ${raw || "empty result"}`);
  }

  return { x: parts[0], y: parts[1], z: parts[2], raw };
}

export async function setClientControl(
  config: Config,
  control: string,
  state: "down" | "up",
  player?: string,
): Promise<BridgeResponse> {
  if (!/^[A-Za-z0-9_]+$/.test(control)) {
    throw new Error('The control name may only contain letters, digits and underscores. Example: "forwards".');
  }

  const code = `setControlState(${luaString(control)}, ${state === "down" ? "true" : "false"}); return ${luaString(control)}`;
  return runClientCode(config, code, player);
}

export interface SpawnOptions {
  player?: string;
  x?: number;
  y?: number;
  z?: number;
  rotation?: number;
  skin?: number;
  interior?: number;
  dimension?: number;
}

export interface SpawnResult {
  player: string;
  position: { x: number; y: number; z: number };
  rotation: number;
  skin: number;
  cameraFadedIn: true;
}

export async function spawnPlayer(config: Config, options: SpawnOptions): Promise<SpawnResult> {
  const x = options.x ?? 1544;
  const y = options.y ?? -1675;
  const z = options.z ?? 13;
  const rotation = options.rotation ?? 0;
  const skin = options.skin ?? 0;
  const interior = options.interior ?? 0;
  const dimension = options.dimension ?? 0;
  const playerExpression = options.player
    ? `getPlayerFromName(${luaString(options.player)})`
    : "getElementsByType('player')[1]";

  const code = `local player = ${playerExpression}
if not isElement(player) then return 'no player' end
spawnPlayer(player, ${x}, ${y}, ${z}, ${rotation}, ${skin}, ${interior}, ${dimension})
setCameraTarget(player, player)
return getPlayerName(player)`;

  const spawnResult = await runServerCode(config, code);
  const spawnedPlayer = firstResultValue(spawnResult);

  if (!spawnedPlayer || spawnedPlayer === "no player") {
    throw new Error("No player is connected, so there is nothing to spawn.");
  }

  await runClientCode(config, "fadeCamera(true); return 'faded'", options.player);
  await sleep(750);

  return {
    player: spawnedPlayer,
    position: { x, y, z },
    rotation,
    skin,
    cameraFadedIn: true,
  };
}

export async function setCameraFade(
  config: Config,
  fadeIn: boolean,
  timeMs: number,
  player?: string,
): Promise<BridgeResponse> {
  const seconds = Math.max(0, timeMs) / 1000;
  return runClientCode(
    config,
    `fadeCamera(${fadeIn ? "true" : "false"}, ${seconds}); return 'ok'`,
    player,
  );
}

export interface WalkResult {
  control: string;
  durationMs: number;
  positionBefore: string | undefined;
  positionAfter: string | undefined;
}

export async function walkClient(
  config: Config,
  control: string,
  durationMs: number,
  player?: string,
): Promise<WalkResult> {
  const positionBefore = firstResultValue(await runClientCode(config, clientPositionCode, player));

  await setClientControl(config, control, "down", player);
  try {
    await sleep(durationMs);
  } finally {
    await setClientControl(config, control, "up", player);
  }

  const positionAfter = firstResultValue(await runClientCode(config, clientPositionCode, player));
  return { control, durationMs, positionBefore, positionAfter };
}
