import { cpSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { Lua } from "wasmoon-lua5.1";
import { firstResultValue, pingBridge, restartResource, runServerCode, startResource } from "./bridge.js";
import { projectRoot, type Config } from "./config.js";
import { parseMtaJson } from "./json.js";
import { readLogTail } from "./logs.js";
import { writeServerConsole } from "./processes.js";

export interface LuaFileError {
    file: string;
    error: string;
}

export interface ResourceValidation {
    ok: boolean;
    metaFile: boolean;
    luaFiles: string[];
    errors: LuaFileError[];
    missingReferences: string[];
}

function listFiles(directory: string): string[] {
    const files: string[] = [];

    const walk = (current: string) => {
        for (const entry of readdirSync(current, { withFileTypes: true })) {
            if (entry.name === ".git" || entry.name === "node_modules") {
                continue;
            }

            const fullPath = path.join(current, entry.name);

            if (entry.isDirectory()) {
                walk(fullPath);
            } else if (entry.isFile()) {
                files.push(path.relative(directory, fullPath));
            }
        }
    };

    walk(directory);
    return files;
}

function resolveResourceDirectory(sourcePath: string): string {
    return path.isAbsolute(sourcePath) ? sourcePath : path.resolve(projectRoot, sourcePath);
}

function formatValidationError(validation: ResourceValidation): string {
    const parts: string[] = [];

    if (!validation.metaFile) {
        parts.push("meta.xml is missing");
    }

    for (const error of validation.errors) {
        parts.push(`${error.file}: ${error.error}`);
    }

    for (const reference of validation.missingReferences) {
        parts.push(`missing file referenced by meta.xml: ${reference}`);
    }

    return parts.join("\n");
}

/** Compiles every Lua file with Lua 5.1 and checks the files referenced by meta.xml. */
export async function validateResource(sourcePath: string): Promise<ResourceValidation> {
    const directory = resolveResourceDirectory(sourcePath);

    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
        throw new Error(`Resource folder not found: ${directory}`);
    }

    const files = listFiles(directory).map((file) => file.replaceAll("\\", "/"));
    const luaFiles = files.filter((file) => file.endsWith(".lua"));
    const errors: LuaFileError[] = [];

    const lua = await Lua.create();

    try {
        for (const file of luaFiles) {
            const source = readFileSync(path.join(directory, file), "utf8");
            const context = lua.ctx as unknown as Record<string, unknown>;
            context.luaSource = source;
            context.luaChunkName = file;

            const result = await lua.doString(
                'local chunk, err = loadstring(luaSource, "@" .. luaChunkName); if chunk then return "ok" else return err end',
            );

            if (result !== "ok") {
                errors.push({ file, error: String(result) });
            }
        }
    } finally {
        lua.global.close();
    }

    const metaPath = path.join(directory, "meta.xml");
    const metaFile = existsSync(metaPath);
    const missingReferences: string[] = [];

    if (metaFile) {
        const meta = readFileSync(metaPath, "utf8");
        const referencePattern = /<(?:script|file)\b[^>]*\bsrc="([^"]+)"/g;

        for (const match of meta.matchAll(referencePattern)) {
            const reference = match[1].replaceAll("\\", "/");
            if (!existsSync(path.join(directory, reference))) {
                missingReferences.push(reference);
            }
        }
    }

    return {
        ok: metaFile && errors.length === 0 && missingReferences.length === 0,
        metaFile,
        luaFiles,
        errors,
        missingReferences,
    };
}

export interface DeployResourceOptions {
    name?: string;
    restart?: boolean;
}

export interface DeployResourceResult {
    name: string;
    destination: string;
    copiedFiles: number;
    validation: ResourceValidation;
    bridgeReachable: boolean;
    refresh: string;
    action: string;
    state: string;
    loadErrors: string[];
}

async function refreshServerResources(config: Config): Promise<string> {    if (writeServerConsole("refresh")) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return "console";
    }

    try {
        await runServerCode(
            config,
            "if type(refreshResources) == 'function' then refreshResources() end return 'ok'",
        );
        return "lua";
    } catch {
        return "unavailable";
    }
}

/**
 * Copies a resource into the server's resources folder, validates it, asks the
 * server to rescan, and restarts or starts it when the bridge is reachable.
 */
