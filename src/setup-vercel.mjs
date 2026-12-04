import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { vercelIds } from "./deploy.mjs";

export async function configureToken({ token, ids, path, request = fetch }) {
  if (!/^[A-Za-z0-9_-]{8,512}$/.test(token))
    throw Error("Некорректный формат токена. Вставьте только значение, без кавычек.");
  const { projectId, orgId } = ids;
  let response;
  try {
    response = await request(`https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}?teamId=${encodeURIComponent(orgId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw Error("Не удалось связаться с Vercel. Токен не сохранён.");
  }
  if (!response.ok)
    throw Error(`Vercel HTTP ${response.status}: проверьте срок действия токена и доступ к нужной команде. Токен не сохранён.`);
  const project = await response.json();
  if (project.id !== projectId || project.accountId !== orgId)
    throw Error("Проект или команда Vercel не совпадают с введёнными ID. Токен не сохранён.");
  try {
    // Exclusive creation: never overwrite another session's credentials or follow a symlink.
    await writeFile(path, `VERCEL_TOKEN=${token}\nVERCEL_PROJECT_ID=${projectId}\nVERCEL_ORG_ID=${orgId}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST")
      throw Error("Файл .env уже существует: он оставлен без изменений. Обновите VERCEL_TOKEN, VERCEL_PROJECT_ID и VERCEL_ORG_ID в нём локально.");
    throw Error("Не удалось сохранить .env. Проверьте права доступа.");
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error("Запустите npm run setup:vercel в интерактивном терминале.");
  const root = new URL("../", import.meta.url);
  console.log("Создайте токен: https://vercel.com/account/tokens");
  console.log("Scope: команда проекта reverse-landing-versions. Ввод ниже скрыт.");
  const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true });
  input.on("SIGINT", () => { input.close(); console.log("\nОтменено."); process.exit(130); });
  const ask = async name => { process.stdout.write(`${name}: `); const value = (await input.question("")).trim(); process.stdout.write("\n"); return value; };
  let token, ids;
  try {
    ids = vercelIds({ VERCEL_PROJECT_ID: await ask("VERCEL_PROJECT_ID"), VERCEL_ORG_ID: await ask("VERCEL_ORG_ID") });
    token = await ask("VERCEL_TOKEN");
  }
  finally { input.close(); }
  await configureToken({ token, ids, path: new URL(".env", root) });
  console.log("Доступ к проекту проверен. Токен и ID сохранены в .env с правами 600.");
  console.log("Перезапустите конструктор: npm start. Затем обновите страницу редактора.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
