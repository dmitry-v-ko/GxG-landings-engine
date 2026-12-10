import assert from "node:assert/strict";
import effect from "../fixtures/vercel/effect-result.schema.json" with { type: "json" };
import reconcile from "../fixtures/vercel/reconcile-result.schema.json" with { type: "json" };

// Bounded test validator for the copied Hub envelopes, including their conditional rule.
function matches(value, schema) {
  const supported = ["$schema", "$id", "title", "description", "type", "required", "properties", "additionalProperties", "enum", "const", "minLength", "maxLength", "allOf", "if", "then"];
  for (const key of Object.keys(schema)) assert.ok(supported.includes(key), `Unsupported fixture keyword ${key}`);
  const type = value === null ? "null" : typeof value;
  if (schema.type && ![schema.type].flat().includes(type)) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if ("const" in schema && value !== schema.const) return false;
  if (typeof value === "string" && ([...value].length < (schema.minLength ?? 0) || [...value].length > (schema.maxLength ?? Infinity))) return false;
  if (value && type === "object") {
    if (schema.required?.some(key => !Object.hasOwn(value, key))) return false;
    for (const [key, child] of Object.entries(value)) {
      if (schema.properties?.[key]) { if (!matches(child, schema.properties[key])) return false; }
      else if (schema.additionalProperties === false) return false;
    }
  }
  if (schema.allOf?.some(child => !matches(value, child))) return false;
  if (schema.if && matches(value, schema.if) && schema.then && !matches(value, schema.then)) return false;
  return true;
}

export function assertEffectResult(value) {
  assert.ok(matches(value, effect), "Expected the Hub effect-result schema");
  assert.equal(matches({ ...value, urls: [] }, effect), false);
  assert.equal(matches({ ...value, status: "outcome_unknown", reconciliation_required: false }, effect), false);
}

export function assertReconcileResult(value) {
  assert.ok(matches(value, reconcile), "Expected the Hub reconcile-result schema");
  assert.equal(matches({ ...value, finding: "success" }, reconcile), false);
}
