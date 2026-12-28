import { readFile, readdir, lstat } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { hash as sha256 } from "./engine.mjs";
import { validateLeadDelivery, assertSeparateLoopsKeys } from "./loops.mjs";
import { validateClientAnalytics } from "./client-analytics.mjs";
import { faviconAssets, FAVICON_NAME } from "./favicon.mjs";

export function profilesDirectory(root, env = process.env) {
  return resolve(root, env.CLIENT_PROFILES_DIR || "clients");
}

// The local stand serves one client: LOCAL_LEAD_CLIENT picks it for the page, consent and lead delivery alike.
export async function loadProfile(root, env = process.env, id = env.LOCAL_LEAD_CLIENT || "reverse") {
  if (id !== "_template" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))
    throw Error("Invalid profile id: " + id);
  const directory = join(profilesDirectory(root, env), id);
  const profile = JSON.parse(await readFile(join(directory, "profile.json"), "utf8"));
  if (profile?.id !== id || !/^[a-z0-9]+(?:-[a-z0-9]+)*-[1-9][0-9]*$/.test(profile?.defaultLandingStyle))
    throw Error(`Invalid profile.json: ${id} requires its id and a numbered defaultLandingStyle`);
  validateLeadDelivery(profile.leadDelivery, id);
  validateClientAnalytics(profile.analytics, `${id}/profile.json analytics`);
  const style = join(directory, "landings/styles", profile.defaultLandingStyle);
  const assets = join(directory, "landings/assets");
  return {
    directory,
    profile,
    favicon: await studioFavicon(profile.favicon, assets, `${id}/profile.json`),
    versions: join(directory, "landings/versions.csv"),
    template: join(style, "template.html"),
    styles: join(style, "landing.css"),
    assets,
  };
}

async function inspect(path) {
  const info = await lstat(path);
  if (info.isSymbolicLink()) throw Error(`public-safe: symbolic link is not allowed: ${path}`);
  if (!info.isFile() && !info.isDirectory()) throw Error(`public-safe: unsupported file type: ${path}`);
  return info;
}

async function filesUnder(directory, visit = () => {}) {
  const files = [];
  async function walk(path, relative) {
    const info = await inspect(path);
    await visit(path, relative, info);
    if (info.isFile()) files.push(relative);
    else for (const name of (await readdir(path)).sort())
      await walk(join(path, name), relative ? relative + "/" + name : name);
  }
  await walk(directory, "");
  return files.sort();
}

export async function hashPath(path) {
  if ((await inspect(path)).isFile()) return sha256(await readFile(path));
  const entries = [];
  for (const relative of await filesUnder(path))
    entries.push([relative, sha256(await readFile(join(path, relative)))]);
  return sha256(JSON.stringify(entries));
}

async function checkLocks(directory) {
  const lockPath = join(directory, "lock.json");
  let text;
  try {
    text = await readFile(lockPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw Error(`lock.json: cannot read ${lockPath}: ${error.message}`);
  }
  let locks;
  try {
    locks = JSON.parse(text);
  } catch {
    throw Error(`lock.json: invalid JSON: ${lockPath}`);
  }
  if (!locks || typeof locks !== "object" || Array.isArray(locks))
    throw Error(`lock.json: expected a path-to-sha256 object: ${lockPath}`);
  for (const [entry, expected] of Object.entries(locks)) {
    if (!entry || entry.includes("\\") || entry.split("/").some((part) => ["", ".", ".."].includes(part)) || !/^[a-f0-9]{64}$/.test(expected))
      throw Error(`lock.json: invalid relative path or sha256: ${lockPath}: ${entry}`);
    let actual;
    try {
      actual = await hashPath(join(directory, entry));
    } catch (error) {
      throw Error(`lock.json: cannot read locked entry ${directory}/${entry}: ${error.message}`);
    }
    if (actual !== expected)
      throw Error(`lock.json: locked entry changed: ${directory}/${entry}`);
  }
}

export async function checkProfiles(root, env = process.env) {
  const directory = profilesDirectory(root, env);
  const fontFolders = new Set();
  await filesUnder(directory, (path, relative, info) => {
    const parts = relative.split("/");
    if (parts.some((part) => ["_source", "trial", "removed"].includes(part.toLowerCase())))
      throw Error(`public-safe: forbidden path segment: ${path}`);
    if (!info.isFile()) return;
    const extension = extname(path).toLowerCase();
    if ([".pdf", ".zip", ".psd", ".ai", ".fig"].includes(extension))
      throw Error(`public-safe: forbidden extension ${extension}: ${path}`);
    const video = [".mp4", ".webm"].includes(extension);
    if (video && (parts.length < 4 || parts[1] !== "landings" || parts[2] !== "assets"))
      throw Error(`public-safe: video outside <client>/landings/assets/: ${path}`);
    const limit = video ? 25 : 5;
    if (info.size > limit * 1024 * 1024)
      throw Error(`public-safe: file exceeds ${limit} MB: ${path}`);
    if ([".woff", ".woff2", ".ttf", ".otf"].includes(extension))
      fontFolders.add(join(path, ".."));
  });
  for (const folder of fontFolders) {
    const entries = await readdir(folder, { withFileTypes: true });
    if (!entries.some((entry) => entry.isFile() && /^(LICENSE|OFL)/i.test(entry.name)))
      throw Error(`public-safe: font folder requires a LICENSE* or OFL* licence file: ${folder}`);
  }
  const profiles = [];
  for (const entry of await readdir(directory, { withFileTypes: true }))
    if (entry.isDirectory()) {
      await checkLocks(join(directory, entry.name));
      profiles.push((await loadProfile(root, env, entry.name)).profile);
    }
  assertSeparateLoopsKeys(profiles);
}

// Studio and local builds: clients/<id>/profile.json `favicon` names files in the client's landings/assets; the
// pages link them as /assets/<name>, and the build copies every referenced /assets file into its output.
export async function studioFavicon(favicon, assetsDirectory, label = "profile.json") {
  if (favicon === undefined) return { files: {}, links: [], html: "" };
  if (!favicon || typeof favicon !== "object" || Array.isArray(favicon) || typeof favicon.icon !== "string" ||
      Object.keys(favicon).some((key) => !["icon", "apple_touch_icon"].includes(key)) ||
      Object.values(favicon).some((name) => typeof name !== "string" || !FAVICON_NAME.test(name)))
    throw Error(`${label} favicon: expected { icon, apple_touch_icon? } PNG file names in landings/assets`);
  return faviconAssets(favicon, async (name) => {
    const path = join(assetsDirectory, name);
    if (!(await lstat(path)).isFile()) throw Error(`${label} favicon: ${name} is not a regular file`);
    return readFile(path);
  }, (name) => `/assets/${name}`);
}
