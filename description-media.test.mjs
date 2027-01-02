import assert from "node:assert/strict";
import { test } from "node:test";
import { descriptionMedia, pictureKind, pictureUrls } from "./description-media.mjs";

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const le24 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const webp = (flags, width = 1320) =>
  Uint8Array.from([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP8X"), 10, 0, 0, 0, flags, 0, 0, 0, ...le24(width - 1), ...le24(700)]);
const gif = (width) => Uint8Array.from([...ascii("GIF89a"), width & 255, width >> 8, 200, 0, 0, 0]);
const png = (width, chunk = "IDAT") =>
  Uint8Array.from([0x89, ...ascii("PNG"), 13, 10, 26, 10, 0, 0, 0, 13, ...ascii("IHDR"), 0, 0, width >> 8, width & 255, 0, 0, 1, 0, 8, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, ...ascii(chunk), 0, 0]);
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

test("finds the pictures a description shows, in order", () => {
  const readme = [
    "![Build](https://img.shields.io/badge/a-b-green)",
    "![A clip](media/clip.webp)",
    '<img alt="Panel" src="./media/panel.png">',
    "![Logo](logo.svg) and ![Far](https://e.com/far.jpg \"Far\")",
    "![Again](media/clip.webp) ![Up](../other/secret.png) ![Data](data:image/png;base64,AAAA)",
    "```\n![In code](media/code.png)\n```",
  ].join("\n");
  assert.deepEqual(pictureUrls(readme, "acme/warp"), [
    "https://cdn.jsdelivr.net/gh/acme/warp@HEAD/media/clip.webp",
    "https://cdn.jsdelivr.net/gh/acme/warp@HEAD/media/panel.png",
    "https://e.com/far.jpg",
  ]);
});

test("tells a moving picture from a still one by its first bytes", () => {
  assert.equal(pictureKind(webp(0x02)), "clip");
  assert.equal(pictureKind(webp(0x10)), "shot");
  assert.equal(pictureKind(gif(640)), "clip");
  assert.equal(pictureKind(png(1200)), "shot");
  assert.equal(pictureKind(png(1200, "acTL")), "clip");
  assert.equal(pictureKind(jpeg), "shot");
});

test("takes no icon, badge or other file for a picture of the extension", () => {
  assert.equal(pictureKind(png(128)), null);
  assert.equal(pictureKind(gif(88)), null);
  assert.equal(pictureKind(webp(0x02, 64)), null);
  assert.equal(pictureKind(Uint8Array.from(ascii("<!DOCTYPE html>"))), null);
  assert.equal(pictureKind(new Uint8Array(0)), null);
});

const readme = "![Panel](media/panel.png)\n![Clip](media/clip.webp)\n![Other](media/other.webp)";
const at = (file) => `https://cdn.jsdelivr.net/gh/acme/warp@HEAD/media/${file}`;
const reader = (files, asked = []) => ({
  readReadme: async () => readme,
  readStart: async (url) => {
    asked.push(url);
    return files[url] ?? null;
  },
});

test("gives the first clip and the first screenshot", async () => {
  const asked = [];
  const files = { [at("panel.png")]: png(900), [at("clip.webp")]: webp(0x02), [at("other.webp")]: webp(0x02) };
  assert.deepEqual(await descriptionMedia("acme/warp", undefined, reader(files, asked)), {
    shot: at("panel.png"),
    clip: at("clip.webp"),
  });
  assert.deepEqual(asked, [at("panel.png"), at("clip.webp")], "stops once it has both");
});

test("doesn't read again what the build before found", async () => {
  const asked = [];
  const before = { clip: at("clip.webp"), shot: at("panel.png") };
  assert.deepEqual(await descriptionMedia("acme/warp", before, reader({}, asked)), before);
  assert.deepEqual(asked, []);
});

test("keeps the last answer while GitHub can't be read, and none for a missing description", async () => {
  const before = { clip: at("clip.webp"), other: 1 };
  const failing = { readReadme: async () => undefined, readStart: async () => null };
  assert.deepEqual(await descriptionMedia("acme/warp", before, failing), { clip: at("clip.webp") });
  const missing = { readReadme: async () => null, readStart: async () => null };
  assert.deepEqual(await descriptionMedia("acme/warp", before, missing), {});
});

test("a picture that can't be read isn't used", async () => {
  assert.deepEqual(await descriptionMedia("acme/warp", undefined, reader({})), {});
});
