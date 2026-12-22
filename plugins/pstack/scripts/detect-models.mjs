#!/usr/bin/env node
// Detect available models across supported local CLI providers.
// Outputs JSON: { claude: [...], agy: [...] }

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function isEntryPoint(metaUrl, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

export const CLAUDE_MODELS = ["opus", "fable", "sonnet", "haiku"];
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
export const MODEL_ALIASES = new Set(["inherit-parent", "auto"]);

export function parseAgyModels(stdout) {
  const seen = new Set();
  const models = [];
  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const slug = line.split("\t")[0].trim();
    if (!slug || /\s/.test(slug)) continue;
    if (!seen.has(slug)) {
      seen.add(slug);
      models.push(slug);
    }
  }
  return models;
}

function defaultRun(command, args, timeoutMs = 15000) {
  const res = spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    ok: !res.error && res.status === 0,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? res.error.message : null,
  };
}

export function detectModels({ run = defaultRun } = {}) {
  const result = {
    claude: [...CLAUDE_MODELS],
    agy: [],
  };

  const agyRes = run("agy", ["models"], 15000);
  if (agyRes.ok) {
    result.agy = parseAgyModels(agyRes.stdout);
  }

  return result;
}

export function parseModelSpec(rawSpec) {
  const trimmed = String(rawSpec || "").trim();
  if (!trimmed) {
    return { ok: false, error: "empty model spec" };
  }

  const parts = trimmed.split(/\s+@/);
  if (parts.length > 2) {
    return { ok: false, error: `invalid effort suffix in "${trimmed}"` };
  }

  const base = parts[0].trim();
  const effort = parts.length === 2 ? parts[1].trim() : null;

  if (effort !== null && !EFFORT_LEVELS.includes(effort)) {
    return {
      ok: false,
      error: `invalid effort level "${effort}" (expected: ${EFFORT_LEVELS.join(", ")})`,
    };
  }

  if (MODEL_ALIASES.has(base)) {
    return { ok: true, provider: "claude", model: base, effort, isAlias: true };
  }

  const colonIdx = base.indexOf(":");
  if (colonIdx === -1) {
    return { ok: true, provider: "claude", model: base, effort, isAlias: false };
  }

  const provider = base.slice(0, colonIdx).trim();
  const model = base.slice(colonIdx + 1).trim();
  if (!provider || !model) {
    return { ok: false, error: `invalid provider:model spec "${trimmed}"` };
  }

  return { ok: true, provider, model, effort, isAlias: false };
}

export function validateModelSpec(rawSpec, detected) {
  const parsed = parseModelSpec(rawSpec);
  if (!parsed.ok) return parsed;
  if (parsed.isAlias) return parsed;

  const list = detected && Array.isArray(detected[parsed.provider]) ? detected[parsed.provider] : null;
  if (!list) {
    return {
      ok: false,
      error: `unknown or unavailable provider "${parsed.provider}"`,
    };
  }

  if (!list.includes(parsed.model)) {
    return {
      ok: false,
      error: `model "${parsed.model}" not detected for provider "${parsed.provider}"`,
    };
  }

  return parsed;
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  const detected = detectModels();
  process.stdout.write(`${JSON.stringify(detected, null, 2)}\n`);
}
