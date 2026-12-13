/** A JSON string literal is also a valid Lua 5.1 string for simple names. */
export function luaString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Wraps data in a Lua long bracket string. This is used for JSON payloads,
 * because JSON escapes such as \uXXXX are not valid Lua 5.1 escapes.
 */
export function luaLongString(value: string): string {
  let level = 0;

  // The closing delimiter must not occur inside the value or be formed by the
  // value's last character followed by the start of the closing delimiter.
  while ((value + "]").includes(`]${"=".repeat(level)}]`)) {
    level++;
  }

  const delimiter = "=".repeat(level);
  return `[${delimiter}[${value}]${delimiter}]`;
}
