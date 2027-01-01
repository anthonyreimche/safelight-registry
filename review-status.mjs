#!/usr/bin/env node
// Lists every entry of verified.json against the extension's newest release:
// current, behind, moved (same version, other commit), without a version, or
// unavailable, with the release's commit and a link to what changed. It only
// reads: verified.json and registry.json here, and the repos' tags over git,
// so it needs no token.
//
// node review-status.mjs              what waits for a review, as a table
// node review-status.mjs --json       every entry, as JSON
// node review-status.mjs --main       the lists on main instead of these files
// node review-status.mjs --zips       also compare each release's zip with its tag
// node review-status.mjs owner/repo…  only these, in verified.json or not

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";

const MAIN = "https://raw.githubusercontent.com/anthonyreimche/safelight-registry/main/";
const MAX_FILE = 256 * 1024 * 1024;
const AT_ONCE = 8;
const lc = (s) => String(s).toLowerCase();

/** One verified entry against the catalogue's newest release, whose tag is at
 *  `commit`. `compare` links to what a review has to read. */
export function statusOf(entry, latest, commit) {
  const pin = typeof entry === "string" ? { repo: entry } : entry;
  const out = {
    repo: pin.repo,
    state: "unavailable",
    reviewed: pin.version ?? null,
    latest: latest?.version ?? null,
    commit: commit ?? null,
    compare: null,
  };
  if (!latest || !commit) return out;
  const url = `https://github.com/${pin.repo}`;
  if (!pin.version) return { ...out, state: "unpinned", compare: `${url}/tree/${commit}` };
  const sameCommit = !pin.commit || pin.commit === commit;
  if (pin.version === latest.version && sameCommit) return { ...out, state: "current" };
  return {
    ...out,
    state: pin.version === latest.version ? "moved" : "behind",
    compare: `${url}/compare/${pin.commit ?? `v${pin.version}`}...${commit}`,
  };
}

/** `git ls-remote` output as tag (or HEAD) → commit, through annotated tags. */
export function commitsFromRefs(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    const [sha, ref] = line.trim().split("\t");
    if (!ref) continue;
    const name = ref.replace(/^refs\/tags\//, "");
    if (name.endsWith("^{}")) out.set(name.slice(0, -3), sha);
    else if (!out.has(name)) out.set(name, sha);
  }
  return out;
}

/** A zip's files, name → contents. Folders are left out. */
export function readZip(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip");
  const files = new Map();
  let at = buffer.readUInt32LE(end + 16);
  for (let left = buffer.readUInt16LE(end + 10); left > 0; left--) {
    const method = buffer.readUInt16LE(at + 10);
    const packed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const local = buffer.readUInt32LE(at + 42);
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    if (size > MAX_FILE) throw new Error(`${name} is too large`);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const body = buffer.subarray(start, start + packed);
    let data = body;
    if (method === 8) {
      try {
        data = inflateRawSync(body, { maxOutputLength: Math.max(size, 1) });
      } catch (e) {
        throw new Error(`${name}: ${e.message}`);
      }
    } else if (method !== 0) throw new Error(`${name}: unknown compression ${method}`);
    if (data.length !== size) throw new Error(`${name} isn't the size the zip says`);
    files.set(name, data);
  }
  return files;
}

/** GitHub's source archives hold everything in one folder; take it off. */
export function withoutRoot(files) {
  return new Map([...files].map(([name, data]) => [name.slice(name.indexOf("/") + 1), data]));
}

const BINARY = /\.(wasm|onnx|tflite|bin|png|jpe?g|webp|gif|woff2?|zip|gz)$/i;

/** A file's text with plain line endings. A source map quotes its sources, so
 *  theirs are escaped. */
function textOf(name, data) {
  const text = data.toString("latin1").replaceAll("\r\n", "\n");
  return name.endsWith(".map") ? text.replaceAll("\\r\\n", "\\n") : text;
}

/** The release zip's files against the tag's, ignoring line endings: a build
 *  on Windows and one on Linux differ in those alone. */
