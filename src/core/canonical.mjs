import { createHash } from "node:crypto";
import { invalidInput } from "./errors.mjs";

function unicode(value, field) {
  if (!value.isWellFormed()) invalidInput(field, "expected valid Unicode");
  return value.normalize("NFC");
}

// EFF-05: integer-only JCS, NFC keys/values, UTF-16 key ordering.
export function normalize(value) {
  const ancestors = new Set();
  let nodes = 0;
  function visit(current, field, depth) {
    if (++nodes > 100000 || depth > 64) invalidInput(field, "JSON exceeds complexity limit");
    if (current === null || typeof current === "boolean") return current;
    if (typeof current === "string") return unicode(current, field);
    if (typeof current === "number") {
      if (!Number.isSafeInteger(current)) invalidInput(field, "expected a safe integer; floats are forbidden");
      return Object.is(current, -0) ? 0 : current;
    }
    if (typeof current !== "object") invalidInput(field, "expected a JSON value");
    if (ancestors.has(current)) invalidInput(field, "cyclic JSON value");
    ancestors.add(current);
    const array = Array.isArray(current);
    if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(current))) invalidInput(field, "expected a plain JSON object");
    const keys = Reflect.ownKeys(current);
    if (keys.some(key => typeof key !== "string")) invalidInput(field, "expected string keys");
    const properties = Object.getOwnPropertyDescriptors(current);
    for (const key of keys) {
      if (array && key === "length") continue;
      if (!properties[key].enumerable || !Object.hasOwn(properties[key], "value")) invalidInput(field, "expected JSON data properties");
    }
    let result;
    if (array) {
      if (keys.length !== current.length + 1 || keys.some(key => key !== "length" && !/^(0|[1-9][0-9]*)$/.test(key))) invalidInput(field, "expected a dense JSON array");
      result = current.map((entry, i) => visit(entry, `${field}[${i}]`, depth + 1));
    } else {
      const entries = new Map();
      for (const key of keys) {
        const normalizedKey = unicode(key, field);
        if (entries.has(normalizedKey)) invalidInput(field, "duplicate key after NFC normalization");
        entries.set(normalizedKey, visit(properties[key].value, `${field}.${normalizedKey}`, depth + 1));
      }
      result = Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    ancestors.delete(current);
    return result;
  }
  return visit(value, "$", 0);
}

function serialize(value) {
  if (Array.isArray(value)) return `[${value.map(serialize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    // JSON.stringify(object) reorders integer-like keys, which violates JCS.
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${serialize(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const canonicalize = value => serialize(normalize(value));
export const canonicalHash = value => createHash("sha256").update(canonicalize(value), "utf8").digest("hex");

// Use at the transport boundary: JSON.parse alone loses 1.0 and duplicate keys.
export function parseCanonicalJSON(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > 1048576) invalidInput("$", "expected JSON text of at most 1 MiB");
  try { JSON.parse(text); } catch { invalidInput("$", "invalid JSON syntax"); }
  const tokens = text.match(/"(?:\\[\s\S]|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:]/g);
  let index = 0;
  function read(depth) {
    if (depth > 64) invalidInput("$", "JSON exceeds complexity limit");
    const token = tokens[index++];
    if (token === "{") {
      const entries = new Map();
      while (tokens[index] !== "}") {
        const key = unicode(JSON.parse(tokens[index++]), "$");
        if (entries.has(key)) invalidInput("$", "duplicate JSON key");
        index++; // colon (syntax already checked)
        entries.set(key, read(depth + 1));
        if (tokens[index] === ",") index++;
      }
      index++;
      return Object.fromEntries(entries);
    }
    if (token === "[") {
      const values = [];
      while (tokens[index] !== "]") {
        values.push(read(depth + 1));
        if (tokens[index] === ",") index++;
      }
      index++;
      return values;
    }
    if (/^-?\d/.test(token) && /[.eE]/.test(token)) invalidInput("$", "floats are forbidden");
    return JSON.parse(token);
  }
  return normalize(read(0));
}
