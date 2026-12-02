import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
test("edits made while save is in flight remain unsaved", async () => {
  const nodes = new Map();
  const node = (s) => {
    if (!nodes.has(s))
      nodes.set(s, {
        value: "",
        textContent: "",
        hidden: true,
        addEventListener() {},
        classList: { toggle() {} },
      });
    return nodes.get(s);
  };
  let finish;
  const context = vm.createContext({
    document: { querySelector: node, querySelectorAll: () => [] },
    window: { addEventListener() {} },
    fetch: (url) =>
      url === "/api/session"
        ? new Promise(() => {})
        : new Promise((r) => {
            finish = r;
          }),
    setTimeout() {},
    clearTimeout() {},
    setInterval() {},
    clearInterval() {},
    URL,
    Blob,
    FormData,
    console,
  });
  vm.runInContext(await readFile("studio/studio.js", "utf8"), context);
  vm.runInContext(
    "state={rows:[{title:'old'}],revision:'before'};dirty=true;var pendingSave=saveTable();state.rows[0].title='new';",
    context,
  );
  finish({ ok: true, json: async () => ({ revision: "after" }) });
  await vm.runInContext("pendingSave", context);
  assert.equal(vm.runInContext("dirty", context), true);
  assert.equal(vm.runInContext("state.revision", context), "after");
});
