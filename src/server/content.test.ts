import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  CatalogError,
  enabledPromptPool,
  listPlayableCategories,
  loadCatalog,
  parseCatalog,
  samplePrompt,
  validateContentSettings,
} from "./content.js";

const FIXTURE_CATEGORIES = [
  { id: "phrases", slug: "phrases", name: "Phrases", enabled: true },
  { id: "bathroom", slug: "bathroom", name: "Bathroom", enabled: true },
  { id: "empty", slug: "empty", name: "Empty", enabled: true },
  { id: "archive", slug: "archive", name: "Archive", enabled: false },
];

const FIXTURE_PROMPTS = [
  { id: "dont-panic", categoryId: "phrases", answerDisplay: "Don't Panic", enabled: true },
  { id: "hello-world", categoryId: "phrases", answerDisplay: "Hello World", enabled: true },
  { id: "toothbrush", categoryId: "bathroom", answerDisplay: "Toothbrush", enabled: true },
  { id: "open-source", categoryId: null, answerDisplay: "Open Source", enabled: true },
  { id: "secret-handshake", categoryId: "archive", answerDisplay: "Secret Handshake", enabled: true },
  { id: "retired-ladle", categoryId: "bathroom", answerDisplay: "Retired Ladle", enabled: false },
];

function fixtureCatalog() {
  return parseCatalog(FIXTURE_CATEGORIES, FIXTURE_PROMPTS);
}

test("repo catalogs load at boot and honor enabled flags", () => {
  const catalog = loadCatalog();
  assert.ok(catalog.prompts.some((prompt) => prompt.enabled));
  assert.ok(catalog.categories.some((category) => category.enabled));
  assert.equal(
    catalog.prompts.some((prompt) => prompt.id === "retired-ladle" && prompt.enabled),
    false,
  );
  const names = listPlayableCategories(catalog).map((category) => category.name);
  assert.deepEqual(names, ["Phrases", "Bathroom", "Kitchen"]);
});

test("invalid JSON and unknown category refs fail fast", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "scramble-content-"));
  writeFileSync(path.join(dir, "categories.json"), "{not json");
  writeFileSync(path.join(dir, "prompts.json"), "[]");
  assert.throws(() => loadCatalog(dir), CatalogError);

  assert.throws(
    () =>
      parseCatalog(
        [{ id: "phrases", slug: "phrases", name: "Phrases", enabled: true }],
        [
          {
            id: "orphan",
            categoryId: "missing",
            answerDisplay: "Orphan",
            enabled: true,
          },
        ],
      ),
    /unknown category missing/,
  );

  assert.throws(
    () =>
      parseCatalog(
        [
          { id: "phrases", slug: "phrases", name: "Phrases", enabled: true },
          { id: "phrases", slug: "other", name: "Other", enabled: true },
        ],
        [],
      ),
    /Duplicate category id/,
  );
});

test("random samples every enabled prompt including uncategorized", () => {
  const catalog = fixtureCatalog();
  const pool = enabledPromptPool(catalog, "random", null);
  assert.deepEqual(
    pool.map((prompt) => prompt.id).sort(),
    ["dont-panic", "hello-world", "open-source", "secret-handshake", "toothbrush"],
  );
  assert.equal(
    pool.some((prompt) => prompt.id === "retired-ladle"),
    false,
  );
  assert.equal(validateContentSettings(catalog, "random", null), null);
});

test("category samples only that category and skips disabled categories", () => {
  const catalog = fixtureCatalog();
  assert.deepEqual(
    enabledPromptPool(catalog, "category", "bathroom").map((prompt) => prompt.id),
    ["toothbrush"],
  );
  assert.deepEqual(enabledPromptPool(catalog, "category", "archive"), []);
  assert.deepEqual(listPlayableCategories(catalog), [
    { id: "phrases", name: "Phrases" },
    { id: "bathroom", name: "Bathroom" },
  ]);
  assert.equal(validateContentSettings(catalog, "category", null), "Choose a category.");
  assert.equal(
    validateContentSettings(catalog, "category", "archive"),
    "That category has no enabled prompts.",
  );
  assert.equal(
    validateContentSettings(catalog, "category", "empty"),
    "That category has no enabled prompts.",
  );
});

test("exclusion resets when the sampled pool is exhausted", () => {
  const catalog = fixtureCatalog();
  const sequence = [0, 0, 0];
  const random = () => sequence.shift() ?? 0;
  const first = samplePrompt(
    catalog,
    { usedIds: [], mode: "category", categoryId: "phrases" },
    random,
  );
  const second = samplePrompt(
    catalog,
    { usedIds: [first.id], mode: "category", categoryId: "phrases" },
    random,
  );
  assert.notEqual(first.id, second.id);
  const third = samplePrompt(
    catalog,
    { usedIds: [first.id, second.id], mode: "category", categoryId: "phrases" },
    random,
  );
  assert.equal(third.id, first.id);
});
