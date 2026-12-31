// Tests for validate-groups.mjs. Run: node --test validate-groups.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateGroups } from "./validate-groups.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "validate-groups.mjs");
const committed = (name) => JSON.parse(readFileSync(path.join(here, name), "utf8"));
const REGISTRY = { extensions: [{ fullName: "Acme/One" }, { fullName: "acme/two" }] };
const CATEGORIES = { schema: 1, categories: [{ slug: "detail", label: "Detail", description: "Repairs." }], types: [] };
const group = (over) => ({ slug: "noise", category: "detail", label: "Noise", extensions: ["acme/one"], ...over });

test("the committed file is valid", () => {
  assert.deepEqual(validateGroups(committed("groups.json"), committed("registry.json"), committed("categories.json")), []);
});

test("every problem is reported, a repo outside the catalogue included", () => {
  const groups = [
    group({ extensions: ["Acme/One", "acme/one", "acme/three", "nowhere"] }),
    group({ label: "", category: "gone" }),
    group({ slug: "all", extensions: [] }),
    group({ slug: "detail" }),
  ];
  assert.deepEqual(validateGroups({ schema: 1, groups }, REGISTRY, CATEGORIES), [
    'groups[0] repeats "acme/one"',
    'groups[0] has "acme/three", which is not in registry.json',
    'groups[0] has "nowhere", which must be "owner/repo"',
    'groups[1].slug "noise" is already taken',
    "groups[1].label must not be empty",
    'groups[1] names unknown category "gone"',
    'groups[1] repeats "acme/one"',
    'groups[2].slug "all" is reserved by the store',
    "groups[2].extensions must be a non-empty array",
    'groups[3].slug "detail" is already taken',
  ]);
});

test("the CLI exits 0 on the committed files and 1 on a broken one", () => {
  assert.equal(spawnSync(process.execPath, [script], { cwd: here }).status, 0);
  const dir = mkdtempSync(path.join(tmpdir(), "groups-"));
  try {
    const file = path.join(dir, "groups.json");
    writeFileSync(file, JSON.stringify({ schema: 1, groups: [group({ category: "gone" })] }));
    const broken = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /unknown category "gone"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
