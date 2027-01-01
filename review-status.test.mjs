// Tests for review-status.mjs: where each verified entry stands against its
// newest release, and whether a release's zip holds what its tag holds.
// Run: node --test review-status.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { commitsFromRefs, compareFiles, readZip, statusOf, statusTable, withoutRoot } from "./review-status.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const release = (version) => ({ version, tag: `v${version}`, from: "release", zips: [] });

/** A zip of `files` (name → text), deflated unless `stored`. */
function zipOf(files, { stored = false } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const body = stored ? data : deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(Buffer.byteLength(name), 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(stored ? 0 : 8, 10);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(Buffer.byteLength(name), 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), body);
    central.push(entry, Buffer.from(name));
    offset += 30 + Buffer.byteLength(name) + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test("a pin of the newest release's version and commit is current", () => {
  const s = statusOf({ repo: "acme/warp", version: "1.2.0", commit: A }, release("1.2.0"), A);
  assert.equal(s.state, "current");
  assert.equal(s.compare, null);
});

test("a newer release leaves the pin behind, with a link to what changed", () => {
  const s = statusOf({ repo: "acme/warp", version: "1.2.0", commit: A }, release("1.3.0"), B);
  assert.deepEqual(
    { state: s.state, reviewed: s.reviewed, latest: s.latest, commit: s.commit, compare: s.compare },
    { state: "behind", reviewed: "1.2.0", latest: "1.3.0", commit: B, compare: `https://github.com/acme/warp/compare/${A}...${B}` },
  );
});

test("a pin without a commit compares from its version's tag", () => {
  const s = statusOf({ repo: "acme/warp", version: "1.2.0" }, release("1.3.0"), B);
  assert.equal(s.compare, `https://github.com/acme/warp/compare/v1.2.0...${B}`);
});

test("the same version on another commit is moved, not current", () => {
  const s = statusOf({ repo: "acme/warp", version: "1.2.0", commit: A }, release("1.2.0"), B);
  assert.equal(s.state, "moved");
  assert.equal(s.compare, `https://github.com/acme/warp/compare/${A}...${B}`);
});

test("an entry without a version is unpinned, and its link shows the whole release", () => {
  const s = statusOf("acme/warp", release("1.2.0"), A);
  assert.equal(s.state, "unpinned");
  assert.equal(s.reviewed, null);
  assert.equal(s.compare, `https://github.com/acme/warp/tree/${A}`);
});

test("a repo the catalogue has no version for, or whose tag is gone, is unavailable", () => {
  const pin = { repo: "acme/warp", version: "1.2.0", commit: A };
  assert.equal(statusOf(pin, undefined, null).state, "unavailable");
  assert.equal(statusOf(pin, release("1.2.0"), null).state, "unavailable");
});

test("tag commits come from ls-remote, through annotated tags", () => {
  const refs = commitsFromRefs(`${B}\tHEAD\n${A}\trefs/tags/v1.0.0\n${"c".repeat(40)}\trefs/tags/v1.1.0\n${B}\trefs/tags/v1.1.0^{}\n`);
  assert.equal(refs.get("HEAD"), B);
  assert.equal(refs.get("v1.0.0"), A);
  assert.equal(refs.get("v1.1.0"), B);
});

test("readZip gives every file, deflated or stored, and leaves folders out", () => {
  for (const stored of [false, true]) {
    const files = readZip(zipOf({ "dist/": "", "dist/index.js": "export {}", "safelight.json": "{}" }, { stored }));
    assert.deepEqual([...files.keys()], ["dist/index.js", "safelight.json"]);
    assert.equal(files.get("dist/index.js").toString(), "export {}");
  }
});

test("readZip refuses what isn't a zip and a file larger than it says", () => {
  assert.throws(() => readZip(Buffer.from("not a zip")), /not a zip/);
  const lying = zipOf({ "a.js": "x".repeat(1000) });
  lying.writeUInt32LE(10, lying.length - 22 - 4 - 46 + 24);
  assert.throws(() => readZip(lying), /a\.js/);
});

test("withoutRoot drops the folder GitHub puts a source archive in", () => {
  const files = withoutRoot(new Map([["warp-abc/src/a.ts", Buffer.from("1")], ["warp-abc/safelight.json", Buffer.from("2")]]));
  assert.deepEqual([...files.keys()], ["src/a.ts", "safelight.json"]);
});

test("compareFiles names files that differ from the tag and files the tag doesn't have", () => {
  const m = (o) => new Map(Object.entries(o).map(([k, v]) => [k, Buffer.from(v)]));
  const tag = m({ "dist/index.js": "a\r\nb", "safelight.json": "{}", "README.md": "old", "src/a.ts": "" });
  const shipped = m({ "dist/index.js": "a\nb", "safelight.json": "{}", "README.md": "new", "dist/extra.js": "?" });
  assert.deepEqual(compareFiles(shipped, tag), { same: 2, changed: ["README.md"], extra: ["dist/extra.js"] });
});

test("compareFiles reads past line endings in text and in source maps, never in a binary", () => {
  const one = (name, text) => new Map([[name, Buffer.from(text)]]);
  const map = (eol) => JSON.stringify({ sourcesContent: [`a${eol}b`] });
  assert.equal(compareFiles(one("dist/index.js.map", map("\n")), one("dist/index.js.map", map("\r\n"))).same, 1);
  assert.deepEqual(compareFiles(one("a.wasm", "a\nb"), one("a.wasm", "a\r\nb")).changed, ["a.wasm"]);
  const code = compareFiles(one("a.js", 'f("\\r\\n")'), one("a.js", 'f("\\n")'));
  assert.deepEqual(code.changed, ["a.js"]);
});

test("the table names only what waits for a review, and counts the rest", () => {
  const text = statusTable([
    statusOf({ repo: "acme/warp", version: "1.2.0", commit: A }, release("1.2.0"), A),
    statusOf({ repo: "acme/bend", version: "1.2.0", commit: A }, release("1.3.0"), B),
    statusOf("acme/fold", release("1.0.0"), A),
  ]);
  assert.match(text, /1 current/);
  assert.match(text, /acme\/bend +1\.2\.0 → 1\.3\.0/);
  assert.match(text, /acme\/fold +no version → 1\.0\.0/);
  assert.doesNotMatch(text, /acme\/warp/);
});
