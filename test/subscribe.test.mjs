import {fixtureRoot} from "./support/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "../src/build.mjs";
test("packaged Vercel handler rejects invalid email and blocks configured receiver in demo mode", async () => {
  const root = await fixtureRoot();
  const outputRoot = await mkdtemp(join(tmpdir(), "reverse-api-"));
  const b = await build({ root, codes: ["budget"], outputRoot });
  const { default: handler } = await import(
    pathToFileURL(join(b.directory, "api/subscribe.mjs"))
  );
  const saved = process.env.LEAD_WEBHOOK_URL;
  process.env.LEAD_WEBHOOK_URL = "https://must-not-be-called.invalid";
  try {
    for (const [body, status] of [
      [
        {
          email: "not-an-email",
          version: "budget",
          source: "hero",
          consent: true,
        },
        400,
      ],
      [
        {
          email: "test@example.com",
          version: "budget",
          source: "hero",
          consent: true,
        },
        503,
      ],
    ]) {
      const result = {};
      const res = {
        setHeader() {},
        status(s) {
          result.status = s;
          return this;
        },
        json(v) {
          result.body = v;
          return this;
        },
      };
      await handler(
        {
          method: "POST",
          headers: { host: "example.com", "content-type": "application/json" },
          body,
        },
        res,
      );
      assert.equal(result.status, status);
      assert.notEqual(result.body.ok, true);
      if (status === 503) assert.equal(result.body.error, "demo_mode");
    }
  } finally {
    if (saved !== undefined) process.env.LEAD_WEBHOOK_URL = saved;
  }
});
