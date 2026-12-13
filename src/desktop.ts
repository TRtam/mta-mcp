import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import koffi from "koffi";
import type { Config } from "./config.js";
import { easeInOutCubic } from "./easing.js";
import { resolveKey } from "./keys.js";
import { sleep } from "./time.js";

// ---------------------------------------------------------------------------
// Win32 input through koffi
// ---------------------------------------------------------------------------

const MOUSEINPUT = koffi.struct("MOUSEINPUT", {
    dx: "int32",
    dy: "int32",
    mouseData: "uint32",
    dwFlags: "uint32",
    time: "uint32",
    dwExtraInfo: "uint64",
});

const KEYBDINPUT = koffi.struct("KEYBDINPUT", {
    wVk: "uint16",
    wScan: "uint16",
    dwFlags: "uint32",
    time: "uint32",
    dwExtraInfo: "uint64",
});

const INPUTUNION = koffi.union("INPUTUNION", {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
});

const INPUT = koffi.struct("INPUT", {
    type: "uint32",
    padding: "uint32",
    u: INPUTUNION,
});

const POINT = koffi.struct("POINT", { x: "int32", y: "int32" });

const user32 = koffi.load("user32.dll");

const SetCursorPos = user32.func("bool SetCursorPos(int X, int Y)");
const GetCursorPos = user32.func("bool GetCursorPos(_Out_ POINT *point)");
const SendInput = user32.func("uint SendInput(uint nInputs, INPUT *pInputs, int cbSize)");

const inputSize = koffi.sizeof(INPUT);

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;

export type MouseButton = "left" | "right" | "middle";
export type MouseButtonState = "down" | "up";

function sendInput(input: Record<string, unknown>): void {
    const pointer = koffi.alloc(INPUT, 1);

    try {
        koffi.encode(pointer, INPUT, input);
        const sent = SendInput(1, pointer, inputSize);
        if (sent !== 1) {
            throw new Error(
                "SendInput did not inject the event. The target window may be running with higher privileges than this process.",
            );
        }
    } finally {
        koffi.free(pointer);
    }
}

export function getCursorPosition(): { x: number; y: number } {
    const pointer = koffi.alloc(POINT, 1);

    try {
        if (!GetCursorPos(pointer)) {
            throw new Error("GetCursorPos failed.");
        }

        const point = koffi.decode(pointer, POINT) as { x: number; y: number };
        return { x: point.x, y: point.y };
    } finally {
        koffi.free(pointer);
    }
}

let cursorMoveGeneration = 0;

function setCursorPosition(x: number, y: number): void {
    if (!SetCursorPos(Math.round(x), Math.round(y))) {
        throw new Error("SetCursorPos failed.");
    }
}

export function moveCursor(x: number, y: number): { x: number; y: number } {
    cursorMoveGeneration++;
    setCursorPosition(x, y);

    return { x: Math.round(x), y: Math.round(y) };
}

export interface MoveCursorOptions {
    smooth?: boolean;
    durationMs?: number;
}

export interface MoveCursorResult {
    x: number;
    y: number;
    smoothed: boolean;
    durationMs: number;
    cancelled?: boolean;
}

/** Moves the cursor with an ease-in-out curve, or instantly when disabled. */
export async function moveCursorSmooth(
    config: Config,
    x: number,
    y: number,
    options: MoveCursorOptions = {},
): Promise<MoveCursorResult> {
    const targetX = Math.round(x);
    const targetY = Math.round(y);
    const smooth = options.smooth ?? config.desktop.smoothCursor;
    const duration = Math.max(0, Math.min(10000, options.durationMs ?? config.desktop.smoothCursorMs));

    if (!smooth || duration <= 0) {
        moveCursor(targetX, targetY);
        return { x: targetX, y: targetY, smoothed: false, durationMs: 0 };
    }

    const start = getCursorPosition();
    if (start.x === targetX && start.y === targetY) {
        return { x: targetX, y: targetY, smoothed: false, durationMs: 0 };
    }

    const generation = ++cursorMoveGeneration;
    const startedAt = Date.now();
    const steps = Math.max(1, Math.ceil(duration / 16));
    const stepMs = duration / steps;

    for (let step = 0; step < steps; step++) {
        if (generation !== cursorMoveGeneration) {
            const current = getCursorPosition();
            return {
                x: current.x,
                y: current.y,
                smoothed: false,
                durationMs: Date.now() - startedAt,
                cancelled: true,
            };
        }

        const progress = Math.min(1, (Date.now() - startedAt) / duration);
        const eased = easeInOutCubic(progress);
        setCursorPosition(
            start.x + (targetX - start.x) * eased,
            start.y + (targetY - start.y) * eased,
        );

        if (progress >= 1) {
            break;
        }

        await sleep(stepMs);
    }

    if (generation === cursorMoveGeneration) {
        setCursorPosition(targetX, targetY);
    }

    return { x: targetX, y: targetY, smoothed: true, durationMs: Date.now() - startedAt };
}

