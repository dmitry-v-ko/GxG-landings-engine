import { CoreError, invalidInput } from "./errors.mjs";
import { canonicalize } from "./canonical.mjs";

const keywords = new Set(["$schema", "$id", "$defs", "$ref", "title", "description", "type", "const", "enum", "properties", "required", "additionalProperties", "items", "minItems", "maxItems", "uniqueItems", "minLength", "maxLength", "pattern", "minimum", "maximum", "allOf"]);

export function assertContentSchema(schema, field, root = schema, depth = 0) {
  const bad = () => { throw new CoreError("internal_error", "catalogue schemas must be closed and bounded", field); };
  if (!schema || typeof schema !== "object" || depth > 64) bad();
  for (const key of Object.keys(schema)) if (!keywords.has(key)) bad();
  if (schema.$ref) {
    if (!/^#\/\$defs\/[A-Za-z0-9_-]+$/.test(schema.$ref)) bad();
    assertContentSchema(root.$defs?.[schema.$ref.slice(8)], field, root, depth + 1);
  } else if (schema.enum || Object.hasOwn(schema, "const")) {
    // Finite enums/constants are bounded without a separate maxLength.
  } else if (schema.type === "object") {
    if (schema.additionalProperties !== false || !schema.properties) bad();
    for (const [key, child] of Object.entries(schema.properties)) assertContentSchema(child, `${field}.${key}`, root, depth + 1);
  } else if (schema.type === "array") {
    if (!Number.isSafeInteger(schema.maxItems) || schema.maxItems < 0) bad();
    assertContentSchema(schema.items, field, root, depth + 1);
  } else if (schema.type === "string") {
    if (!Number.isSafeInteger(schema.maxLength) || schema.maxLength < 0) bad();
  } else if (!["integer", "boolean", "null"].includes(schema.type)) bad();
  if (schema.allOf) for (const child of schema.allOf) assertContentSchema(child, field, root, depth + 1);
}

// Deliberately limited JSON Schema vocabulary; never silently ignore a new constraint.
export function validateSchema(value, schema, field = "$", root = schema, depth = 0) {
  const badSchema = message => { throw new CoreError("internal_error", message, field); };
  if (depth > 64 || !schema || typeof schema !== "object" || Array.isArray(schema)) badSchema("invalid or recursive catalogue schema");
  for (const key of Object.keys(schema)) if (!keywords.has(key)) badSchema(`unsupported schema keyword: ${key}`);
  if (schema.$ref) {
    if (!/^#\/\$defs\/[A-Za-z0-9_-]+$/.test(schema.$ref)) badSchema("only local $defs references are supported");
    validateSchema(value, root.$defs?.[schema.$ref.slice(8)], field, root, depth + 1);
  }
  if (schema.allOf) for (const child of schema.allOf) validateSchema(value, child, field, root, depth + 1);
  if (Object.hasOwn(schema, "const") && canonicalize(value) !== canonicalize(schema.const)) invalidInput(field, "unexpected constant");
  if (schema.enum && !schema.enum.some(entry => canonicalize(entry) === canonicalize(value))) invalidInput(field, "value is not allowed");
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (schema.type && !(schema.type === "integer" ? Number.isSafeInteger(value) : schema.type === type)) invalidInput(field, `expected ${schema.type}`);
  if (type === "object" && (schema.properties || schema.required || Object.hasOwn(schema, "additionalProperties"))) {
    const childField = key => field === "$" ? key : `${field}.${key}`;
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) invalidInput(childField(key), "required field");
    for (const [key, entry] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties ?? {}, key)) validateSchema(entry, schema.properties[key], childField(key), root, depth + 1);
      else if (schema.additionalProperties !== true) invalidInput(childField(key), "unknown field");
    }
  }
  if (type === "array") {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) invalidInput(field, "array length outside allowed range");
    if (schema.uniqueItems && new Set(value.map(canonicalize)).size !== value.length) invalidInput(field, "duplicate items");
    if (schema.items) value.forEach((entry, i) => validateSchema(entry, schema.items, `${field}[${i}]`, root, depth + 1));
  }
  if (type === "string") {
    const length = [...value].length;
    if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? Infinity)) invalidInput(field, "text length outside allowed range");
    if (schema.pattern) {
      const expression = new RegExp(schema.pattern, "u");
      const match = expression.exec(value);
      if (!match || (schema.pattern.endsWith("$") && match.index + match[0].length !== value.length)) invalidInput(field, "text does not match the required pattern");
    }
  }
  if (type === "number" && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) invalidInput(field, "number outside allowed range");
  return value;
}
