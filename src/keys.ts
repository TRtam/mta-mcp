export interface ResolvedKey {
  virtualKey: number;
  extended: boolean;
}

const namedKeys: Record<string, number> = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  shift: 0x10,
  control: 0x11,
  ctrl: 0x11,
  alt: 0x12,
  menu: 0x12,
  pause: 0x13,
  capslock: 0x14,
  escape: 0x1b,
  esc: 0x1b,
  space: 0x20,
  pageup: 0x21,
  pgup: 0x21,
  pagedown: 0x22,
  pgdn: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  insert: 0x2d,
  ins: 0x2d,
  delete: 0x2e,
  del: 0x2e,
  win: 0x5b,
  numlock: 0x90,
  scrolllock: 0x91,
  multiply: 0x6a,
  add: 0x6b,
  subtract: 0x6d,
  decimal: 0x6e,
  divide: 0x6f,
};

const extendedKeys = new Set([
  "pageup",
  "pgup",
  "pagedown",
  "pgdn",
  "end",
  "home",
  "left",
  "up",
  "right",
  "down",
  "insert",
  "ins",
  "delete",
  "del",
  "divide",
  "numlock",
]);

/** Resolves a key name to a Windows virtual-key code. */
export function resolveKey(key: string): ResolvedKey {
  const normalized = key.trim().toLowerCase();

  const functionMatch = normalized.match(/^f([1-9]|1[0-9]|2[0-4])$/);
  if (functionMatch) {
    return { virtualKey: 0x70 + Number(functionMatch[1]) - 1, extended: false };
  }

  const named = namedKeys[normalized];
  if (named !== undefined) {
    return { virtualKey: named, extended: extendedKeys.has(normalized) };
  }

  if (normalized.length === 1) {
    const code = normalized.charCodeAt(0);

    if (code >= 97 && code <= 122) {
      return { virtualKey: code - 32, extended: false };
    }

    if (code >= 48 && code <= 57) {
      return { virtualKey: code, extended: false };
    }
  }

  throw new Error(
    `Unknown key "${key}". Use a letter, a digit, F1-F24 or a named key such as enter, escape, space, tab, shift, ctrl, alt, up, down, left, right, home, end, pageup, pagedown, insert, delete. For text, use mta_desktop_type.`,
  );
}