export function mouseButton(button: MouseButton, state: MouseButtonState): MouseButton {
    const flags =
        button === "left"
            ? state === "down"
                ? MOUSEEVENTF_LEFTDOWN
                : MOUSEEVENTF_LEFTUP
            : button === "right"
              ? state === "down"
                  ? MOUSEEVENTF_RIGHTDOWN
                  : MOUSEEVENTF_RIGHTUP
              : state === "down"
                ? MOUSEEVENTF_MIDDLEDOWN
                : MOUSEEVENTF_MIDDLEUP;

    sendInput({
        type: INPUT_MOUSE,
        padding: 0,
        u: {
            mi: {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    });

    return button;
}

export interface ClickOptions {
    x?: number;
    y?: number;
    double?: boolean;
    smooth?: boolean;
    durationMs?: number;
}

export interface ClickResult {
    button: MouseButton;
    x?: number;
    y?: number;
    double: boolean;
    smoothed: boolean;
    moveMs: number;
}

export async function clickMouse(
    config: Config,
    button: MouseButton = "left",
    options: ClickOptions = {},
): Promise<ClickResult> {
    let smoothed = false;
    let moveMs = 0;

    if (typeof options.x === "number" && typeof options.y === "number") {
        const move = await moveCursorSmooth(config, options.x, options.y, {
            smooth: options.smooth,
            durationMs: options.durationMs,
        });
        smoothed = move.smoothed;
        moveMs = move.durationMs;
    }

    mouseButton(button, "down");
    mouseButton(button, "up");

    if (options.double) {
        await sleep(80);
        mouseButton(button, "down");
        mouseButton(button, "up");
    }

    return {
        button,
        x: options.x,
        y: options.y,
        double: options.double === true,
        smoothed,
        moveMs,
    };
}

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------

function sendKeyboardEvent(virtualKey: number, isUp: boolean, extended: boolean): void {
    let flags = isUp ? KEYEVENTF_KEYUP : 0;
    if (extended) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }

    sendInput({
        type: INPUT_KEYBOARD,
        padding: 0,
        u: {
            ki: {
                wVk: virtualKey,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    });
}

export type KeyState = "press" | "down" | "up";

export async function keyEvent(
    key: string,
    state: KeyState = "press",
    holdMs = 0,
): Promise<{ key: string; state: KeyState; holdMs: number }> {
    const resolved = resolveKey(key);

    if (state === "down" || state === "up") {
        sendKeyboardEvent(resolved.virtualKey, state === "up", resolved.extended);
        return { key, state, holdMs: 0 };
    }

    sendKeyboardEvent(resolved.virtualKey, false, resolved.extended);

    if (holdMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, holdMs));
    }

    sendKeyboardEvent(resolved.virtualKey, true, resolved.extended);
    return { key, state, holdMs };
}

function sendUnicodeCharacter(codeUnit: number, isUp: boolean): void {
    let flags = KEYEVENTF_UNICODE;
    if (isUp) {
        flags |= KEYEVENTF_KEYUP;
    }

    sendInput({
        type: INPUT_KEYBOARD,
        padding: 0,
        u: {
            ki: {
                wVk: 0,
                wScan: codeUnit,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    });
}

/** Types text as Unicode input. Newlines and tabs become Enter and Tab. */
export async function typeText(text: string): Promise<{ length: number }> {
    for (let index = 0; index < text.length; index++) {
        const codeUnit = text.charCodeAt(index);

        if (codeUnit === 10 || codeUnit === 13) {
            if (codeUnit === 13 && text.charCodeAt(index + 1) === 10) {
                index++;
            }

            sendKeyboardEvent(0x0d, false, false);
            sendKeyboardEvent(0x0d, true, false);
            await new Promise((resolve) => setTimeout(resolve, 3));
            continue;
        }

        if (codeUnit === 9) {
            sendKeyboardEvent(0x09, false, false);
            sendKeyboardEvent(0x09, true, false);
            await new Promise((resolve) => setTimeout(resolve, 3));
            continue;
        }

        sendUnicodeCharacter(codeUnit, false);
        sendUnicodeCharacter(codeUnit, true);
        await new Promise((resolve) => setTimeout(resolve, 2));
    }

    return { length: text.length };
}

// ---------------------------------------------------------------------------
// Window information, focus and screenshots through PowerShell
// ---------------------------------------------------------------------------

function runPowerShell(script: string, environment: Record<string, string> = {}): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
            {
                windowsHide: true,
                maxBuffer: 10 * 1024 * 1024,
                env: { ...process.env, ...environment },
            },
            (error, stdout, stderr) => {
                if (error) {
                    reject(new Error(`PowerShell failed: ${(stderr || error.message).trim()}`));
                    return;
                }

                resolve(stdout.trim());
            },
        );
    });
}

