const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
let state,
  token,
  active = 0,
  selected = new Set(),
  dirty = false,
  templateDirty = false,
  group = "copy",
  device = "desktop",
  previewTimer,
  previewSequence = 0,
  jobTimer;
const labels = {
  enabled: "Включена в сборку",
  code: "Код версии",
  name: "Название / JTBD",
  eyebrow: "Надзаголовок",
  title: "Заголовок первого экрана",
  offer: "Офер",
  promise: "Дополнительный акцент",
  cta: "Текст кнопки",
  utm_campaign: "Ключ кампании",
  hero_image: "Изображение первого экрана",
  hero_video: "Видео первого экрана",
  section_image: "Иллюстрация блока «Как работает»",
  section_title: "Заголовок секции",
  section_body: "Описание секции",
  example: "Запрос к ассистенту",
  benefit_1: "Результат 1",
  benefit_2: "Результат 2",
  benefit_3: "Результат 3",
  closing_title: "Финальный призыв",
  seo_title: "SEO title",
  seo_description: "SEO description",
};
const blockNames = {
  hero: "Первый экран",
  time: "Больше времени на жизнь",
  how: "Как работает",
  intent: "Запрос ассистенту",
  benefits: "Результаты",
  control: "Ваш контроль",
  faq: "Вопросы и ответы",
  closing: "Финальный призыв",
};
async function api(path, body) {
  const r = await fetch("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "X-Studio-Token": token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Ошибка запроса");
  return data;
}
function notice(message, error = false) {
  $("#notice").hidden = false;
  $("#notice").classList.toggle("error", error);
  $("#notice").textContent = message;
}
function safe(action) {
  return async (...args) => {
    try {
      await action(...args);
    } catch (e) {
      notice(e.message, true);
    }
  };
}
function changed() {
  dirty = true;
  $("#dirty-badge").hidden = false;
  $("#save-state").textContent = "Изменения не сохранены";
  renderSummary();
  schedulePreview();
}
function renderSummary() {
  const valid = new Set(
    state.rows.filter((r) => r.enabled === "true").map((r) => r.code),
  );
  selected = new Set([...selected].filter((c) => valid.has(c)));
  $("#selected-count").textContent = selected.size;
  $("#selected-codes").textContent =
    [...selected].join(", ") || "Выберите версии в таблице";
  $("#select-all").checked = valid.size > 0 && selected.size === valid.size;
  $("#select-all").indeterminate =
    selected.size > 0 && selected.size < valid.size;
  $("#version-count").textContent = state.rows.length;
  $("#build").disabled = selected.size === 0;
  $("#deploy").disabled = selected.size === 0;
}
function renderRows() {
  $("#version-rows").innerHTML = state.rows
    .map(
      (r, i) =>
        `<tr data-row="${i}" class="${i === active ? "active " : ""}${r.enabled === "true" ? "" : "disabled-row"}"><td><input type="checkbox" data-select="${i}" aria-label="Выбрать ${esc(r.name)}" ${selected.has(r.code) ? "checked" : ""} ${r.enabled === "true" ? "" : "disabled"}></td><td><span class="version-label">${esc(r.name)}</span><span class="version-code">${esc(r.code)}${r.enabled === "true" ? "" : " · выключена"}</span></td><td class="title-cell">${esc(r.title).replaceAll("\n", "<br>")}</td><td class="campaign-cell">${esc(r.utm_campaign)}</td><td><span class="block-count">${r.blocks.split("|").length}</span></td><td><button class="row-edit" data-edit="${i}" aria-label="Редактировать ${esc(r.name)}">↗</button></td></tr>`,
    )
    .join("");
  $("#version-picker").innerHTML = state.rows
    .map(
      (r, i) =>
        `<option value="${i}" ${i === active ? "selected" : ""}>${esc(r.name)}</option>`,
    )
    .join("");
  renderSummary();
}
function field(key) {
  const r = state.rows[active],
    long = [
      "title",
      "offer",
      "promise",
      "section_body",
      "example",
      "seo_description",
      "closing_title",
    ].includes(key);
  return `<label class="field">${labels[key]}${long ? `<textarea name="${key}" rows="${key === "title" ? 3 : 2}" class="${key === "title" ? "title-input" : ""}">${esc(r[key])}</textarea>` : `<input name="${key}" value="${esc(r[key])}">`}${key === "hero_video" ? "<small>Необязательно. Пусто — показывать изображение. Пример: /assets/asset10.mp4</small>" : ""}${["hero_image", "section_image"].includes(key) ? "<small>Путь /assets/файл или HTTPS URL. Локальные файлы положите в landings/assets/ выбранного профиля.</small>" : ""}${key === "utm_campaign" ? "<small>Метка версии сохраняется отдельно от входящих UTM посетителя.</small>" : ""}</label>`;
}
function renderEditor() {
  const r = state.rows[active];
  $("#editor-name").textContent = r.name;
  $("#version-picker").value = active;
  const form = $("#editor-form");
  if (group === "copy")
    form.innerHTML =
      `<div class="field-row">${field("code")}${field("name")}</div><label class="field check-label"><input name="enabled" type="checkbox" ${r.enabled === "true" ? "checked" : ""}>Включена в сборку</label>` +
      [
        "eyebrow",
        "title",
        "offer",
        "promise",
        "cta",
        "section_title",
        "section_body",
        "example",
        "benefit_1",
        "benefit_2",
        "benefit_3",
        "closing_title",
      ]
        .map(field)
        .join("");
  if (group === "media")
    form.innerHTML = ["hero_image", "hero_video", "section_image"]
      .map(field)
      .join("");
  if (group === "seo")
    form.innerHTML = ["utm_campaign", "seo_title", "seo_description"]
      .map(field)
      .join("");
  if (group === "blocks") {
    const enabled = r.blocks.split("|");
    const order = [
      ...enabled,
      ...state.blocks.filter((b) => !enabled.includes(b)),
    ];
    form.innerHTML =
      '<p class="muted">Включайте секции и меняйте порядок. Первый экран и финальный призыв обязательны.</p>' +
      order
        .map(
          (b) =>
            `<div class="block-row"><label><input data-block="${b}" type="checkbox" ${enabled.includes(b) ? "checked" : ""} ${["hero", "closing"].includes(b) ? "disabled" : ""}><span>${blockNames[b]} <small class="muted">${b}</small></span></label>${!["hero", "closing"].includes(b) && enabled.includes(b) ? `<button type="button" data-move="${b}" data-direction="-1" aria-label="Поднять ${blockNames[b]}">↑</button><button type="button" data-move="${b}" data-direction="1" aria-label="Опустить ${blockNames[b]}">↓</button>` : ""}</div>`,
        )
        .join("");
  }
}
function activate(index) {
  active = Number(index);
  renderRows();
  renderEditor();
  schedulePreview();
}
function switchTab(tab) {
  for (const name of ["versions", "editor", "template"])
    $("#" + name + "-view").hidden = name !== tab;
  document
    .querySelectorAll("[data-tab]")
    .forEach((b) =>
      b.setAttribute("aria-selected", String(b.dataset.tab === tab)),
    );
  if (tab === "editor") renderEditor();
  resizePreview();
}
function resizePreview() {
  const width = $("#preview-stage").clientWidth,
    target = device === "mobile" ? 390 : 1440;
  const scale = Math.min(width / target, 1);
  const viewport = $("#preview-viewport");
  viewport.style.width = target + "px";
  viewport.style.transform = `scale(${scale})`;
  viewport.style.left = Math.max(0, (width - target * scale) / 2) + "px";
  viewport.style.height =
    Math.round($("#preview-stage").clientHeight / scale) + "px";
}
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(safe(updatePreview), 250);
}
async function updatePreview() {
  const seq = ++previewSequence;
  const r = state.rows[active];
  $("#preview-name").textContent = r.name;
  $("#preview-path").textContent = "/v/" + r.code + "/";
  try {
    const result = await api("preview", {
      row: r,
      template: $("#template-code").value,
    });
    if (seq === previewSequence) {
      $("#preview").srcdoc = result.html;
      resizePreview();
    }
  } catch (e) {
    if (seq === previewSequence) notice("Предпросмотр: " + e.message, true);
  }
}
async function saveTable() {
  if (!dirty) return;
  const snapshot = JSON.stringify(state.rows);
  const saved = await api("save", {
    rows: JSON.parse(snapshot),
    revision: state.revision,
  });
  state.revision = saved.revision;
  dirty = JSON.stringify(state.rows) !== snapshot;
  $("#dirty-badge").hidden = !(dirty || templateDirty);
  $("#save-state").textContent = dirty
    ? "Изменения не сохранены"
    : "Сохранено в CSV";
}
async function saveTemplate() {
  if (!templateDirty) return;
  const snapshot = $("#template-code").value;
  const result = await api("template", {
    template: snapshot,
    revision: state.templateRevision,
  });
  state.templateRevision = result.revision;
  state.template = snapshot;
  templateDirty = $("#template-code").value !== snapshot;
  $("#dirty-badge").hidden = !(dirty || templateDirty);
}
async function launch(kind) {
  await saveTable();
  await saveTemplate();
  if (dirty || templateDirty)
    throw Error(
      "Во время сохранения появились новые изменения. Сохраните их перед сборкой.",
    );
  const job = await api(kind, {
    codes: [...selected],
    revision: state.revision,
    production: kind === "deploy" && $("#production").checked,
  });
  $("#deploy-dialog").close();
  notice(
    kind === "build"
      ? "Собираю выбранные версии…"
      : "Собираю и публикую на Vercel…",
  );
  await refreshJobs();
  if (!jobTimer) jobTimer = setInterval(safe(refreshJobs), 1500);
}
async function refreshJobs() {
  const { jobs } = await api("jobs");
  if (jobs.length)
    $("#jobs").innerHTML = jobs
      .toReversed()
      .map(
        (j) =>
          `<div class="job ${esc(j.status)}"><div><strong>${esc(j.message)}</strong><p class="muted">${esc(j.codes.join(", "))}</p></div><div class="job-links">${j.url ? `<a href="${esc(j.url)}" target="_blank" rel="noopener">Открыть Vercel</a>` : ""}${(j.paths || []).map((path, i) => `<a href="${esc(path)}" target="_blank" rel="noopener">${esc(j.codes[i])}</a>`).join("")}</div></div>`,
      )
      .join("");
  if (jobs.every((j) => j.status !== "running")) {
    clearInterval(jobTimer);
    jobTimer = null;
  }
}
$("#version-rows").addEventListener("change", (e) => {
  if (e.target.dataset.select === undefined) return;
  const row = state.rows[Number(e.target.dataset.select)];
  if (e.target.checked) selected.add(row.code);
  else selected.delete(row.code);
  renderSummary();
});
$("#version-rows").addEventListener("click", (e) => {
  if (e.target.matches("input")) return;
  const tr = e.target.closest("[data-row]");
  if (!tr) return;
  activate(tr.dataset.row);
  if (e.target.closest("[data-edit]")) switchTab("editor");
});
$("#select-all").addEventListener("change", (e) => {
  selected = e.target.checked
    ? new Set(state.rows.filter((r) => r.enabled === "true").map((r) => r.code))
    : new Set();
  renderRows();
});
$("#version-picker").addEventListener("change", (e) =>
  activate(e.target.value),
);
$("#editor-form").addEventListener("submit", (e) => e.preventDefault());
$("#editor-form").addEventListener("input", (e) => {
  const key = e.target.name;
  if (!key) return;
  const r = state.rows[active],
    oldCode = r.code;
  r[key] = key === "enabled" ? String(e.target.checked) : e.target.value;
  if (key === "code" && selected.delete(oldCode)) selected.add(r.code);
  changed();
  renderRows();
});
$("#editor-form").addEventListener("change", (e) => {
  const b = e.target.dataset.block;
  if (!b) return;
  const r = state.rows[active];
  let blocks = r.blocks.split("|");
  blocks = e.target.checked
    ? [...blocks.slice(0, -1), b, "closing"]
    : blocks.filter((x) => x !== b);
  r.blocks = blocks.join("|");
  changed();
  renderRows();
  renderEditor();
});
$("#editor-form").addEventListener("click", (e) => {
  const b = e.target.closest("[data-move]");
  if (!b) return;
  const r = state.rows[active],
    blocks = r.blocks.split("|"),
    from = blocks.indexOf(b.dataset.move),
    to = from + Number(b.dataset.direction);
  if (to <= 0 || to >= blocks.length - 1) return;
  [blocks[from], blocks[to]] = [blocks[to], blocks[from]];
  r.blocks = blocks.join("|");
  changed();
  renderRows();
  renderEditor();
});
for (const b of document.querySelectorAll("[data-tab]"))
  b.onclick = () => switchTab(b.dataset.tab);
