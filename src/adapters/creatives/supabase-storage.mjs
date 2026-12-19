// Creative storage port on a private Supabase Storage bucket. Objects are content-addressed and never overwritten.
import { CoreError } from '../../core/errors.mjs';

const PATH = /^[a-z0-9][a-z0-9_-]{0,62}\/[a-z0-9][a-z0-9_-]{0,62}\/[a-f0-9]{64}\.png$/;

export function supabaseCreativeStorage({ url, key, bucket = 'creatives', fetch: http = fetch }) {
  if (!url || !key) throw new Error('Creative storage requires a Supabase URL and key');
  const base = new URL(url);
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Creative storage requires HTTPS');
  return {
    async put(path, bytes) {
      if (!PATH.test(path)) throw new CoreError('invalid_input', 'Invalid creative path');
      let response;
      try {
        response = await http(new URL(`/storage/v1/object/${bucket}/${path}`, base), {
          method: 'POST', redirect: 'error', body: bytes, signal: AbortSignal.timeout(20000),
          headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'image/png', 'x-upsert': 'false', 'cache-control': 'max-age=31536000' },
        });
      } catch {
        throw new CoreError('temporarily_unavailable', 'Creative storage unavailable');
      }
      // Only the status and the documented duplicate marker are read; response text could echo request data.
      const body = await response.json().catch(() => null);
      if (response.ok) return;
      // Same path means same bytes (the name is their sha256), so an existing object is the wanted result.
      if (response.status === 409 || String(body?.statusCode) === '409' || body?.error === 'Duplicate') return;
      throw new CoreError('temporarily_unavailable', 'Creative storage refused the upload');
    },
  };
}
