import test from "node:test";
import assert from "node:assert/strict";
const engine = await import("../src/engine.mjs").catch(() => ({}));
const row = {
  enabled: "true",
  code: "budget",
  name: "Бюджет",
  eyebrow: "Private beta",
  title: "Остаток до зарплаты",
  offer: "План расходов",
  promise: "Решаете вы",
  cta: "Вступить",
  utm_campaign: "rv_budget",
  hero_image: "/assets/asset04.jpg",
  hero_video: "",
  section_image: "/assets/asset06.jpg",
  blocks: "hero|how|closing",
  section_title: "Как это работает",
  section_body: "Считаем остаток",
  example: "Сколько можно тратить?",
  benefit_1: "Остаток",
  benefit_2: "Счета",
  benefit_3: "План",
  closing_title: "Начните",
  seo_title: "Бюджет — Re:verse",
  seo_description: "План расходов до следующего дохода",
};
test("engine API is available", () =>
  assert.equal(typeof engine.parseCSV, "function"));
test("CSV roundtrips commas, quotes, multiline and Cyrillic", () => {
  const rows = [{ ...row, offer: 'Счета, "платежи"\nи цели' }];
  assert.deepEqual(engine.parseCSV("\uFEFF" + engine.toCSV(rows)), rows);
});
test("CSV rejects malformed quotes and inconsistent columns", () => {
  assert.throws(() => engine.parseCSV('code,title\nx,"unterminated'), /CSV/);
  assert.throws(() => engine.parseCSV("code,title\nx,y,z"), /CSV/);
  assert.throws(() => engine.parseCSV("code,code\nx,y"), /CSV/);
});
test("validation rejects traversal, duplicates, scripts and unknown blocks", () => {
  for (const patch of [
    { code: "../x" },
    { hero_image: "javascript:alert(1)" },
    { hero_image: "/assets/../state/x" },
    { blocks: "hero|unknown|closing" },
    { enabled: "maybe" },
    { blocks: "hero|hero|closing" },
  ])
    assert.throws(() => engine.validateRows([{ ...row, ...patch }]), /./);
  assert.throws(() => engine.validateRows([row, row]), /code/);
});
test("selection contains only enabled selected versions and rejects typos", () => {
  const rows = [
    row,
    { ...row, code: "goals" },
    { ...row, code: "off", enabled: "false" },
  ];
  assert.deepEqual(
    engine.selectRows(rows, ["goals"]).map((r) => r.code),
    ["goals"],
  );
  assert.throws(() => engine.selectRows(rows, ["missing"]), /missing/);
  assert.throws(() => engine.selectRows(rows, ["off"]), /off/);
  assert.throws(() => engine.selectRows(rows, []), /./);
});
test("render escapes text, removes disabled blocks, preserves ordered blocks", () => {
  const template =
    "<title>{{seo_title}}</title><!-- block:hero --><h1>{{title}}</h1><!-- /block:hero --><!-- block:how --><section>HOW</section><!-- /block:how --><!-- block:control --><section>CONTROL</section><!-- /block:control --><!-- block:closing --><p>{{cta}}</p><!-- /block:closing -->";
  const html = engine.render(
    template,
    {
      ...row,
      title: '<script>alert("x")</script>',
      blocks: "hero|control|how|closing",
    },
    {},
  );
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.indexOf("CONTROL") < html.indexOf("HOW"));
  assert.ok(
    !engine
      .render(template, { ...row, blocks: "hero|closing" }, {})
      .includes("HOW"),
  );
  assert.throws(() => engine.render("{{typo}}", row, {}), /typo/);
});
export { row };