for (const b of document.querySelectorAll("[data-group]"))
  b.onclick = () => {
    group = b.dataset.group;
    document
      .querySelectorAll("[data-group]")
      .forEach((x) => x.classList.toggle("active", x === b));
    renderEditor();
  };
for (const b of document.querySelectorAll("[data-device]"))
  b.onclick = () => {
    device = b.dataset.device;
    document
      .querySelectorAll("[data-device]")
      .forEach((x) => x.classList.toggle("active", x === b));
    resizePreview();
  };
$("#expand-preview").onclick = () => {
  document.body.classList.toggle("expanded");
  resizePreview();
};
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    document.body.classList.remove("expanded");
    resizePreview();
  }
});
window.addEventListener("resize", resizePreview);
function duplicate() {
  const r = structuredClone(state.rows[active]);
  let n = 1;
  while (state.rows.some((x) => x.code === "variant-" + n)) n++;
  r.code = "variant-" + n;
  r.name += " · копия";
  r.utm_campaign = "reverse_variant_" + n;
  r.enabled = "true";
  state.rows.push(r);
  selected.add(r.code);
  active = state.rows.length - 1;
  changed();
  renderRows();
  renderEditor();
  switchTab("editor");
}
$("#add").onclick = duplicate;
$("#duplicate").onclick = duplicate;
$("#remove").onclick = () => {
  if (state.rows.length === 1)
    return notice("В таблице должна остаться хотя бы одна версия.", true);
  selected.delete(state.rows[active].code);
  state.rows.splice(active, 1);
  active = Math.max(0, active - 1);
  changed();
  activate(active);
};
$("#save").onclick = safe(async () => {
  await saveTable();
  notice(
    dirty
      ? "Сохранён отправленный вариант. Более новые изменения ещё не сохранены."
      : "Таблица сохранена в профиле клиента.",
  );
});
$("#save-template").onclick = safe(async () => {
  await saveTemplate();
  notice("Шаблон сохранён.");
  schedulePreview();
});
$("#template-code").addEventListener("input", () => {
  templateDirty = true;
  $("#dirty-badge").hidden = false;
  schedulePreview();
});
$("#template-file").onchange = safe(async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 500000) throw Error("Шаблон до 500 КБ");
  $("#template-code").value = await file.text();
  templateDirty = true;
  $("#dirty-badge").hidden = false;
  schedulePreview();
});
$("#import").onclick = () => $("#csv-file").click();
$("#csv-file").onchange = safe(async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 1500000) throw Error("CSV до 1,5 МБ");
  const result = await api("import", { csv: await file.text() });
  state.rows = result.rows;
  active = 0;
  selected = new Set(
    state.rows.filter((r) => r.enabled === "true").map((r) => r.code),
  );
  changed();
  activate(0);
  notice("Таблица импортирована. Проверьте версии и сохраните изменения.");
  e.target.value = "";
});
$("#export").onclick = safe(async () => {
  const { csv } = await api("export", { rows: state.rows });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  link.download = "reverse-versions.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
$("#build").onclick = safe(() => launch("build"));
$("#deploy").onclick = () => {
  $("#deploy-selection").textContent = [...selected].join(", ");
  $("#deploy-dialog").showModal();
};
$("#deploy-confirm").onclick = safe(() => launch("deploy"));
$("#settings-open").onclick = () => {
  for (const [key, value] of Object.entries(state.settings)) {
    const input = $("#settings-form").elements[key];
    if (input) { if (input.type === "checkbox") input.checked = value === true; else input.value = value; }
  }
  for (const input of $("#settings-form").querySelectorAll("[name^='client.']"))
    input.value = state.clientAnalytics?.[input.name.slice(7)] ?? "";
  $("#token-status").textContent = state.deployReady
    ? "Vercel: токен и ID проекта доступны в окружении."
    : "Для автономного деплоя задайте VERCEL_TOKEN, VERCEL_PROJECT_ID и VERCEL_ORG_ID в окружении и перезапустите редактор. Секреты не сохраняются в таблице.";
  $("#settings-dialog").showModal();
};
for (const b of document.querySelectorAll("[data-close]"))
  b.onclick = () => $("#" + b.dataset.close).close();
$("#settings-form").onsubmit = safe(async (e) => {
  e.preventDefault();
  // Keep settings that have no field in the dialog, such as analyticsUtmValues.
  const fields = [...new FormData(e.target)];
  const settings = { ...state.settings, ...Object.fromEntries(fields.filter(([k]) => !k.startsWith("client."))) };
  settings.demoMode = e.target.elements.demoMode.checked;
  // Client analytics ids live in the client's profile.json, not in the shared settings.
  const analytics = Object.fromEntries(fields.filter(([k]) => k.startsWith("client.")).map(([k, v]) => [k.slice(7), v.trim()]));
  const saved = await api("client-analytics", { analytics, revision: state.profileRevision });
  state.clientAnalytics = saved.analytics;
  state.profileRevision = saved.revision;
  const result = await api("settings", {
    settings,
    revision: state.settingsRevision,
  });
  state.settings = settings;
  state.settingsRevision = result.revision;
  $("#settings-dialog").close();
  notice("Настройки сохранены.");
  schedulePreview();
});
window.addEventListener("beforeunload", (e) => {
  if (dirty || templateDirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});
(async () => {
  try {
    token = (await (await fetch("/api/session")).json()).token;
    state = await api("project");
    selected = new Set(
      state.rows.filter((r) => r.enabled === "true").map((r) => r.code),
    );
    $("#template-code").value = state.template;
    $("#field-count").textContent = state.fields.length;
    activate(0);
    await refreshJobs();
  } catch (e) {
    notice(e.message, true);
  }
})();
