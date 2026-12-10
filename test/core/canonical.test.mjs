import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalize, canonicalHash, parseCanonicalJSON } from "../../src/core/canonical.mjs";

const vectors = JSON.parse(readFileSync(new URL("../fixtures/core/canonical-hash.json", import.meta.url)));
for (const vector of vectors.vectors) {
  test(`[AC-6] Hub EFF-05 bytes and hash: ${vector.name}`, () => {
    assert.equal(canonicalize(vector.input), vector.canonical);
    assert.equal(canonicalHash(vector.input), vector.sha256);
  });
}
for (const vector of vectors.invalid_inputs) {
  test(`[AC-6] Hub EFF-05 rejects: ${vector.name}`, () => {
    assert.throws(() => canonicalHash(vector.input_json === undefined ? vector.input : parseCanonicalJSON(vector.input_json)), { code: "invalid_input" });
  });
}

test("[AC-6] rejects ambiguous Unicode, non-JSON values, cycles and unsafe numbers", () => {
  const cycle = {}; cycle.self = cycle;
  for (const value of [NaN, Infinity, -Infinity, 1.5, 2 ** 53, -(2 ** 53), "\ud800", "\udfff", { "é": 1, "e\u0301": 2 }, undefined, 1n, new Date(), new Map(), () => {}, { a: undefined }, [ , 1], cycle]) {
    assert.throws(() => canonicalHash(value), { code: "invalid_input" });
  }
});

test("[AC-6] sorts integer-like keys lexically, normalizes keys and preserves array order", () => {
  assert.equal(canonicalize({ 2: 2, 10: 10, "e\u0301": "Cafe\u0301" }), '{"10":10,"2":2,"é":"Café"}');
  assert.equal(canonicalize([-0, -9007199254740991, true, null, "\u0001"]), '[0,-9007199254740991,true,null,"\\u0001"]');
  assert.notEqual(canonicalHash([1, 2]), canonicalHash([2, 1]));
  assert.equal(canonicalHash({ text: "é" }), canonicalHash({ text: "e\u0301" }));
});

test("[AC-6] raw JSON rejects floating point spelling, duplicate keys and invalid syntax", () => {
  for (const raw of ['{"n":1.0}', '{"n":1e0}', '{"n":9007199254740993}', '{"a":1,"a":2}', '{"é":1,"e\\u0301":2}', '[1,]', '{', 'null false']) {
    assert.throws(() => parseCanonicalJSON(raw), { code: "invalid_input" });
  }
  assert.equal(canonicalize(parseCanonicalJSON('{"__proto__":{"x":1},"n":-0,"s":"1.0 \\\""}')), '{"__proto__":{"x":1},"n":0,"s":"1.0 \\\""}');
  assert.equal({}.x, undefined);
});