export async function deployResource(
    config: Config,
    sourcePath: string,
    options: DeployResourceOptions = {},
): Promise<DeployResourceResult> {
    const sourceDirectory = resolveResourceDirectory(sourcePath);
    const name = options.name ?? path.basename(sourceDirectory);

    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
        throw new Error(`Invalid resource name "${name}". Use letters, digits, underscore or dash.`);
    }

    const validation = await validateResource(sourceDirectory);
    if (!validation.ok) {
        throw new Error(`The resource did not validate:\n${formatValidationError(validation)}`);
    }

    const destination = path.join(
        config.server.directory,
        "mods",
        "deathmatch",
        "resources",
        name,
    );

    cpSync(sourceDirectory, destination, {
        recursive: true,
        force: true,
        filter: (source) => {
            const relative = path.relative(sourceDirectory, source);
            return !/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(relative);
        },
    });

    const copiedFiles = listFiles(destination).length;
    let bridgeReachable = false;

    try {
        await pingBridge(config);
        bridgeReachable = true;
    } catch {
        bridgeReachable = false;
    }

    let refresh = "not needed";
    let action = "deployed";
    let state = "not checked";
    const loadErrors: string[] = [];

    if (bridgeReachable) {
        refresh = await refreshServerResources(config);

        const stateResponse = await runServerCode(
            config,
            `local resource = getResourceFromName(${JSON.stringify(name)})
if not resource then return 'missing' end
return getResourceState(resource)`,
        );
        const stateResult = stateResponse.results as Array<{ value?: unknown }> | undefined;
        const currentState = stateResult?.[0]?.value ? String(stateResult[0].value) : "missing";

        if (currentState === "missing") {
            action = "not-started";
            loadErrors.push(
                `The server has not scanned "${name}" yet. If it is not a new resource, restart the server.`,
            );
        } else if (options.restart === false) {
            action = "left-as-is";
            state = currentState;
        } else {
            if (currentState === "running") {
                await restartResource(config, name);
                action = "restarted";
            } else {
                await startResource(config, name);
                action = "started";
            }

            await new Promise((resolve) => setTimeout(resolve, 1000));

            const afterResponse = await runServerCode(
                config,
                `local resource = getResourceFromName(${JSON.stringify(name)})
if not resource then return 'missing' end
return getResourceState(resource)`,
            );
            const afterResult = afterResponse.results as Array<{ value?: unknown }> | undefined;
            state = afterResult?.[0]?.value ? String(afterResult[0].value) : "missing";

            if (state === "failed") {
                loadErrors.push(`The server reports that "${name}" failed to start.`);
            }
        }

        const relevantLines = readLogTail(config.server.logFile, 300)
            .split(/\r?\n/)
            .filter(
                (line) =>
                    line.includes(name) &&
                    (line.includes("ERROR") || line.includes("WARNING") || line.includes("failed")),
            )
            .slice(-10);

        loadErrors.push(...relevantLines);
    }

    return {
        name,
        destination,
        copiedFiles,
        validation,
        bridgeReachable,
        refresh,
        action,
        state,
        loadErrors,
    };
}

export interface ResourceScript {
    src: string;
    type: string;
}

export interface ResourceExport {
    function: string;
    type: string;
    http: boolean;
}

export interface ResourceMeta {
    info: Record<string, string>;
    scripts: ResourceScript[];
    exports: ResourceExport[];
}

export interface ResourceInfo {
    name: string;
    path: string;
    exists: boolean;
    fileCount: number;
    meta: ResourceMeta | null;
    state: string;
    runtimeExports: string[];
    bridgeReachable: boolean;
}

function parseAttributes(raw: string): Record<string, string> {
    const attributes: Record<string, string> = {};
    const pattern = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

    for (const match of raw.matchAll(pattern)) {
        attributes[match[1]] = match[2] ?? match[3] ?? "";
    }

    return attributes;
}

export function readResourceMeta(directory: string): ResourceMeta | null {
    const metaPath = path.join(directory, "meta.xml");

    if (!existsSync(metaPath)) {
        return null;
    }

    const meta = readFileSync(metaPath, "utf8");
    const scripts: ResourceScript[] = [];
    const exports: ResourceExport[] = [];
    let info: Record<string, string> = {};

    for (const match of meta.matchAll(/<script\b([^>]*?)\/?>/g)) {
        const attributes = parseAttributes(match[1]);
        if (attributes.src) {
            scripts.push({ src: attributes.src, type: attributes.type ?? "server" });
        }
    }

    for (const match of meta.matchAll(/<export\b([^>]*?)\/?>/g)) {
        const attributes = parseAttributes(match[1]);
        if (attributes.function) {
            exports.push({
                function: attributes.function,
                type: attributes.type ?? "server",
                http: attributes.http === "true",
            });
        }
    }

    const infoMatch = meta.match(/<info\b([^>]*?)\/?>/);
    if (infoMatch) {
        info = parseAttributes(infoMatch[1]);
    }

    return { info, scripts, exports };
}

/** Describes a resource on disk and, when the server is up, its runtime state. */
export async function getResourceInfo(config: Config, name: string): Promise<ResourceInfo> {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
        throw new Error(`Invalid resource name "${name}". Use letters, digits, underscore or dash.`);
    }

    const directory = path.join(
        config.server.directory,
        "mods",
        "deathmatch",
        "resources",
        name,
    );
    const exists = existsSync(directory) && statSync(directory).isDirectory();
    const meta = exists ? readResourceMeta(directory) : null;
    const fileCount = exists ? listFiles(directory).length : 0;
    let state = "unknown";
    let runtimeExports: string[] = [];
    let bridgeReachable = false;

    try {
        await pingBridge(config);
        bridgeReachable = true;

        const response = await runServerCode(
            config,
            `local resource = getResourceFromName(${JSON.stringify(name)})
if not resource then return toJSON({ state = "missing", exports = {} }) end
return toJSON({
    state = getResourceState(resource),
    exports = getResourceExportedFunctions(resource) or {},
})`,
        );
        const raw = firstResultValue(response);

        if (raw) {
            const runtime = parseMtaJson(raw) as { state?: string; exports?: string[] };
            state = String(runtime.state ?? "unknown");
            runtimeExports = Array.isArray(runtime.exports) ? runtime.exports.map(String) : [];
        }
    } catch {
        bridgeReachable = false;
    }

    return {
        name,
        path: directory,
        exists,
        fileCount,
        meta,
        state,
        runtimeExports,
        bridgeReachable,
    };
}
