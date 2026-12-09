import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { build } from "../src/build.mjs";
import { parseCSV } from "../src/engine.mjs";

async function files(directory, prefix = "") {
  const result = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) result.push(...await files(directory, path + "/"));
    else result.push(path);
  }
  return result.sort();
}

async function normalised(directory, file, manifest) {
  const bytes = await readFile(join(directory, file));
  if (file !== "manifest.json" && !file.endsWith(".html")) return bytes;
  // A one-byte encoding preserves even invalid UTF-8 during replacement.
  let text = bytes.toString("latin1").replaceAll(manifest.id, "<BUILD_ID>");
  if (file === "manifest.json")
    text = text.replace(/("createdAt"\s*:\s*)"[^"\r\n]*"/, '$1"<CREATED_AT>"');
  return Buffer.from(text, "latin1");
}

export async function compareTrees(before, after) {
  const paths = await files(before);
  if (JSON.stringify(paths) !== JSON.stringify(await files(after)))
    throw Error("Build file list differs");
  const manifests = await Promise.all([before, after].map(async (directory) =>
    JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"))));
  for (const file of paths) {
    const [left, right] = await Promise.all([
      normalised(before, file, manifests[0]), normalised(after, file, manifests[1]),
    ]);
    if (!left.equals(right)) throw Error(`Build file differs: ${file}`);
  }
  return paths.length;
}

async function compareMain(ref) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const temporary = await mkdtemp(join(tmpdir(), "profiles-byte-identity-"));
  try {
    const baseline = join(temporary, "baseline");
    await mkdir(baseline);
    const commit = execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: root, encoding: "utf8" }).trim();
    const archive = join(temporary, "baseline.tar");
    execFileSync("git", ["archive", "--format=tar", "-o", archive, commit], { cwd: root });
    execFileSync("tar", ["-xf", archive, "-C", baseline]);
    const { build: baselineBuild } = await import(pathToFileURL(join(baseline, "src/build.mjs")));
    const rows = parseCSV(await readFile(join(baseline, "data/versions.csv"), "utf8"));
    console.log(`Baseline: ${ref} (${commit}); target=local; env={}`);
    let total = 0;
    for (const row of rows) {
      const options = { codes: [row.code], target: "local", env: {} };
      const before = await baselineBuild({ ...options, root: baseline, outputRoot: join(temporary, "before") });
      const after = await build({ ...options, root, outputRoot: join(temporary, "after") });
      const count = await compareTrees(before.directory, after.directory);
      total += count;
      console.log(`PASS ${row.code}: ${count} files byte-identical`);
    }
    console.log(`PASS ${rows.length}/${rows.length} versions; ${total} files compared; only build id and manifest.createdAt normalised.`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === "--compare" && args.length === 3)
      console.log(`PASS ${await compareTrees(args[1], args[2])} files byte-identical`);
    else if (args.length <= 1 && !args[0]?.startsWith("-")) await compareMain(args[0] || "origin/main");
    else throw Error("Usage: node scripts/compare-builds.mjs [origin/main] | --compare <before> <after>");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
