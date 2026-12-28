import inputSchema from "../../schemas/landing-publish.input.json" with { type: "json" };
import { canonicalize, canonicalHash, normalize, parseCanonicalJSON } from "./canonical.mjs";
import { CoreError, invalidInput } from "./errors.mjs";
import { assertContentSchema, validateSchema } from "./schema.mjs";

function manifestError(field) {
  throw new CoreError("internal_error", "incomplete catalogue validation metadata", field);
}

function rejectControlCharacters(value, field = "$") {
  if (typeof value === "string") {
    if (/[\u0000-\u001f\u007f-\u009f]/u.test(value)) invalidInput(field, "control characters are forbidden");
  } else if (Array.isArray(value)) {
    value.forEach((entry, i) => rejectControlCharacters(entry, `${field}[${i}]`));
  } else if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) rejectControlCharacters(entry, field === "$" ? key : `${field}.${key}`);
  }
}

// Section content schemas define which of these a section may carry; the kinds match src/adapters/catalogue/checks/page.mjs.
const EXTRA_MEDIA_KINDS = { poster: ["wide", "square"], companion: ["screen"], scene: ["wide"], security: ["screen"] };

function validateMedia(value, field, profile, manifest) {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((entry, i) => validateMedia(entry, `${field}[${i}]`, profile, manifest));
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    const path = `${field}.${key}`;
    if (key === "media") {
      validateSchema(entry, { type: "object", required: ["image"], properties: { image: inputSchema.$defs.slug }, additionalProperties: true }, path);
      for (const [ref, kinds] of Object.entries({ image: manifest.media_kinds, ...EXTRA_MEDIA_KINDS })) {
        if (entry[ref] === undefined) continue;
        validateSchema(entry[ref], inputSchema.$defs.slug, `${path}.${ref}`);
        const image = profile.images?.find(image => image.id === entry[ref]);
        if (!image) invalidInput(`${path}.${ref}`, "image is absent from the pinned profile");
        if (!kinds.includes(image.kind)) invalidInput(`${path}.${ref}`, "media kind is not accepted by this variant");
      }
    } else validateMedia(entry, path, profile, manifest);
  }
}

export function normalizePublishInput(input) {
  const args = typeof input === "string" ? parseCanonicalJSON(input) : normalize(input);
  rejectControlCharacters(args);
  validateSchema(args, inputSchema);
  if (args.operation === undefined) {
    if (args.utm_campaign === undefined) invalidInput("utm_campaign", "supply a legacy campaign or operation:new for engine-generated UTM");
    if (args.landing_id !== undefined || args.channel_context !== undefined) invalidInput("operation", "identity and channel context require an explicit operation");
  } else {
    if (args.utm_campaign !== undefined) invalidInput("utm_campaign", "the engine generates the campaign in identity mode");
    if ((args.operation === "republish") !== (args.landing_id !== undefined)) invalidInput("landing_id", "only republish requires an existing landing ID");
    for (const [key, value] of Object.entries(args.channel_context ?? {})) {
      // Checked here, not as a schema pattern: the Hub gateway compiles schema patterns with Python re, which has no \p{...}.
      if (!/^[\p{L}\p{N} _.|:-]{1,100}$/u.test(value)) invalidInput(`channel_context.${key}`, "only letters, digits, space and _.|:- are allowed");
      // Same phone/date rule as the visitor sanitizer; unsafe channel data never enters a link.
      const groups = value.replace(/\p{N}{16,}/gu, "x").match(/\p{N}(?:[ _.|:-]*\p{N})*/gu) ?? [];
      if (groups.some(group => group.replace(/[ _.|:-]/g, "").length >= 7 && !/^20\d\d([ _.-]?)(0[1-9]|1[0-2])\1(0[1-9]|[12]\d|3[01])$/.test(group))) invalidInput(`channel_context.${key}`, "phone-like channel values are forbidden");
    }
  }
  return args;
}