export function compareFiles(shipped, tagged) {
  const out = { same: 0, changed: [], extra: [] };
  for (const [name, data] of shipped) {
    const source = tagged.get(name);
    if (!source) out.extra.push(name);
    else if (data.equals(source) || (!BINARY.test(name) && textOf(name, data) === textOf(name, source))) out.same++;
    else out.changed.push(name);
  }
  return out;
}

const STATES = {
  current: "current",
  behind: "behind the newest release",
  moved: "on another commit than the one reviewed",
  unpinned: "without a version",
  unavailable: "without a release to compare",
};

/** What waits for a review, one line each, under a line of counts. */
export function statusTable(statuses) {
  const counts = Object.entries(STATES)
    .map(([state, label]) => [statuses.filter((s) => s.state === state).length, label])
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`);
  const waiting = statuses.filter((s) => s.state !== "current");
  const width = Math.max(0, ...waiting.map((s) => s.repo.length));
  const lines = waiting.map((s) => {
    const versions = `${s.reviewed ?? "no version"} → ${s.latest ?? "?"}`;
    return `${s.repo.padEnd(width)}  ${versions}  ${s.compare ?? STATES[s.state]}${zipNote(s.zip)}`;
  });
  return [counts.join(", "), ...lines].join("\n");
}

function zipNote(zip) {
  if (!zip) return "";
  if (zip.error) return `  zip: ${zip.error}`;
  const odd = [...zip.changed.map((f) => `${f} differs`), ...zip.extra.map((f) => `${f} isn't in the tag`)];
  return `  zip: ${odd.join(", ") || "same as the tag"}`;
}

// ── Reading GitHub ──

const run = promisify(execFile);

async function refsOf(repo) {
  try {
    const { stdout } = await run("git", ["ls-remote", `https://github.com/${repo}.git`, "HEAD", "refs/tags/*"], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 32 * 1024 * 1024,
    });
    return commitsFromRefs(stdout);
  } catch {
    return new Map();
  }
}

async function download(url) {
  const r = await fetch(url, { headers: { "User-Agent": "safelight-registry" } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

async function zipAgainstTag(repo, latest, commit) {
  if (latest.from !== "release") return undefined;
  if (!latest.zips?.length) return { error: "the release has none" };
  try {
    const tagged = withoutRoot(readZip(await download(`https://codeload.github.com/${repo}/zip/${commit}`)));
    return compareFiles(readZip(await download(latest.zips[0])), tagged);
  } catch (e) {
    return { error: e.message };
  }
}

/** Every entry's status. `entries` and `extensions` are the lists' rows. */
export async function reviewStatuses(entries, extensions, { zips = false } = {}) {
  const latestOf = new Map(extensions.map((e) => [lc(e.fullName), e.latest]));
  const out = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < entries.length) {
        const i = next++;
        const entry = entries[i];
        const repo = typeof entry === "string" ? entry : entry.repo;
        const latest = latestOf.get(lc(repo));
        const commit = latest && (await refsOf(repo)).get(latest.from === "release" ? latest.tag : "HEAD");
        out[i] = statusOf(entry, latest, commit ?? null);
        if (zips && commit) out[i].zip = await zipAgainstTag(repo, latest, commit);
      }
    }),
  );
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const repos = args.filter((a) => !a.startsWith("--"));
  const list = async (name) =>
    JSON.parse(args.includes("--main") ? (await download(MAIN + name)).toString("utf8") : await readFile(new URL(name, import.meta.url), "utf8"));
  const [{ verified }, { extensions }] = [await list("verified.json"), await list("registry.json")];
  const entryOf = (repo) => verified.find((e) => lc(typeof e === "string" ? e : e.repo) === lc(repo)) ?? repo;
  const statuses = await reviewStatuses(repos.length ? repos.map(entryOf) : verified, extensions, {
    zips: args.includes("--zips"),
  });
  console.log(args.includes("--json") ? JSON.stringify(statuses, null, 2) : statusTable(statuses));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error("review-status failed:", e?.message || e);
    process.exit(1);
  });
}
