// open-pstack installs pstack into Claude Code using the README recipe.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { HARNESSES } from "../installer/lib/harnesses.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = join(repoRoot, "installer/bin/open-pstack.mjs");
const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
const ctx = { home: "/home/u", env: {}, platform: "linux", pluginDir: "<pluginDir>" };

function tokenize(line) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m; (m = re.exec(line)); ) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

describe("registry matches the README recipe", () => {
  test("only Claude Code is registered", () => {
    expect(HARNESSES.map((h) => h.id)).toEqual(["claude"]);
  });

  test("claude runs the README commands", () => {
    const install = readme.slice(readme.indexOf("\n### Claude Code"), readme.indexOf("\n### Configure"));
    const lines = [...install.matchAll(/```(?:shell|text|bash)\n([\s\S]*?)```/g)].flatMap((m) => m[1].split("\n").filter(Boolean));
    const readmeArgv = lines
      .map((line) => tokenize(line.replace(/^\/plugin /, "claude plugin ")))
      .filter(([bin, , sub]) => bin === "claude" && !["check", "update"].includes(sub));
    const registryArgv = HARNESSES[0].steps(ctx).filter((s) => s.kind === "run").map((s) => s.argv);
    expect(registryArgv).toEqual(readmeArgv);
  });
});

function stubClaude(bin) {
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "calls.log");
  if (process.platform === "win32") {
    writeFileSync(join(bin, "claude.cmd"), `@echo off\r\necho %*>> "${log}"\r\nexit /b 0\r\n`);
  } else {
    const file = join(bin, "claude");
    writeFileSync(file, `#!/bin/sh\necho "$@" >> "${log}"\n`);
    chmodSync(file, 0o755);
  }
  return log;
}

describe("open-pstack CLI", () => {
  test("--list prints only Claude Code", () => {
    const r = spawnSync(process.execPath, [cli, "--list"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("claude");
    expect(r.stdout).toContain("Claude Code");
  });

  test("--dry-run prints the Claude steps and runs nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "open-pstack-dry-"));
    try {
      const bin = join(dir, "bin");
      const log = stubClaude(bin);
      const r = spawnSync(process.execPath, [cli, "--only", "claude", "--dry-run"], {
        env: { PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${dirname(process.execPath)}`, HOME: dir },
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("claude plugin marketplace add Muscar1a/pstack-crew");
      expect(r.stdout).toContain("claude plugin install pstack@pstack-crew");
      expect(() => readFileSync(log)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--only claude invokes the stubbed claude binary", () => {
    const dir = mkdtempSync(join(tmpdir(), "open-pstack-run-"));
    try {
      const bin = join(dir, "bin");
      const log = stubClaude(bin);
      const r = spawnSync(process.execPath, [cli, "--only", "claude"], {
        env: { ...process.env, PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${dirname(process.execPath)}`, HOME: dir },
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      const calls = readFileSync(log, "utf8").replaceAll('"', "");
      expect(calls).toContain("plugin marketplace add Muscar1a/pstack-crew");
      expect(calls).toContain("plugin install pstack@pstack-crew");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unknown harness id exits 2", () => {
    const r = spawnSync(process.execPath, [cli, "--only", "codex"], { encoding: "utf8" });
    expect(r.status).toBe(2);
  });
});