export function validatePublishInput(input, { profile, catalogue }) {
  const args = normalizePublishInput(input);
  if (profile?.client_id !== args.client_ref) invalidInput("client_ref", "resolved profile does not match client");
  if (!Number.isSafeInteger(profile.version) || profile.version < 1) invalidInput("profile_version", "resolved profile has no valid version");
  if (args.profile_version !== undefined && args.profile_version !== profile.version) throw new CoreError("conflict", "resolved profile does not match requested version", "profile_version");
  if (!Array.isArray(catalogue?.types)) manifestError("catalogue.types");
  if (args.analytics.ab && args.variants.length < 2) invalidInput("analytics.ab", "A/B requires at least two variants");
  const keys = new Set();
  for (const [i, page] of args.variants.entries()) {
    const field = `variants[${i}]`;
    if (keys.has(page.key)) invalidInput(`${field}.key`, "duplicate variant key");
    keys.add(page.key);
    if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(page.locale)) invalidInput(`${field}.locale`, "locale must look like en or en-US");
    // A profile may narrow locales; without the field any well-formed locale passes.
    if (profile.locales !== undefined && !profile.locales.includes(page.locale)) invalidInput(`${field}.locale`, "locale is absent from the profile");
    let headings = 0;
    for (const [j, section] of page.sections.entries()) {
      const sectionField = `${field}.sections[${j}]`;
      const type = catalogue.types.find(type => type.type === section.type);
      if (!type) invalidInput(`${sectionField}.type`, "unknown section type");
      const manifest = type.variants?.find(variant => variant.id === section.variant);
      if (!manifest) invalidInput(`${sectionField}.variant`, "unknown section variant");
      if (!Array.isArray(manifest.shown_fields) || !Array.isArray(manifest.media_kinds) || !Number.isSafeInteger(manifest.h1_count) || manifest.h1_count < 0 || !manifest.options) manifestError(sectionField);
      assertContentSchema(type.content_schema, `${sectionField}.content`);
      assertContentSchema(manifest.options, `${sectionField}.options`);
      validateSchema(section.content, type.content_schema, `${sectionField}.content`);
      for (const key of Object.keys(section.content)) {
        if (!manifest.shown_fields.includes(key)) invalidInput(`${sectionField}.content.${key}`, "field is not shown by this variant");
      }
      validateSchema(section.options ?? {}, manifest.options, `${sectionField}.options`);
      validateMedia(section.content, `${sectionField}.content`, profile, manifest);
      headings += manifest.h1_count;
    }
    if (page.sections[0].type !== "hero" || page.sections.at(-1).type !== "lead") invalidInput(`${field}.sections`, "hero must be first and lead last");
    if (page.sections.filter(section => section.type === "hero").length !== 1 || page.sections.filter(section => section.type === "lead").length !== 1 || headings !== 1) invalidInput(`${field}.sections`, "expected one hero, one lead and exactly one h1");
    if ([...canonicalize(page)].length > 20000) invalidInput(field, "variant exceeds the 20000-character Hub preview limit");
  }
  return args;
}

// A published page's short public code: the whole first path segment of its URL, `${baseUrl}/<code>/`.
// It always holds a digit, so it never equals a word-like path the studio or the Hub serves at the root;
// the explicit list names the root segments both deployments serve today.
export const PAGE_CODE = /^(?=[a-z0-9]*[0-9])[a-z0-9]{6}$/;
export const RESERVED_ROOT_SEGMENTS = new Set(["h", "v", "api", "assets", "_astro", "_assets", "_tracking", "landing.css", "landing.js", "index.html", "404.html", "favicon.ico", "robots.txt", "sitemap.xml"]);
export const isPageCode = code => typeof code === "string" && PAGE_CODE.test(code) && !RESERVED_ROOT_SEGMENTS.has(code);

export function planUrls(input, binding) {
  if (!binding || binding.clientId !== input.client_ref) invalidInput("binding.clientId", "engine binding must match the requested client");
  const { baseUrl } = binding;
  validateSchema(input.hypothesis?.key, inputSchema.$defs.slug, "hypothesis.key");
  if (input.route_key !== undefined && !/^l-[a-p]{32}-r-[a-p]{32}$/.test(input.route_key)) invalidInput("route_key", "invalid publication route");
  validateSchema(input.variants, { type: "array", minItems: 1, maxItems: 4 }, "variants");
  if (typeof baseUrl !== "string" || !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._/-]*)?$/u.test(baseUrl) || /\s/u.test(baseUrl)) invalidInput("binding.baseUrl", "expected a clean HTTPS base URL");
  let url;
  try { url = new URL(baseUrl); } catch { invalidInput("binding.baseUrl", "invalid base URL"); }
  if (baseUrl.split("/").some(part => part === "." || part === "..") || url.username || url.password || url.search || url.hash) invalidInput("binding.baseUrl", "unsafe base URL");
  // Publications reserved before short codes keep their /h/<route>/<variant>/ path.
  const codes = input.page_codes;
  if (codes !== undefined && (input.route_key === undefined || codes === null || typeof codes !== "object" || Array.isArray(codes)
    || Object.keys(codes).length !== input.variants.length || !Object.values(codes).every(isPageCode)
    || new Set(Object.values(codes)).size !== input.variants.length)) invalidInput("page_codes", "invalid page codes");
  const base = baseUrl.replace(/\/+$/, "");
  const entries = input.variants.map((page, i) => {
    validateSchema(page.key, inputSchema.$defs.slug, `variants[${i}].key`);
    if (codes && !Object.hasOwn(codes, page.key)) invalidInput("page_codes", "every variant needs a page code");
    return [page.key, codes ? `${base}/${codes[page.key]}/` : `${base}/h/${input.route_key ?? input.hypothesis.key}/${page.key}/`];
  });
  if (new Set(entries.map(([key]) => key)).size !== entries.length) invalidInput("variants", "duplicate variant key");
  return Object.fromEntries(entries);
}

