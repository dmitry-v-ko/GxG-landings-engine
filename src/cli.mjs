#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { readProject, build } from "./build.mjs";
import { checkProfiles } from "./profiles.mjs";
import { validateRows, render } from "./engine.mjs";
import { assertTracking } from "./analytics.mjs";
import { stats, parseStatsArgs } from "./stats.mjs";
import { deploy, vercelIds } from "./deploy.mjs";
import { bundleCommand } from "./bundle-cli.mjs";
import { supabaseBundleStore } from "./adapters/bundles/supabase.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2),
  command = args.shift() || "help";
const codesIndex = args.indexOf("--versions"),
  codes = codesIndex >= 0 ? args[codesIndex + 1]?.split(",") : undefined;
const allowed = new Set(["--versions", "--prod", "--preview"]);
try {
  for (let i = 0; command !== "stats" && command !== "bundle" && i < args.length; i++) {
    if (!allowed.has(args[i])) throw Error("Неизвестный аргумент " + args[i]);
    if (args[i] === "--versions") {
      if (!args[i + 1] || args[i + 1].startsWith("--"))
        throw Error("--versions требует список кодов через запятую");
      i++;
    }
  }
  if (args.includes("--prod") && args.includes("--preview"))
    throw Error("--prod и --preview нельзя указывать вместе");
  if (command === "bundle") {
    console.log(JSON.stringify(await bundleCommand(supabaseBundleStore(), args), null, 2));
  } else if (command === "validate") {
    await checkProfiles(root);
    const p = await readProject(root);
    validateRows(p.rows);
    const warnings = assertTracking(
      p.rows.map((row) => ({ row, html: render(p.template, row, p.settings) })),
      { settings: p.settings, target: "local" },
    );
    warnings.forEach((w) => console.warn("Внимание: " + w));
    console.log(`Проверено версий: ${p.rows.length}, аналитика есть на каждой`);
  } else if (command === "stats") {
    const options = parseStatsArgs(args);
    const { rows } = await readProject(root);
    console.log(JSON.stringify(await stats({ ...options, rows }), null, 2));
  } else if (command === "build" || command === "deploy") {
    if (command === "deploy") vercelIds();
    const result = await build({
      root,
      codes,
      target:
        command === "build"
          ? "local"
          : args.includes("--prod")
            ? "production"
            : "staging",
    });
    result.manifest.analytics.warnings.forEach((w) =>
      console.warn("Внимание: " + w),
    );
    console.log(
      JSON.stringify(
        {
          buildId: result.id,
          directory: result.directory,
          versions: result.manifest.versions,
        },
        null,
        2,
      ),
    );
    if (command === "deploy")
      console.log(
        JSON.stringify(
          await deploy(result, {
            production: args.includes("--prod"),
            preview: args.includes("--preview"),
            onProgress: console.log,
          }),
          null,
          2,
        ),
      );
  } else if (command === "help")
    console.log(
      "npm start\nnpm run check\nnpm run build -- --versions budget,goals\nnpm run deploy -- --versions budget,goals [--prod | --preview]\nnpm run -s stats -- versions|traffic|pairs|designs|buttons|health [--days 14] [--env production|staging]\nnpm run -s stats -- proof --marker proof-123\nnode src/cli.mjs bundle pair|run|show --client reverse --company reverse ...\nБез --versions собираются все строки enabled=true.",
    );
  else throw Error("Неизвестная команда " + command);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
