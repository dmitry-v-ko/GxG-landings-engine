import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { digest } from './support.mjs';

// Local fake of the provisional boundary documented in adapters/profile/README.
// No HTTP server, credentials, or network is involved.
export async function fakeHub(root) {
  root = resolve(root);
  const objects = new Map(), tickets = new Map(), calls = [], connections = [];
  let sequence = 0;
  const fake = {
    objects, calls, connections, allowed: true, closed: 0, pageSize: 2, chunkSize: 17,
    async reload() {
      objects.clear();
      for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name).slice(root.length + 1);
        const bytes = await readFile(join(root, path));
        objects.set(path, { id: path, path, size: bytes.length, sha256: digest(bytes), bytes });
      }
    },
    async createMcpClient(options) {
      connections.push(options);
      return {
        async callTool(call, _schema, options) {
          calls.push({ ...call, options });
          if (!fake.allowed) return { isError: true, structuredContent: { code: 'not_found', message: 'hidden' } };
          const args = call.arguments;
          if (args.space !== 'profiles') throw new Error('Unexpected space');
          if (call.name === 'files.objects.get') {
            const object = [...objects.values()].find(item => item.id === args.object_id);
            if (!object) return { isError: true, structuredContent: { code: 'not_found' } };
            const ticket = `synthetic-ticket-${++sequence}`;
            tickets.set(ticket, Buffer.from(object.bytes));
            const { bytes, ...metadata } = object;
            return { structuredContent: { object: metadata, ticket } };
          }
          const matches = [...objects.values()].filter(object => call.name === 'files.objects.search'
            ? object.path === args.path : object.path.startsWith(args.prefix));
          const start = Number(args.cursor ?? 0), end = start + Math.min(fake.pageSize, args.limit);
          return { structuredContent: {
            items: matches.slice(start, end).map(({ bytes, ...metadata }) => metadata),
            next_cursor: end < matches.length ? String(end) : null,
            complete: end >= matches.length, partial_reasons: [], source_refs: [],
          } };
        },
        async close() { fake.closed++; },
      };
    },
    async *readTicket({ ticket }) {
      const bytes = tickets.get(ticket);
      if (!bytes) throw new Error('Unknown or reused ticket');
      tickets.delete(ticket);
      for (let start = 0; start < bytes.length; start += fake.chunkSize) yield bytes.subarray(start, start + fake.chunkSize);
    },
  };
  await fake.reload();
  return fake;
}
