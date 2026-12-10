import { CoreError } from '../../core/errors.mjs';

// bundle is the deployment's verified, fresh Hub bundle reader, never request data.
export class HubAccess {
  constructor({ clients, bundle }) {
    if (!Array.isArray(clients) || !bundle?.current || !bundle?.ready) throw new Error('Client registry and verified bundle reader are required');
    this.clients = structuredClone(clients);
    this.bundle = bundle;
    const ids = new Set();
    for (const client of this.clients) {
      const id = `${client.tenant}:${client.clientId}`;
      if (ids.has(id) || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(client.tenant) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(client.clientId)
        || !/^[a-z0-9][a-z0-9_-]*$/.test(client.connectionId)) throw new Error('Invalid client registry');
      ids.add(id);
    }
  }

  async resolve(identity, clientRef, action) {
    const deny = code => { throw new CoreError(code, code === 'resource_forbidden' ? 'Action is not permitted' : 'Resource not found'); };
    const bundle = await this.bundle.current();
    if (!bundle) throw new CoreError('temporarily_unavailable', 'Service unavailable');
    const client = this.clients.find(c => c.tenant === identity.tenant_id && c.clientId === clientRef);
    const grants = bundle.tenants?.[identity.tenant_id]?.grants;
    if (!client || grants?.tenant !== identity.tenant_id || !grants.principals?.agents?.some(a => a.id === identity.principal)
      || !grants.connections?.some(c => c.id === client.connectionId && c.domain === 'landing')) deny('not_found');
    const rid = `landing:${client.connectionId}/client/${client.clientId}`;
    const matching = grants.grants.filter(g => g.subjects.includes(identity.principal)
      && (!g.expires_at || Date.parse(g.expires_at) > Date.now())
      && g.resources.some(resource => resource === rid || resource === `landing:${client.connectionId}/client/*`));
    if (!matching.length) deny('not_found');
    if (!matching.some(g => g.actions.includes(action))) deny('resource_forbidden');
    return { ...client, resourceId: rid };
  }

  async ready() { return await this.bundle.ready() === true; }
}
