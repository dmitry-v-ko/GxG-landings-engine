import Ajv2020 from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';

// The profile schema supplies path types through $ref in allOf branches.
export const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false });
export const profileSchema = JSON.parse(readFileSync(new URL('../../../../docs/schemas/client-profile.v1.schema.json', import.meta.url)));

export function invalid(field, message) {
  const error = new Error(`${field}: ${message}`);
  error.code = 'invalid_input';
  error.field = field;
  throw error;
}

export function validate(validator, value, field) {
  if (!validator(value)) {
    const error = validator.errors[0];
    const key = error.params.additionalProperty ?? error.params.missingProperty;
    invalid(`${field}${error.instancePath}${key ? '/' + key : ''}`, error.message);
  }
}
