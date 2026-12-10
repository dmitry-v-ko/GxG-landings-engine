import { Publisher } from "./publisher.mjs";
import { PublisherError, tracked } from "./validation.mjs";

export class FakeVercel {
  deployments = [];
  productionByClient = new Map();
  verified = [];
  brokenUrls = new Set();
  unavailable = false;
  loseCreateResponse = false;

  check() { if (this.unavailable) throw new PublisherError("temporarily_unavailable", "Provider unavailable"); }
  async production(clientId) { this.check(); return this.productionByClient.get(clientId) ?? null; }
  async createDeployment(clientId, binding, { files, meta }) {
    this.check();
    const deployment = { id: `dpl_${this.deployments.length + 1}`, clientId, binding, files, meta, readyState: "READY", promoted: true };
    this.deployments.push(deployment);
    this.productionByClient.set(clientId, deployment);
    if (this.loseCreateResponse) throw Error("Simulated lost response");
    return deployment;
  }
  async waitUntilReady() { this.check(); }
  async findByIntent(clientId, _binding, intentId) {
    this.check();
    const found = this.deployments.filter(d => d.clientId === clientId && d.meta.gxg_intent_id === intentId);
    if (found.length > 1) throw Error("Ambiguous intent");
    return found[0] ?? null;
  }
  async verify(url) {
    this.check();
    this.verified.push(url);
    const deployment = [...this.productionByClient.values()].find(d => url.startsWith(`${d.binding?.baseUrl}/`));
    const path = deployment && `${url.slice(deployment.binding.baseUrl.length + 1)}index.html`;
    if (this.brokenUrls.has(url) || !tracked(deployment?.files[path]?.toString("utf8") ?? "")) throw Error("Public page verification failed");
  }
}

export class FakePublisher extends Publisher {
  constructor(options) { super({ ...options, provider: options.provider ?? new FakeVercel() }); }
}
