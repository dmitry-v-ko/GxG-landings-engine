#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { readProject, build } from "./build.mjs";
import { validateRows } from "./engine.mjs";
import { deploy, vercelIds } from "./deploy.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2),
  command = args.shift() || "help";
const codesIndex = args.indexOf("--versions"),
  codes = codesIndex >= 0 ? args[codesIndex + 1]?.split(",") : undefined;
const allowed = new Set(["--versions", "--prod", "--preview"]);
try {
  for (let i = 0; i < args.length; i++) {
    if (!allowed.has(args[i])) throw Error("Неизвестный аргумент " + args[i]);
    if (args[i] === "--versions") {
      if (!args[i + 1] || args[i + 1].startsWith("--"))
        throw Error("--versions требует список кодов через запятую");
      i++;
    }
  }
  if (args.includes("--prod") && args.includes("--preview"))
    throw Error("--prod и --preview нельзя указывать вместе");
  if (command === "validate") {
    const p = await readProject(root);
    validateRows(p.rows);
    console.log(`Проверено версий: ${p.rows.length}`);
  } else if (command === "build" || command === "deploy") {
    if (command === "deploy") vercelIds();
    const result = await build({ root, codes });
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
      "npm start\nnpm run check\nnpm run build -- --versions budget,goals\nnpm run deploy -- --versions budget,goals [--prod | --preview]\nБез --versions собираются все строки enabled=true.",
    );
  else throw Error("Неизвестная команда " + command);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
