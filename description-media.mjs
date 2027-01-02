// The first moving picture and the first still one in an extension's
// description (its README), which the store shows large on its home page. The
// app can't find them itself without downloading every description, and a
// .webp's name doesn't say whether it moves, so the build reads the first bytes
// of each picture once and carries the answer from build to build.

import { resolveAssetUrl } from "./store-fields.mjs";

const MIN_WIDTH = 320; // narrower is an icon or a badge, and would blur on a large tile
const MAX_PICTURES = 12; // read at most this many per description
const START_BYTES = 4096;
const BADGES = /^https:\/\/(img\.shields\.io|badgen\.net|badge\.fury\.io|[^/]+\/[^?]*\/badge\.)/i;

/** The pictures a description shows, in order and resolved to https URLs, as
 *  far as the app can draw them. Code blocks show none. */
export function pictureUrls(readme, repo) {
  const text = readme.replace(/^\s*(```|~~~)[\s\S]*?^\s*\1/gm, "").replace(/`[^`\n]*`/g, "");
  const out = [];
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)|<img\b[^>]*?\bsrc=["']([^"']+)["']/gi)) {
    const url = resolveAssetUrl(repo, m[1] ?? m[2]);
    if (!url || BADGES.test(url) || /\.svg(\?|#|$)/i.test(url) || out.includes(url)) continue;
    out.push(url);
  }
  return out;
}

const isAt = (b, offset, text) => [...text].every((c, i) => b[offset + i] === c.charCodeAt(0));
const le = (b, offset, count) => Array.from({ length: count }, (_, i) => b[offset + i] << (8 * i)).reduce((a, v) => a + v, 0);

function indexOfText(b, text) {
  for (let i = 0; i + text.length <= b.length; i++) if (isAt(b, i, text)) return i;
  return -1;
}

// { width, moves } from a picture's first bytes, or null for anything else. A
// JPEG's width sits behind its metadata, so it is taken as wide enough.
function readPicture(b) {
  if (b.length >= 10 && isAt(b, 0, "GIF8")) return { width: le(b, 6, 2), moves: true };
  if (b.length >= 30 && isAt(b, 0, "RIFF") && isAt(b, 8, "WEBP")) {
    if (isAt(b, 12, "VP8X")) return { width: le(b, 24, 3) + 1, moves: (b[20] & 2) !== 0 };
    if (isAt(b, 12, "VP8L")) return { width: (le(b, 21, 2) & 0x3fff) + 1, moves: false };
    return { width: le(b, 26, 2) & 0x3fff, moves: false };
  }
  if (b.length >= 24 && b[0] === 0x89 && isAt(b, 1, "PNG")) {
    const frames = indexOfText(b, "acTL");
    const pixels = indexOfText(b, "IDAT");
    return { width: (b[18] << 8) | b[19], moves: frames !== -1 && (pixels === -1 || frames < pixels) };
  }
  if (b[0] === 0xff && b[1] === 0xd8) return { width: MIN_WIDTH, moves: false };
  return null;
}

/** "clip" for a picture that moves, "shot" for a still one, or null when the
 *  bytes aren't a picture or it is too small to be one of the extension. */
export function pictureKind(bytes) {
  const picture = readPicture(bytes);
  if (!picture || picture.width < MIN_WIDTH) return null;
  return picture.moves ? "clip" : "shot";
}

async function within(ms, read) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await read(ctrl.signal);
  } finally {
    clearTimeout(timer);
  }
}

const AGENT = { "User-Agent": "safelight-registry-builder" };

/** The README's text, null when the repo has none, undefined when GitHub
 *  couldn't be read. */
export async function readReadme(repo) {
  try {
    return await within(6000, async (signal) => {
      const res = await fetch(`https://raw.githubusercontent.com/${repo}/HEAD/README.md`, { headers: AGENT, signal });
      if (res.status === 404) return null;
      return res.ok ? await res.text() : undefined;
    });
  } catch {
    return undefined;
  }
}

/** A file's first bytes, or null when it can't be read. */
export async function readStart(url) {
  try {
    return await within(6000, async (signal) => {
      const res = await fetch(url, { headers: { ...AGENT, Range: `bytes=0-${START_BYTES - 1}` }, signal });
      if (!res.ok || !res.body) return null;
      // A host that ignores Range sends the whole file: stop after its start.
      const reader = res.body.getReader();
      const start = new Uint8Array(START_BYTES);
      let length = 0;
      while (length < START_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        start.set(value.subarray(0, START_BYTES - length), length);
        length += Math.min(value.length, START_BYTES - length);
      }
      await reader.cancel().catch(() => {});
      return start.subarray(0, length);
    });
  } catch {
    return null;
  }
}

/** { clip, shot } for one repo, either left out when its description has none.
 *  `previous` is its entry in the last build: what that found isn't read
 *  again, and stands while GitHub can't be read. */
export async function descriptionMedia(repo, previous, io = { readReadme, readStart }) {
  const known = {
    ...(typeof previous?.clip === "string" ? { clip: previous.clip } : {}),
    ...(typeof previous?.shot === "string" ? { shot: previous.shot } : {}),
  };
  const readme = await io.readReadme(repo);
  if (readme === undefined) return known;
  const found = {};
  for (const url of pictureUrls(readme ?? "", repo).slice(0, MAX_PICTURES)) {
    if (found.clip && found.shot) break;
    const kind = url === known.clip ? "clip" : url === known.shot ? "shot" : pictureKind((await io.readStart(url)) ?? new Uint8Array(0));
    if (kind && !found[kind]) found[kind] = url;
  }
  return found;
}
