// Tests for validate-descriptions.mjs. Run: node --test validate-descriptions.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDescriptions } from "./validate-descriptions.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "validate-descriptions.mjs");
const committed = (name) => JSON.parse(readFileSync(path.join(here, name), "utf8"));
const REGISTRY = { extensions: [{ fullName: "Acme/One" }, { fullName: "acme/two" }] };

/** Runs the CLI on descriptions.json with this body. */
function run(body) {
  const dir = mkdtempSync(path.join(tmpdir(), "descriptions-"));
  try {
    const file = path.join(dir, "descriptions.json");
    writeFileSync(file, body);
    return spawnSync(process.execPath, [script, file, path.join(here, "registry.json")], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the committed file is valid", () => {
  assert.deepEqual(validateDescriptions(committed("descriptions.json"), committed("registry.json")), []);
});

test("every problem is reported, a repo outside the catalogue included", () => {
  const repos = { "acme/one": "Adds film grain", "acme/two": "Adds film grain", "acme/three": "" };
  assert.deepEqual(validateDescriptions({ schema: 1, repos }, REGISTRY), [
    'repos["acme/two"] has the same line as acme/one',
    'repos["acme/three"] is not in registry.json',
    'repos["acme/three"] must not be empty',
  ]);
});

test("the CLI exits 0 on the committed files and 1 on a broken one", () => {
  assert.equal(spawnSync(process.execPath, [script], { cwd: here }).status, 0);
  const broken = run(JSON.stringify({ schema: 1, repos: { "acme/nowhere": "Adds film grain" } }));
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /repos\["acme\/nowhere"\] is not in registry\.json/);
});

test("the CLI reports a file that isn't JSON", () => {
  const broken = run("{ not json");
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /JSON/);
});
