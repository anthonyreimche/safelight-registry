// Checks groups.json (the groups inside the store's categories) with the parser
// build-registry.mjs uses, and that every repo in it is in registry.json. CI
// runs it on every change; locally:
// `node validate-groups.mjs [groups.json] [registry.json] [categories.json]`.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCategories, parseGroups } from "./store-fields.mjs";

/** Every problem in groups.json, given the published catalogue and the vocabulary. */
export function validateGroups(groupsDoc, registry, categoriesDoc) {
  const { vocabulary, errors } = parseCategories(categoriesDoc);
  if (!vocabulary) return errors.map((e) => `categories.json: ${e}`);
  const listed = new Set((registry?.extensions ?? []).map((e) => String(e.fullName).toLowerCase()));
  return parseGroups(groupsDoc, vocabulary, listed).errors;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [
    groupsFile = path.join(here, "groups.json"),
    registryFile = path.join(here, "registry.json"),
    categoriesFile = path.join(here, "categories.json"),
  ] = process.argv.slice(2);
  let errors;
  try {
    errors = validateGroups(readJson(groupsFile), readJson(registryFile), readJson(categoriesFile));
  } catch (e) {
    errors = [e instanceof Error ? e.message : String(e)];
  }
  if (errors.length > 0) {
    console.error(`groups.json has ${errors.length} problem(s):\n${errors.map((e) => `- ${e}`).join("\n")}`);
    process.exit(1);
  }
  console.log("groups.json is valid");
}
