// Claude Code declares how its session hook runs on Windows, which shipped
// files read the model sheet, where reflect copies a skill, what
// `session hook: off` does, and whether a session can wake itself.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE_CODE, declaredUnknowns, OBLIGED, obligationFaults, registryFaults, RUNTIMES, runtimeById } from "../tools/runtimes.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const tree = (over = {}) => ({
  read: (file) => (file in over ? over[file] : readFileSync(join(root, file), "utf8")),
  exists: (file) => (file in over ? over[file] !== null : existsSync(join(root, file))),
});
const row = (name) => OBLIGED.find((subject) => subject.name === name);
const faultsOf = (name, change = {}, over = {}) => obligationFaults({ ...row(name), ...change }, tree(over));

describe("declared obligations", () => {
  test("Claude Code is the sole obliged runtime", () => {
    expect(OBLIGED).toEqual([CLAUDE_CODE]);
    expect(RUNTIMES).toEqual([]);
  });

  test("Claude Code declares all fields, and the tree carries what it declares", () => {
    expect(faultsOf("Claude Code")).toEqual([]);
  });

  test.each(["id", "install", "windowsHook", "sheetReaders", "reflect", "sessionHookOff", "wakeUp"])(
    "Claude Code fails the check without %s",
    (field) => {
      const faults = faultsOf("Claude Code", { [field]: undefined });
      expect(faults).toHaveLength(1);
      expect(faults[0]).toStartWith(`Claude Code: ${field} must `);
    },
  );

  test("registry links every runtime id uniquely and covers every installer profile", () => {
    expect(registryFaults()).toEqual([]);
    for (const subject of OBLIGED) expect(runtimeById(subject.id)).toBe(subject);
    expect(registryFaults(OBLIGED, [{ id: "orphan" }])).toEqual([
      'installer profile "orphan" is not linked by any runtime row in tools/runtimes.mjs',
    ]);
    expect(faultsOf("Claude Code", { install: "missing-profile" })).toEqual([
      'Claude Code: install must name a profile id in installer/lib/harnesses.mjs (got "missing-profile")',
    ]);
  });

  test("the declared unknowns match Claude Code", () => {
    expect(declaredUnknowns().map((line) => line.split(": ").slice(0, 2).join(": "))).toEqual([
      "Claude Code: windowsHook",
    ]);
  });
});
