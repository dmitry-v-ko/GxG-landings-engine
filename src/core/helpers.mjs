import { createHash } from "node:crypto";

export const EU_HOST = "https://eu.i.posthog.com";

export const hash = (text) => createHash("sha256").update(text).digest("hex");

export function safeAsset(value) {
  return (
    (/^\/assets\/[a-zA-Z0-9_./-]+$/.test(value) &&
      !value.split("/").some((p) => p === "." || p === "..")) ||
    (/^https:\/\//.test(value) &&
      (() => {
        try {
          const u = new URL(value);
          return !u.username && !u.password;
        } catch {
          return false;
        }
      })())
  );
}

export const escapeHTML = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
