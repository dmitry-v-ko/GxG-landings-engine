/**
 * @typedef {{tenant: string, clientId: string}} ProfileClient
 * @typedef {ProfileClient & {version: number, pinnedChecksum?: string}} ProfileRequest
 * @typedef {{profile: object, checksum: string, files: (path: string) => Promise<Buffer>}} ProfileSnapshot
 * @typedef {object} ProfileSource
 * @property {(client: ProfileClient) => Promise<number>} latest
 * @property {(request: ProfileRequest) => Promise<ProfileSnapshot>} get
 *
 * get validates the entire version before exposing bytes. Callers pass the checksum
 * returned at propose as pinnedChecksum at execute, before dispatch or publication.
 */

export class ProfileSourceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProfileSourceError';
    this.code = code;
    this.retryable = code === 'temporarily_unavailable';
  }
}

export function reject(code, message) {
  throw new ProfileSourceError(code, message);
}

export function relativePath(path) {
  if (typeof path !== 'string' || path.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(path)
    || path.split('/').some(part => !part || part.startsWith('.')))
    reject('invalid_input', 'Profile file path must be a canonical relative path');
  return path;
}