// Identity and the resolved, checksum-verified profile are trusted adapter inputs.
export function preparePublication(input, context) {
  const args = validatePublishInput(input, context);
  const { profile, profileChecksum, catalogue, identity, connectionId } = context;
  if (!/^[a-f0-9]{64}$/.test(profileChecksum ?? "")) invalidInput("profile_checksum", "expected a verified SHA-256 checksum");
  if (typeof catalogue.catalogue_version !== "string" || !catalogue.catalogue_version || catalogue.catalogue_version.length > 100) manifestError("catalogue.catalogue_version");
  const { idempotency_key, business_task_id, ...pageArgs } = args;
  if (args.operation && !context.publication) throw new CoreError("internal_error", "A durable publication reservation is required");
  const canonical_args = normalize({ ...pageArgs, ...(args.operation ? context.publication : {}), profile_version: profile.version, profile_checksum: profileChecksum, catalogue_version: catalogue.catalogue_version });
  return publicationPlan(canonical_args, { idempotency_key, business_task_id }, { identity, connectionId, binding: context.binding });
}

// Reconstruct the response and envelope from validated canonical inputs, including stored pins.
export function publicationPlan(canonical_args, { idempotency_key, business_task_id }, { identity, connectionId, binding }) {
  if (!identity?.tenant_id || !identity.principal || !/^[a-z0-9][a-z0-9_-]*$/.test(connectionId ?? "")) throw new CoreError("internal_error", "verified identity and connection are required");
  const planned_urls = planUrls(canonical_args, binding);
  const planned_utm_urls = canonical_args.operation && Object.fromEntries(Object.entries(planned_urls).map(([key, url]) => {
    const query = new URLSearchParams({ utm_campaign: canonical_args.utm_campaign, utm_content: canonical_args.variant_content[key] });
    for (const name of ["source", "medium"]) if (canonical_args.channel_context[name] !== undefined) query.set(`utm_${name}`, canonical_args.channel_context[name]);
    return [key, `${url}?${query}`];
  }));
  const resource_id = `landing:${connectionId}/client/${canonical_args.client_ref}`;
  const envelope = { tool_key: "landing.page.propose_publish", tool_version: "1.0.0", tenant_id: identity.tenant_id, connection_id: connectionId, resource_id, args: canonical_args };
  const preview = {
    schema_version: 1, title: "Publish landing pages",
    target: { label: canonical_args.client_ref, rid: resource_id },
    fields: [
      { label: "Hypothesis", value: canonical_args.hypothesis.statement, kind: "multiline" },
      ...canonical_args.variants.map(page => ({ label: `Variant ${page.key}`, value: canonicalize(page), kind: "multiline" })),
    ],
  };
  return {
    landing_id: canonical_args.operation ? canonical_args.landing_id : `${canonical_args.client_ref}/${canonical_args.hypothesis.key}`, planned_urls, preview,
    ...(canonical_args.operation ? { revision_id: canonical_args.revision_id, planned_utm_urls } : {}),
    intent: {
      tool_key: envelope.tool_key, tool_version: envelope.tool_version, connection_id: connectionId, resource_id,
      canonical_args, canonical_args_hash: canonicalHash(envelope), preview, requester: { ...identity }, idempotency_key,
      ...(business_task_id === undefined ? {} : { business_task_id }),
    },
  };
}

export async function proposePublish(input, context) {
  const { intent, ...plan } = preparePublication(input, context);
  const { intent_id, status } = await context.intentStore.create(intent);
  return { intent_id, status, ...plan };
}
