import { CoreError } from '../core/errors.mjs';

const messages = {
  invalid_input: 'Invalid input', unsupported_version: 'Unsupported version', unauthenticated: 'Unauthenticated',
  permission_denied: 'Permission denied', resource_forbidden: 'Action is not permitted', not_found: 'Resource not found',
  conflict: 'Request conflicts with current state', effect_disabled: 'Effect disabled', rate_limited: 'Rate limited',
  temporarily_unavailable: 'Service unavailable', timeout_before_start: 'Request did not start', outcome_unknown: 'Outcome unknown', internal_error: 'Internal error',
};

export function safeError(error) {
  const code = Object.hasOwn(messages, error?.code) ? error.code : 'internal_error';
  return { code, message: messages[code], retryable: ['rate_limited', 'temporarily_unavailable', 'timeout_before_start'].includes(code),
    ...(code === 'rate_limited' ? { retry_after_s: Number.isSafeInteger(error.retry_after_s) && error.retry_after_s >= 1 ? error.retry_after_s : 5 } : {}),
    ...(error instanceof CoreError && typeof error.details?.field === 'string' && /^[a-zA-Z0-9_$.[\]-]{1,200}$/.test(error.details.field) ? { details: { field: error.details.field } } : {}),
  };
}

export const toolResult = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, ...(isError ? { isError: true } : {}) });
