import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Publisher } from "./publisher.mjs";
import { PublisherError, tracked, unknown } from "./validation.mjs";

class VercelApi {
  #token;
  constructor({ token, request = fetch, wait = delay, pollLimit = 60 }) {
    this.#token = token;
    this.request = request;
    this.wait = wait;
    this.pollLimit = pollLimit;
  }

  async #credential(binding) {
    try {
      const token = typeof this.#token === "function" ? await this.#token(binding) : this.#token;
      if (typeof token !== "string" || !token) throw Error();
      return token;
    } catch { throw new PublisherError("effect_disabled", "Vercel credentials are not configured"); }
  }

  async api(binding, path, options = {}) {
    const token = await this.#credential(binding);
    const url = new URL(path, "https://api.vercel.com");
    url.searchParams.set("teamId", binding.orgId);
    let response;
    try {
      response = await this.request(url.href, {
        ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` },
        redirect: "error", signal: AbortSignal.timeout(20000),
      });
    } catch { throw new PublisherError("temporarily_unavailable", "Vercel request failed"); }
    if (!response.ok) {
      const error = new PublisherError(response.status === 429 ? "rate_limited" : "temporarily_unavailable", `Vercel HTTP ${response.status}`);
      error.httpStatus = response.status;
      throw error;
    }
    try { return await response.json(); }
    catch { throw new PublisherError("temporarily_unavailable", "Invalid Vercel response"); }
  }

  async project(binding) {
    const project = await this.api(binding, `/v9/projects/${encodeURIComponent(binding.projectId)}`);
    if (project.id !== binding.projectId || project.accountId !== binding.orgId) throw new PublisherError("effect_disabled", "Vercel project/team mismatch");
    return project;
  }

  async production(_clientId, binding) {
    const project = await this.project(binding);
    const production = project.targets?.production;
    if (!production) return null;
    if (!production.id) throw new PublisherError("temporarily_unavailable", "Invalid production target");
    return production.meta ? production : this.api(binding, `/v13/deployments/${encodeURIComponent(production.id)}`);
  }

  async createDeployment(_clientId, binding, { files, meta }) {
    const token = await this.#credential(binding);
    if (Object.entries(files).some(([file, bytes]) => file.includes(token) || bytes.includes(Buffer.from(token)))) throw new PublisherError("invalid_input", "Secret detected in publication files");
    const project = await this.project(binding);
    const uploaded = [];
    for (const [file, bytes] of Object.entries(files)) {
      const sha = createHash("sha1").update(bytes).digest("hex");
      await this.api(binding, "/v2/files", { method: "POST", headers: { "Content-Type": "application/octet-stream", "x-vercel-digest": sha, "x-now-size": String(bytes.length) }, body: bytes });
      uploaded.push({ file, sha, size: bytes.length });
    }
    return this.api(binding, "/v13/deployments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: project.name, project: binding.projectId, target: "production", files: uploaded, meta,
        projectSettings: { framework: null, outputDirectory: ".", buildCommand: "", installCommand: "", nodeVersion: "22.x" } }),
    });
  }

  async waitUntilReady(_clientId, binding, id) {
    for (let n = 0; n < this.pollLimit; n++) {
      const deployment = await this.api(binding, `/v13/deployments/${encodeURIComponent(id)}`);
      if (deployment.readyState === "READY" && deployment.aliasAssigned && !deployment.aliasError) return;
      if (["ERROR", "CANCELED"].includes(deployment.readyState)) throw unknown();
      await this.wait(1000);
    }
    throw unknown();
  }

  async findByIntent(clientId, binding, intentId) {
    const query = new URLSearchParams({ projectId: binding.projectId, limit: "100", "meta-gxg_intent_id": intentId });
    const matches = new Map();
    const cursors = new Set();
    for (let n = 0; n < 100; n++) {
      let page;
      try { page = await this.api(binding, `/v6/deployments?${query}`); }
      catch (error) {
        if (error.httpStatus !== 400 || !query.has("meta-gxg_intent_id")) throw error;
        query.delete("meta-gxg_intent_id");
        page = await this.api(binding, `/v6/deployments?${query}`);
      }
      if (!Array.isArray(page.deployments)) throw unknown();
      for (const summary of page.deployments) {
        if (summary.meta && summary.meta.gxg_intent_id !== intentId) continue;
        const id = summary.uid ?? summary.id;
        if (!id) throw unknown();
        const deployment = await this.api(binding, `/v13/deployments/${encodeURIComponent(id)}`);
        if (deployment.projectId !== binding.projectId || deployment.meta?.gxg_intent_id !== intentId) continue;
        let promoted = deployment.readyState === "READY" && deployment.target === "production" && deployment.readySubstate === "PROMOTED";
        if (!promoted && deployment.readyState === "READY" && deployment.target === "production" && deployment.aliasAssigned && !deployment.aliasError) {
          promoted = (await this.production(clientId, binding))?.id === deployment.id;
        }
        matches.set(deployment.id, { id: deployment.id, readyState: deployment.readyState, promoted, meta: deployment.meta });
      }
      if (matches.size > 1) throw unknown();
      if (page.pagination?.next == null) return [...matches.values()][0] ?? null;
      const cursor = String(page.pagination.next);
      if (cursors.has(cursor)) throw unknown();
      cursors.add(cursor);
      query.set("until", cursor);
    }
    // A bounded search that did not reach the end is not evidence of absence.
    throw unknown();
  }

  async verify(url) {
    try {
      const response = await this.request(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
      if (response.status !== 200 || !tracked(await response.text())) throw unknown();
    } catch { throw unknown(); }
  }
}

export class VercelPublisher extends Publisher {
  constructor(options) { super({ ...options, provider: new VercelApi(options) }); }
}
