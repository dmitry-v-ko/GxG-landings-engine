export class CoreError extends Error {
  constructor(code, message, field) {
    super(field ? `${field}: ${message}` : message);
    this.name = "CoreError";
    this.code = code;
    this.retryable = false;
    if (field) this.details = { field };
  }
}

export function invalidInput(field, message) {
  throw new CoreError("invalid_input", message, field);
}
