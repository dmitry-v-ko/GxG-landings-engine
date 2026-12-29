import { parse } from "parse5";
import { canonicalHash } from "../../core/canonical.mjs";
import { PrivateState } from "./state.mjs";
import { PublisherError, unknown, encodeFiles, decodeFiles, pageUrls, PAGE_FILE } from "./validation.mjs";

// The waitlist function under api/ serves every landing of the client: the newest publication replaces it.
// Pages and assets stay immutable.
const shared = path => path.startsWith("api/");
// The waitlist page registry is the exception: entries of earlier pages are kept and can never change,
// so an old page keeps the consent text version it was published with.
const PAGES = "api/_lib/pages.json";
function mergePages(live, next) {
  let a, b;
  try {
    a = JSON.parse(Buffer.from(live, "base64").toString("utf8"));
    b = JSON.parse(Buffer.from(next, "base64").toString("utf8"));
  } catch { throw new PublisherError("conflict", "Unreadable waitlist page registry"); }
  for (const [key, value] of Object.entries(b))
    if (Object.hasOwn(a, key) && canonicalHash(a[key]) !== canonicalHash(value)) throw new PublisherError("conflict", "A published page cannot change its waitlist entry");
  return Buffer.from(JSON.stringify({ ...a, ...b })).toString("base64");
}

function publishedMetadata(bytes) {
  const children = parse(Buffer.from(bytes, "base64").toString("utf8")).childNodes.find(node => node.tagName === "html").childNodes;
  const title = children.find(node => node.tagName === "head")?.childNodes.find(node => node.tagName === "title")
    ?.childNodes[0]?.value.trim().slice(0, 120);
  const attrs = children.find(node => node.tagName === "body")?.attrs ?? [];
  const campaign = attrs.find(attr => attr.name === "data-campaign")?.value;
  return { title, campaign };
}

