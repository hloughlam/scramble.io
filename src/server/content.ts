import { readFileSync } from "node:fs";
import path from "node:path";
import type { CategoryView, ContentMode } from "../shared/protocol.js";

export type Prompt = {
  id: string;
  answerDisplay: string;
};

export type Category = {
  id: string;
  slug: string;
  name: string;
  enabled: boolean;
};

export type CatalogPrompt = {
  id: string;
  categoryId: string | null;
  answerDisplay: string;
  enabled: boolean;
};

export type Catalog = {
  categories: readonly Category[];
  prompts: readonly CatalogPrompt[];
};

export type SampleContext = {
  usedIds: readonly string[];
  mode: ContentMode;
  categoryId: string | null;
};

export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogError";
  }
}

export function defaultContentDir(): string {
  return path.join(process.cwd(), "content");
}

export function loadCatalog(dir = defaultContentDir()): Catalog {
  return parseCatalog(
    readJsonFile(path.join(dir, "categories.json")),
    readJsonFile(path.join(dir, "prompts.json")),
  );
}

export function parseCatalog(categoriesRaw: unknown, promptsRaw: unknown): Catalog {
  const categories = parseCategories(categoriesRaw);
  const prompts = parsePrompts(promptsRaw, categories);
  if (!prompts.some((prompt) => prompt.enabled)) {
    throw new CatalogError("Catalog has no enabled prompts.");
  }
  return { categories, prompts };
}

export function listPlayableCategories(catalog: Catalog): CategoryView[] {
  return catalog.categories
    .filter(
      (category) =>
        category.enabled && enabledPromptPool(catalog, "category", category.id).length > 0,
    )
    .map((category) => ({ id: category.id, name: category.name }));
}

export function enabledPromptPool(
  catalog: Catalog,
  mode: ContentMode,
  categoryId: string | null,
): CatalogPrompt[] {
  const enabled = catalog.prompts.filter((prompt) => prompt.enabled);
  if (mode === "random") {
    return enabled;
  }
  if (!categoryId) {
    return [];
  }
  const category = catalog.categories.find((entry) => entry.id === categoryId);
  if (!category?.enabled) {
    return [];
  }
  return enabled.filter((prompt) => prompt.categoryId === categoryId);
}

export function validateContentSettings(
  catalog: Catalog,
  mode: ContentMode,
  categoryId: string | null,
): string | null {
  if (mode === "random") {
    if (enabledPromptPool(catalog, "random", null).length === 0) {
      return "No enabled prompts are available.";
    }
    return null;
  }
  if (!categoryId) {
    return "Choose a category.";
  }
  if (enabledPromptPool(catalog, "category", categoryId).length === 0) {
    return "That category has no enabled prompts.";
  }
  return null;
}

export function samplePrompt(
  catalog: Catalog,
  context: SampleContext,
  random: () => number = Math.random,
): Prompt {
  const pool = enabledPromptPool(catalog, context.mode, context.categoryId);
  if (pool.length === 0) {
    throw new CatalogError("Cannot sample from an empty prompt pool.");
  }
  const used = new Set(context.usedIds);
  const remaining = pool.filter((prompt) => !used.has(prompt.id));
  const pickFrom = remaining.length > 0 ? remaining : pool;
  const index = Math.floor(random() * pickFrom.length);
  const chosen = pickFrom[index] ?? pool[0]!;
  return { id: chosen.id, answerDisplay: chosen.answerDisplay };
}

export type PromptSampler = {
  next(
    usedIds: readonly string[],
    mode: ContentMode,
    categoryId: string | null,
  ): Prompt;
};

export function createPromptSampler(
  catalog: Catalog,
  random: () => number = Math.random,
): PromptSampler {
  return {
    next(usedIds, mode, categoryId) {
      return samplePrompt(catalog, { usedIds, mode, categoryId }, random);
    },
  };
}

function readJsonFile(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new CatalogError(`Unable to read ${file}.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CatalogError(`Invalid JSON in ${file}.`);
  }
}

function parseCategories(raw: unknown): Category[] {
  if (!Array.isArray(raw)) {
    throw new CatalogError("categories.json must be an array.");
  }
  const categories: Category[] = [];
  const ids = new Set<string>();
  const slugs = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) {
      throw new CatalogError("Each category must be an object.");
    }
    const id = requiredString(entry.id, "category id");
    const slug = requiredString(entry.slug, "category slug");
    const name = requiredString(entry.name, "category name");
    if (typeof entry.enabled !== "boolean") {
      throw new CatalogError(`Category ${id} is missing an enabled flag.`);
    }
    if (ids.has(id)) {
      throw new CatalogError(`Duplicate category id: ${id}`);
    }
    if (slugs.has(slug)) {
      throw new CatalogError(`Duplicate category slug: ${slug}`);
    }
    ids.add(id);
    slugs.add(slug);
    categories.push({ id, slug, name, enabled: entry.enabled });
  }
  return categories;
}

function parsePrompts(raw: unknown, categories: readonly Category[]): CatalogPrompt[] {
  if (!Array.isArray(raw)) {
    throw new CatalogError("prompts.json must be an array.");
  }
  const categoryIds = new Set(categories.map((category) => category.id));
  const prompts: CatalogPrompt[] = [];
  const ids = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) {
      throw new CatalogError("Each prompt must be an object.");
    }
    const id = requiredString(entry.id, "prompt id");
    if (ids.has(id)) {
      throw new CatalogError(`Duplicate prompt id: ${id}`);
    }
    if (entry.categoryId !== null && typeof entry.categoryId !== "string") {
      throw new CatalogError(`Prompt ${id} has an invalid categoryId.`);
    }
    if (typeof entry.categoryId === "string" && entry.categoryId.trim() === "") {
      throw new CatalogError(`Prompt ${id} has an invalid categoryId.`);
    }
    if (entry.categoryId !== null && !categoryIds.has(entry.categoryId)) {
      throw new CatalogError(`Prompt ${id} references unknown category ${entry.categoryId}.`);
    }
    const answerDisplay = requiredString(entry.answerDisplay, `prompt ${id} answerDisplay`);
    if (typeof entry.enabled !== "boolean") {
      throw new CatalogError(`Prompt ${id} is missing an enabled flag.`);
    }
    ids.add(id);
    prompts.push({
      id,
      categoryId: entry.categoryId,
      answerDisplay,
      enabled: entry.enabled,
    });
  }
  return prompts;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CatalogError(`Missing ${label}.`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
