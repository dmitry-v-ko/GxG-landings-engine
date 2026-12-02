import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export async function configureToken({ token, settings, path, request = fetch }) {
  if (!/^[A-Za-z0-9_-]{8,512}$/.test(token))
    throw Error("Некорректный формат токена. Вставьте только значение, без кавычек.");
  const { projectId, orgId } = settings;
  if (!projectId || !orgId) throw Error("Сначала укажите проект и команду в настройках конструктора.");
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
    throw Error("Проект или команда Vercel не совпадают с настройками. Токен не сохранён.");
  try {
    // Exclusive creation: never overwrite another session's credentials or follow a symlink.
    await writeFile(path, `VERCEL_TOKEN=${token}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST")
      throw Error("Файл .env уже существует: он оставлен без изменений. Обновите VERCEL_TOKEN в нём локально.");
    throw Error("Не удалось сохранить .env. Проверьте права доступа.");
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error("Запустите npm run setup:vercel в интерактивном терминале.");
  const root = new URL("../", import.meta.url);
  const settings = JSON.parse(await readFile(new URL("data/settings.json", root), "utf8"));
  console.log("Создайте токен: https://vercel.com/account/tokens");
  console.log("Scope: команда проекта reverse-landing-versions. Ввод ниже скрыт.");
  const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true });
  input.on("SIGINT", () => { input.close(); console.log("\nОтменено."); process.exit(130); });
  process.stdout.write("VERCEL_TOKEN: ");
  let token;
  try { token = (await input.question("")).trim(); }
  finally { input.close(); process.stdout.write("\n"); }
  await configureToken({ token, settings, path: new URL(".env", root) });
  console.log("Доступ к проекту проверен. Токен сохранён в .env с правами 600.");
  console.log("Перезапустите конструктор: npm start. Затем обновите страницу редактора.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