// Authentication, dispatch CAS, grants and build gates are the inbound adapter's responsibility.
export class Publisher {
  constructor({ stateDirectory, bindings, provider, buildTimeoutMs = 120000 }) {
    this.state = new PrivateState(stateDirectory, { buildTimeoutMs });
    this.bindings = structuredClone(bindings);
    this.provider = provider;
    for (const [clientId, binding] of Object.entries(this.bindings)) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(clientId) || !/^https:\/\/[a-z0-9.-]+$/.test(binding.baseUrl)
        || !/^prj_[A-Za-z0-9]+$/.test(binding.projectId) || !/^team_[A-Za-z0-9]+$/.test(binding.orgId)) throw new PublisherError("invalid_input", "Invalid engine-owned client binding");
    }
    const targets = Object.values(this.bindings).map(b => `${b.orgId}/${b.projectId}`);
    if (new Set(targets).size !== targets.length) throw new PublisherError("invalid_input", "Clients must not share a Vercel project");
  }

  binding(clientId) {
    if (!Object.hasOwn(this.bindings, clientId)) throw new PublisherError("not_found", "Unknown client");
    return this.bindings[clientId];
  }

  async liveSet({ clientId }) {
    this.binding(clientId);
    const { live } = await this.state.read(clientId);
    return { ...live, files: decodeFiles(live.files) };
  }

  async searchPublished({ clientId, query = "", limit = 25, offset = 0 }) {
    const binding = this.binding(clientId);
    const { live } = await this.state.read(clientId);
    const current = await this.provider.production(clientId, binding);
    if ((current?.id ?? null) !== live.deploymentId || (current?.meta?.gxg_build_id ?? null) !== live.buildId)
      throw new PublisherError("temporarily_unavailable", "Production publication state is not current");

    const normalize = value => value.normalize("NFKC").toLowerCase().replaceAll("-", " ");
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    const seen = new Set();
    const pages = [];
    for (const { urls, inputs } of [...live.landings].reverse()) {
      for (const url of urls) {
        const path = new URL(url).pathname;
        const route = /^\/h\/([a-z0-9-]+)\/([a-z0-9-]+)\/$/.exec(path);
        const html = live.files[`${path.slice(1)}index.html`];
        if (!route || !html || seen.has(path)) continue;
        seen.add(path);
        const [, slug, variant] = route;
        const hypothesis = inputs?.hypothesis?.key ?? slug;
        const metadata = inputs ? {} : publishedMetadata(html);
        const title = inputs?.variants?.find(page => page.key === variant)?.seo?.title ?? metadata.title;
        const campaign = inputs?.utm_campaign ?? metadata.campaign;
        const link = binding.baseUrl + path;
        const text = normalize([hypothesis, variant, title, campaign, link].join(" "));
        if (terms.every(term => text.includes(term))) {
          pages.push({ url: link, hypothesis, variant, ...(title ? { title } : {}), ...(campaign ? { utm_campaign: campaign } : {}) });
        }
      }
    }
    const end = offset + limit;
    return { pages: pages.slice(offset, end), next_offset: end < pages.length ? end : null };
  }

  async verify(urls) {
    for (const url of urls) {
      if (!Object.values(this.bindings).some(b => url.startsWith(`${b.baseUrl}/`) && PAGE_FILE.test(`${url.slice(b.baseUrl.length + 1)}index.html`))) throw new PublisherError("invalid_input", "Verification URL is outside client bindings");
    }
    const checked = await Promise.allSettled(urls.map(url => this.provider.verify(url)));
    if (checked.some(result => result.status === "rejected")) throw unknown();
    return true;
  }

  async confirmedPublication({ clientId, intentId, inputs, plannedUrls }) {
    const binding = this.binding(clientId);
    const state = await this.state.read(clientId);
    const attempt = state.attempts.find(a => a.intentId === intentId);
    const landing = state.live.landings.find(p => p.intentId === intentId);
    if (!attempt?.result || !landing || canonicalHash(landing.inputs) !== canonicalHash(inputs)
      || canonicalHash([...attempt.result.urls].sort()) !== canonicalHash(Object.values(plannedUrls).sort())) return false;
    const production = await this.provider.production(clientId, binding);
    if (production?.id !== state.live.deploymentId || production?.meta?.gxg_build_id !== state.live.buildId) return false;
    await this.verify(attempt.result.urls);
    return true;
  }

  async deploy({ clientId, files, intentId, inputs = null, plannedUrls, catalogue }) {
    const binding = this.binding(clientId);
    if (typeof intentId !== "string" || !intentId || intentId.length > 256) throw new PublisherError("invalid_input", "Invalid intent ID");
    return this.state.lock(`intent.${canonicalHash(intentId)}`, () => this.state.lock(clientId, async () => {
      for (const other of Object.keys(this.bindings)) {
        if (other !== clientId && (await this.state.read(other)).attempts.some(a => a.intentId === intentId)) throw new PublisherError("conflict", "Intent is already bound to another client");
      }
      const state = await this.state.read(clientId);
      if (catalogue) {
        const previous = state.attempts.find(a => a.intentId === intentId);
        if (previous) {
          if (previous.inputsHash !== canonicalHash(inputs)) throw new PublisherError("conflict", "Intent content changed");
          if (previous.result) return previous.result;
          throw unknown();
        }
        if (state.attempts.some(a => !a.result)) throw unknown();
        const rebuilt = {};
        for (const landing of state.live.landings) {
          const retained = encodeFiles(await catalogue.build(landing.inputs));
          for (const [path, bytes] of Object.entries(retained)) {
            if (state.live.files[path] !== bytes) throw new PublisherError("conflict", "Pinned catalogue rebuild changed a live file");
            rebuilt[path] = bytes;
          }
        }
        if (canonicalHash(rebuilt) !== canonicalHash(Object.fromEntries(Object.entries(state.live.files).filter(([path]) => !shared(path))))) throw new PublisherError("conflict", "Pinned catalogue rebuild omitted a live file");
        files = await catalogue.build(inputs);
      }
      const encoded = encodeFiles(files);
      const urls = pageUrls(encoded, binding.baseUrl);
      if (plannedUrls && JSON.stringify([...Object.values(plannedUrls)].sort()) !== JSON.stringify([...urls].sort())) throw new PublisherError("invalid_input", "Built URLs differ from approved planned URLs");
      const fingerprint = canonicalHash({ files: encoded, inputs });
      const previous = state.attempts.find(a => a.intentId === intentId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new PublisherError("conflict", "Intent content changed");
        if (previous.result) return previous.result;
        throw unknown();
      }
      if (state.attempts.some(a => !a.result)) throw unknown();
      const production = await this.provider.production(clientId, binding);
      if (production ? production.meta?.gxg_build_id !== state.live.buildId || production.id !== state.live.deploymentId : state.live.deploymentId !== null) {
        throw new PublisherError("conflict", "Production changed outside the engine; operator reconciliation is required");
      }
      for (const [path, bytes] of Object.entries(encoded)) {
        if (!shared(path) && Object.hasOwn(state.live.files, path) && state.live.files[path] !== bytes) throw new PublisherError("conflict", "A live file cannot be overwritten by another intent");
      }
      const merged = { ...state.live.files, ...encoded };
      if (Object.hasOwn(encoded, PAGES) && Object.hasOwn(state.live.files, PAGES)) merged[PAGES] = mergePages(state.live.files[PAGES], encoded[PAGES]);
      const buildId = canonicalHash({ intentId, fingerprint, previousBuild: state.live.buildId });
      const candidate = {
        buildId, deploymentId: null,
        files: merged,
        landings: [...state.live.landings, { intentId, buildId, inputs, urls }],
      };
      const attempt = { intentId, fingerprint, inputsHash: canonicalHash(inputs), candidate };
      state.attempts.push(attempt);
      // Durable fence precedes the request. Even a crash before POST needs reconcile, never another POST.
      await this.state.write(clientId, state);
      try {
        const deployed = await this.provider.createDeployment(clientId, binding, {
          files: decodeFiles(candidate.files), meta: { gxg_intent_id: intentId, gxg_build_id: buildId },
        });
        if (!deployed?.id) throw unknown();
        candidate.deploymentId = deployed.id;
        await this.state.write(clientId, state);
        await this.provider.waitUntilReady(clientId, binding, deployed.id);
        const current = await this.provider.production(clientId, binding);
        if (current?.id !== deployed.id || current?.meta?.gxg_build_id !== buildId) throw unknown();
        await this.verify(candidate.landings.flatMap(p => p.urls));
        attempt.result = { deploymentId: deployed.id, buildId, urls };
        state.live = candidate;
        delete attempt.candidate;
        await this.state.write(clientId, state);
        return attempt.result;
      } catch { throw unknown(); }
    }));
  }

  async findByIntent(intentId) {
    let found = null;
    for (const [clientId, binding] of Object.entries(this.bindings)) {
      const deployment = await this.provider.findByIntent(clientId, binding, intentId);
      if (!deployment) continue;
      if (found) throw unknown();
      found = deployment;
      if (deployment.readyState !== "READY" || !deployment.promoted) continue;
      await this.state.lock(clientId, async () => {
        const state = await this.state.read(clientId);
        const attempt = state.attempts.find(a => a.intentId === intentId);
        if (!attempt?.candidate) return;
        const { candidate } = attempt;
        const current = await this.provider.production(clientId, binding);
        if (deployment.meta?.gxg_build_id !== candidate.buildId || current?.id !== deployment.id || current?.meta?.gxg_build_id !== candidate.buildId) throw unknown();
        await this.verify(candidate.landings.flatMap(p => p.urls));
        candidate.deploymentId = deployment.id;
        attempt.result = { deploymentId: deployment.id, buildId: candidate.buildId, urls: candidate.landings.find(p => p.intentId === intentId).urls };
        state.live = candidate;
        delete attempt.candidate;
        await this.state.write(clientId, state);
      });
    }
    return found;
  }
}

export async function executePublication(publisher, input) {
  try {
    const result = await publisher.deploy(input);
    return { operation_id: input.intentId, status: "succeeded", reconciliation_required: false, effect_ref: result.buildId, provider_receipt_ref: result.deploymentId };
  } catch (error) {
    const status = error.outcome === "failed_before_effect" ? "failed_before_effect" : "outcome_unknown";
    return { operation_id: input.intentId, status, reconciliation_required: status === "outcome_unknown" };
  }
}

export async function reconcilePublication(publisher, { intent_id, execution_id }) {
  try {
    const deployment = await publisher.findByIntent(intent_id);
    return { intent_id, execution_id, finding: deployment ? deployment.readyState === "READY" && deployment.promoted ? "executed" : "unknown" : "not_executed", ...(deployment ? { provider_operation_id: deployment.id } : {}) };
  } catch { return { intent_id, execution_id, finding: "unknown" }; }
}