export interface GameWindow {
    pid: number;
    process: string;
    title: string;
    handle: string;
    left: number;
    top: number;
    width: number;
    height: number;
    foreground: boolean;
}

function processNameList(config: Config): string {
    const names = config.client.processNames
        .map((name) => name.replace(/\.exe$/i, ""))
        .map((name) => name.replace(/'/g, "''"));

    return names.map((name) => `'${name}'`).join(",");
}

const windowScript = (config: Config) => `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MtaMcpWindowInfo {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
$names = @(${processNameList(config)})
$windows = @()
foreach ($name in $names) {
    Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {
        $rect = New-Object MtaMcpWindowInfo+RECT
        [MtaMcpWindowInfo]::GetWindowRect($_.MainWindowHandle, [ref]$rect) | Out-Null
        $windows += [pscustomobject]@{
            pid = $_.Id
            process = $_.ProcessName
            title = $_.MainWindowTitle
            handle = $_.MainWindowHandle.ToInt64()
            left = $rect.Left
            top = $rect.Top
            width = ($rect.Right - $rect.Left)
            height = ($rect.Bottom - $rect.Top)
        }
    }
}
$foreground = [MtaMcpWindowInfo]::GetForegroundWindow().ToInt64()
[pscustomobject]@{ windows = $windows; foreground = $foreground } | ConvertTo-Json -Depth 5 -Compress
`;

export async function getWindowInfo(config: Config): Promise<{ windows: GameWindow[]; foreground: string }> {
    const output = await runPowerShell(windowScript(config));
    const parsed = JSON.parse(output) as { windows?: Array<Omit<GameWindow, "foreground">>; foreground?: string | number };
    const rawWindows = Array.isArray(parsed.windows) ? parsed.windows : parsed.windows ? [parsed.windows] : [];
    const foreground = String(parsed.foreground ?? "0");

    return {
        windows: rawWindows.map((window) => ({
            ...window,
            handle: String(window.handle),
            foreground: String(window.handle) === foreground,
        })),
        foreground,
    };
}

const focusScript = (config: Config) => `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MtaMcpFocus {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$names = @(${processNameList(config)})
$target = $null
foreach ($name in $names) {
    $target = Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($target) { break }
}
if (-not $target) { throw "No MTA window found. Start the client and wait for it to load." }
$handle = $target.MainWindowHandle
[MtaMcpFocus]::ShowWindow($handle, 9) | Out-Null
[MtaMcpFocus]::SetForegroundWindow($handle) | Out-Null
Start-Sleep -Milliseconds 300
[pscustomobject]@{ pid = $target.Id; process = $target.ProcessName; title = $target.MainWindowTitle; handle = $handle.ToInt64() } | ConvertTo-Json -Compress
`;

export async function focusWindow(config: Config): Promise<{ pid: number; process: string; title: string; handle: string }> {
    const output = await runPowerShell(focusScript(config));
    const parsed = JSON.parse(output) as { pid: number; process: string; title: string; handle: number | string };
    return { ...parsed, handle: String(parsed.handle) };
}

const screenshotScript = (config: Config) => `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MtaMcpShot {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);
}
"@
$names = @(${processNameList(config)})
$target = $null
foreach ($name in $names) {
    $target = Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($target) { break }
}
if (-not $target) { throw "No MTA window found. Start the client and wait for it to load." }
$handle = $target.MainWindowHandle
$rect = New-Object MtaMcpShot+RECT
[MtaMcpShot]::GetWindowRect($handle, [ref]$rect) | Out-Null
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
if ($width -le 0 -or $height -le 0) { throw "The MTA window has no size." }
$bitmap = New-Object System.Drawing.Bitmap($width, $height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
function Measure-Brightness {
    $total = 0.0
    for ($x = 1; $x -le 5; $x++) {
        for ($y = 1; $y -le 5; $y++) {
            $px = $bitmap.GetPixel([int]($width * $x / 6), [int]($height * $y / 6))
            $total += ($px.R + $px.G + $px.B) / 3.0
        }
    }
    return [math]::Round($total / 25.0, 2)
}
$hdc = $graphics.GetHdc()
$printed = [MtaMcpShot]::PrintWindow($handle, $hdc, 2)
$graphics.ReleaseHdc($hdc)
$brightness = Measure-Brightness
$method = "PrintWindow"
if ((-not $printed) -or ($brightness -lt 1)) {
    $graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($width, $height)))
    $brightness = Measure-Brightness
    $method = "CopyFromScreen"
}
$bitmap.Save($env:MTA_MCP_SCREENSHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bitmap.Dispose()
[pscustomobject]@{
    path = $env:MTA_MCP_SCREENSHOT_PATH
    width = $width
    height = $height
    brightness = $brightness
    method = $method
    window = $target.ProcessName
} | ConvertTo-Json -Compress
`;

export interface DesktopScreenshot {
    path: string;
    width: number;
    height: number;
    brightness: number;
    method: "PrintWindow" | "CopyFromScreen";
    window: string;
}

export async function captureDesktopScreenshot(config: Config, filePath: string): Promise<DesktopScreenshot> {
    mkdirSync(path.dirname(filePath), { recursive: true });
    const output = await runPowerShell(screenshotScript(config), { MTA_MCP_SCREENSHOT_PATH: filePath });
    return JSON.parse(output) as DesktopScreenshot;
}

const brightnessScript = (config: Config) => `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MtaMcpProbe {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);
}
"@
$names = @(${processNameList(config)})
$target = $null
foreach ($name in $names) {
    $target = Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($target) { break }
}
if (-not $target) { throw "No MTA window found." }
$handle = $target.MainWindowHandle
$rect = New-Object MtaMcpProbe+RECT
[MtaMcpProbe]::GetWindowRect($handle, [ref]$rect) | Out-Null
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
if ($width -le 0 -or $height -le 0) { throw "The MTA window has no size." }
$bitmap = New-Object System.Drawing.Bitmap($width, $height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
function Measure-Brightness {
    $total = 0.0
    for ($x = 1; $x -le 5; $x++) {
        for ($y = 1; $y -le 5; $y++) {
            $px = $bitmap.GetPixel([int]($width * $x / 6), [int]($height * $y / 6))
            $total += ($px.R + $px.G + $px.B) / 3.0
        }
    }
    return [math]::Round($total / 25.0, 2)
}
$method = "CopyFromScreen"
try {
    $graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($width, $height)))
    $brightness = Measure-Brightness
} catch {
    $brightness = 0
}
if ($brightness -lt 1) {
    $hdc = $graphics.GetHdc()
    $printed = [MtaMcpProbe]::PrintWindow($handle, $hdc, 2)
    $graphics.ReleaseHdc($hdc)
    $brightness = Measure-Brightness
    $method = "PrintWindow"
}
$graphics.Dispose()
$bitmap.Dispose()
[pscustomobject]@{
    width = $width
    height = $height
    brightness = $brightness
    method = $method
    window = $target.ProcessName
} | ConvertTo-Json -Compress
`;

export interface WindowBrightness {
    width: number;
    height: number;
    brightness: number;
    method: "PrintWindow" | "CopyFromScreen";
    window: string;
}

export async function probeWindowBrightness(config: Config): Promise<WindowBrightness> {
    const output = await runPowerShell(brightnessScript(config));
    return JSON.parse(output) as WindowBrightness;
}
