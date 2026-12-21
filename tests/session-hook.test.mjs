// Claude Code's shipped SessionStart command, run for real: the mandate is
// injected unless the model sheet or PSTACK_SESSION_HOOK=off turns it off.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { sessionHookValues, sheetCasesFor, UNREADABLE, NO_READ_PERMISSION, writeSheet } from "./session-hook-sheets.mjs";

const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));
const mandate = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8");
const hookEntry = JSON.parse(readFileSync(join(pluginRoot, "hooks/hooks.json"), "utf8")).hooks.SessionStart[0].hooks[0];
const SESSION_START_SH = "plugins/pstack/hooks/session-start.sh";
const TESTS = "tests/session-hook.test.mjs";

function runHook({ sheet, sheetDir = ".claude", env = {}, cwd = pluginRoot }) {
  const home = mkdtempSync(join(tmpdir(), "pstack-hook-"));
  try {
    const dir = join(home, sheetDir);
    if (sheet === UNREADABLE) {
      mkdirSync(join(dir, "pstack-models.md"), { recursive: true });
    } else if (sheet === NO_READ_PERMISSION) {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "pstack-models.md");
      writeSheet(file, "session hook: off\n");
      chmodSync(file, 0o000);
    } else if (sheet !== undefined) {
      mkdirSync(dir, { recursive: true });
      writeSheet(join(dir, "pstack-models.md"), sheet);
    }
    const r = spawnSync("sh", ["-c", hookEntry.command], {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, ...env },
      encoding: "utf8",
    });
    expect({ status: r.status, err: r.stderr }).toEqual({ status: 0, err: "" });
    return r.stdout;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("Claude Code SessionStart hook", () => {
  test("injects mandate when no sheet is present", () => {
    expect(runHook({ sheet: undefined })).toBe(mandate);
  });

  test("respects CLAUDE_CONFIG_DIR", () => {
    const home = mkdtempSync(join(tmpdir(), "pstack-hook-cfg-"));
    try {
      const cfg = join(home, "custom-claude");
      mkdirSync(cfg, { recursive: true });
      writeSheet(join(cfg, "pstack-models.md"), "session hook: off\n");
      const r = spawnSync("sh", ["-c", hookEntry.command], {
        cwd: pluginRoot,
        env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_CONFIG_DIR: cfg },
        encoding: "utf8",
      });
      expect({ status: r.status, out: r.stdout, err: r.stderr }).toEqual({ status: 0, out: "", err: "" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.each(sheetCasesFor("Claude Code", SESSION_START_SH, TESTS).map((c) => [c.name, c]))("%s", (_, c) => {
    expect(runHook({ sheet: c.sheet })).toBe(c.off ? "" : mandate);
  });

  test.each(sessionHookValues)("PSTACK_SESSION_HOOK=%s", (_, value, off) => {
    expect(runHook({ sheet: "session hook: on\n", env: { PSTACK_SESSION_HOOK: value } })).toBe(off ? "" : mandate);
  });

  test("project sheet replaces user sheet", () => {
    const project = mkdtempSync(join(tmpdir(), "pstack-hook-proj-"));
    try {
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeSheet(join(project, ".claude", "pstack-models.md"), "session hook: off\n");
      expect(runHook({ sheet: "session hook: on\n", env: { CLAUDE_PROJECT_DIR: project } })).toBe("");
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
