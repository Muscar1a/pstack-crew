// reflect copies an edited pstack skill to `.claude/skills/<skill>/` or Claude
// Code's personal skills folder.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OBLIGED } from "../tools/runtimes.mjs";

const read = (file) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
const docOf = (subject) => subject.reflect.doc ?? subject.tools;
const stated = OBLIGED.filter((subject) => subject.reflect.folder !== undefined);
const unknown = OBLIGED.filter((subject) => subject.reflect.unknown !== undefined);

describe("reflect's copy destinations", () => {
  test("every row states the folder its runtime loads, or declares it unknown", () => {
    expect([...stated, ...unknown].map((subject) => subject.name).sort()).toEqual(OBLIGED.map((subject) => subject.name).sort());
    expect(stated.filter((subject) => unknown.includes(subject))).toEqual([]);
  });

  test.each(stated.map((subject) => [subject.name, subject.reflect.folder, subject]))("%s: the doc states that %s is loaded", (_, folder, subject) => {
    expect(subject.reflect.stated).toContain(folder);
    expect(read(docOf(subject))).toContain(subject.reflect.stated);
  });
});
