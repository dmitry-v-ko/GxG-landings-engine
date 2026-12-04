import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
export function vercelIds(env = process.env) {
  const ids = { projectId: env.VERCEL_PROJECT_ID, orgId: env.VERCEL_ORG_ID };
  for (const [name, value, pattern] of [
    ["VERCEL_PROJECT_ID", ids.projectId, /^prj_[A-Za-z0-9]+$/],
    ["VERCEL_ORG_ID", ids.orgId, /^team_[A-Za-z0-9]+$/],
  ]) {
    if (!value)
      throw Error(`Не задан ${name}: добавьте его в .env, а для GitHub Actions — в secrets environment`);
    if (!pattern.test(value)) throw Error("Неверный формат " + name);
  }
  return ids;
}
export async function deploymentFiles(directory) {
  const files = [];
  async function walk(relative = "") {
    for (const entry of await readdir(join(directory, relative), {
      withFileTypes: true,
    })) {
      if (entry.name.startsWith(".") || entry.name === "manifest.json")
        continue;
      const path = [relative, entry.name].filter(Boolean).join("/");
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const data = await readFile(join(directory, path));
        files.push({
          file: path,
          data: data.toString("base64"),
          encoding: "base64",
          sha: createHash("sha1").update(data).digest("hex"),
          size: data.length,
        });
      }
    }
  }
  await walk();
  return files;
}
export async function waitForDeployment(
  id,
  request,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
) {
  for (let i = 0; i < 180; i++) {
    const d = await request(`/v13/deployments/${encodeURIComponent(id)}`);
    const state = d.readyState || d.status;
    if (state === "READY") {
      if (!d.url || !/^[-a-zA-Z0-9.]+\.vercel\.app$/.test(d.url))
        throw Error("Invalid deployment URL");
      return { id, url: "https://" + d.url, state };
    }
    if (["ERROR", "CANCELED"].includes(state))
      throw Error(d.errorMessage || `Deployment ${state}`);
    await wait(2000);
  }
  throw Error(`Deployment ${id} still pending; inspect it before retrying`);
}
export async function deploy(
  build,
  {
    production = false,
    preview = false,
    token = process.env.VERCEL_TOKEN,
    ids = vercelIds(),
    onProgress = () => {},
  } = {},
) {
  const { projectId, orgId } = ids;
  const { baseUrl } = build.manifest.settings;
  if (!token)
    throw Error(
      "Для автономного деплоя задайте VERCEL_TOKEN в окружении запуска конструктора. Не вставляйте токен в таблицу.",
    );
  if (production && !baseUrl)
    throw Error("Для production задайте baseUrl — основной домен проекта");
  const target = production ? "production" : "staging";
  if ((build.manifest.target ?? "staging") !== target)
    throw Error(
      `Сборка сделана для ${build.manifest.target ?? "staging"}, а не для ${target}. Соберите заново.`,
    );
  const query = "?teamId=" + encodeURIComponent(orgId);
  const request = async (path, options = {}) => {
    const r = await fetch("https://api.vercel.com" + path + query, {
      ...options,
      headers: { Authorization: "Bearer " + token, ...options.headers },
      signal: AbortSignal.timeout(60000),
    });
    const data = await r.json();
    if (!r.ok)
      throw Error(
        `Vercel ${r.status}: ${data.error?.message || "request failed"}`,
      );
    return data;
  };
  const project = await request(
    "/v9/projects/" + encodeURIComponent(projectId),
  );
  if (project.id !== projectId || project.accountId !== orgId)
    throw Error("Vercel project/team mismatch");
  // Vercel promotes a target-less first deployment to production.
  if (preview && !project.targets?.production)
    throw Error("Preview запрещён: у проекта ещё нет production-деплоя, Vercel опубликует его как production");
  onProgress("Загрузка файлов");
  const files = await deploymentFiles(build.directory);
  for (const file of files)
    await request("/v2/files", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-vercel-digest": file.sha,
        "x-now-size": String(file.size),
      },
      body: Buffer.from(file.data, "base64"),
    });
  const d = await request("/v13/deployments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: project.name,
      project: projectId,
      files: files.map(({ file, sha, size }) => ({ file, sha, size })),
      // Staging moves the shared public alias; a target-less preview gets only its own URL.
      target: preview ? undefined : production ? "production" : "staging",
      projectSettings: {
        framework: null,
        outputDirectory: "public",
        buildCommand: "",
        installCommand: "",
        nodeVersion: "22.x",
      },
      meta: { builder: "reverse-builder", buildId: build.id },
    }),
  });
  // Persist the deployment ID before polling: a timeout can be resumed without creating another deployment.
  await writeFile(
    join(build.directory, "deployment-state.json"),
    JSON.stringify(
      { id: d.id, target: production ? "production" : "preview" },
      null,
      2,
    ),
  );
  onProgress("Сборка на Vercel");
  const result = await waitForDeployment(d.id, request);
  await writeFile(
    join(build.directory, "deployment-state.json"),
    JSON.stringify(
      { ...result, target: production ? "production" : "preview" },
      null,
      2,
    ),
  );
  return result;
}
