/**
 * MTA's toJSON wraps its value in a one-element array, for example
 * toJSON({ a = 1 }) becomes "[ { \"a\": 1 } ]". This unwraps that envelope and
 * leaves non-JSON strings untouched.
 */
export function parseMtaJson(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }

  return Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
}
