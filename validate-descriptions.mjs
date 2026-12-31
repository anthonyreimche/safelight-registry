// Checks descriptions.json (the lines the registry writes for store cards)
// with the parser build-registry.mjs uses, and that every repo in it is in
// registry.json. CI runs it on every change; locally:
// `node validate-descriptions.mjs [descriptions.json] [registry.json]`.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDescriptions } from "./store-fields.mjs";

/** Every problem in descriptions.json, given the published catalogue. */
export function validateDescriptions(descriptionsDoc, registry) {
  const listed = new Set((registry?.extensions ?? []).map((e) => String(e.fullName).toLowerCase()));
  return parseDescriptions(descriptionsDoc, listed).errors;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [
    descriptionsFile = path.join(here, "descriptions.json"),
    registryFile = path.join(here, "registry.json"),
  ] = process.argv.slice(2);
  let errors;
  try {
    errors = validateDescriptions(readJson(descriptionsFile), readJson(registryFile));
  } catch (e) {
    errors = [e instanceof Error ? e.message : String(e)];
  }
  if (errors.length > 0) {
    console.error(`descriptions.json has ${errors.length} problem(s):\n${errors.map((e) => `- ${e}`).join("\n")}`);
    process.exit(1);
  }
  console.log("descriptions.json is valid");
}
