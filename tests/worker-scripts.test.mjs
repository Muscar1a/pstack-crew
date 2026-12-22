import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CLAUDE_MODELS,
  detectModels,
  isEntryPoint as isDetectEntryPoint,
  parseAgyModels,
  validateModelSpec,
} from "../plugins/pstack/scripts/detect-models.mjs";
import {
  buildAgyArgs,
  decodePromptBuffer,
  isEntryPoint as isDispatchEntryPoint,
  parseArgs,
  runWorker,
} from "../plugins/pstack/scripts/dispatch-worker.mjs";

describe("detect-models", () => {
  it("parses TSV stdout from agy models and ignores noise", () => {
    const stdout = [
      "",
      "# comment",
      "gemini-4-neon-high\tGemini Neon (High)",
      "gemini-helium-medium\tGemini Helium (Medium)",
      "gemini-4-neon-high\tDuplicate Entry",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
      "not a valid slug without tab",
    ].join("\n");
    assert.deepEqual(parseAgyModels(stdout), [
      "gemini-4-neon-high",
      "gemini-helium-medium",
      "claude-opus-5-5-high",
    ]);
  });

  it("returns claude defaults and agy models from mocked CLI", () => {
    const res = detectModels({
      run: () => ({
        ok: true,
        stdout: "gemini-4-neon-high\tGemini Neon (High)\ngemini-4-carbon-low\tGemini Carbon (Low)\n",
        stderr: "Fetching available models...\n",
        error: null,
      }),
    });
    assert.deepEqual(res.claude, CLAUDE_MODELS);
    assert.deepEqual(res.agy, ["gemini-4-neon-high", "gemini-4-carbon-low"]);
  });

  it("returns empty agy array when agy CLI is unavailable", () => {
    const res = detectModels({
      run: () => ({ ok: false, stdout: "", stderr: "", error: "ENOENT" }),
    });
    assert.deepEqual(res.claude, CLAUDE_MODELS);
    assert.deepEqual(res.agy, []);
  });

  it("validates bare, alias, and provider:model specs", () => {
    const detected = {
      claude: ["opus", "fable", "sonnet", "haiku"],
      agy: ["gemini-4-neon-high"],
    };

    assert.equal(validateModelSpec("opus", detected).ok, true);
    assert.equal(validateModelSpec("opus @xhigh", detected).ok, true);
    assert.equal(validateModelSpec("inherit-parent", detected).ok, true);
    assert.equal(validateModelSpec("auto @low", detected).ok, true);
    assert.equal(validateModelSpec("agy:gemini-4-neon-high", detected).ok, true);
    assert.equal(validateModelSpec("agy:gemini-4-neon-high", detected).provider, "agy");

    assert.equal(validateModelSpec("agy:unknown-model", detected).ok, false);
    assert.equal(validateModelSpec("codex:gpt-5", detected).ok, false);
    assert.equal(validateModelSpec("gemini-4-neon-high", detected).ok, false);
    assert.equal(validateModelSpec("opus @extreme", detected).ok, false);
    assert.equal(validateModelSpec("agy:", detected).ok, false);
  });
});

describe("dispatch-worker", () => {
  it("parses valid args and rejects invalid combinations", () => {
    const ok = parseArgs([
      "--provider", "agy",
      "--model", "gemini-4-neon-high",
      "--mode", "rw",
      "--prompt-file", "p.md",
      "--out-dir", "out",
      "--worktree",
      "--timeout-sec", "120",
    ]);
    assert.equal(ok.ok, true);
    assert.equal(ok.opts.worktree, true);
    assert.equal(ok.opts.timeoutSec, 120);

    assert.equal(parseArgs(["--provider", "codex", "--model", "x", "--prompt-file", "p", "--out-dir", "o"]).ok, false);
    assert.equal(parseArgs(["--provider", "agy", "--model", "x", "--mode", "ro", "--worktree", "--prompt-file", "p", "--out-dir", "o"]).ok, false);
    assert.equal(parseArgs(["--provider", "agy", "--model", "x", "--mode", "bad", "--prompt-file", "p", "--out-dir", "o"]).ok, false);
    assert.equal(parseArgs(["--unknown"]).ok, false);
  });

  it("builds headless agy args for ro and rw modes", () => {
    const ro = buildAgyArgs({ model: "gemini-4-neon-high", mode: "ro", prompt: "hi", timeoutSec: 60 });
    assert.ok(!ro.includes("--disable-slash-commands"));
    assert.equal(ro[ro.indexOf("--mode") + 1], "plan");
    assert.equal(ro[ro.indexOf("--model") + 1], "gemini-4-neon-high");
    assert.equal(ro[ro.indexOf("--print-timeout") + 1], "60s");
    assert.equal(ro[ro.length - 1], "--print=hi");

    const rw = buildAgyArgs({ model: "gemini-4-neon-high", mode: "rw", prompt: "edit", timeoutSec: 90 });
    assert.ok(rw.includes("--disable-slash-commands"));
    assert.equal(rw[rw.indexOf("--mode") + 1], "accept-edits");
  });

  it("decodes UTF-16LE/BE/UTF-8 BOM prompts and rejects raw null bytes", () => {
    const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Review this\r\n", "utf16le")]);
    assert.deepEqual(decodePromptBuffer(utf16le), { ok: true, text: "Review this\r\n" });

    const utf16beContent = Buffer.from("Hi", "utf16le");
    utf16beContent.swap16();
    const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16beContent]);
    assert.deepEqual(decodePromptBuffer(utf16be), { ok: true, text: "Hi" });

    const utf8bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Hello", "utf8")]);
    assert.deepEqual(decodePromptBuffer(utf8bom), { ok: true, text: "Hello" });

    const bad = Buffer.from("abc\u0000def", "utf8");
    assert.equal(decodePromptBuffer(bad).ok, false);
  });

  it("resolves junctions/symlinks in isEntryPoint", () => {
    const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
    const realDispatch = join(repoRoot, "plugins/pstack/scripts/dispatch-worker.mjs");
    const realDetect = join(repoRoot, "plugins/pstack/scripts/detect-models.mjs");
    const dir = mkdtempSync(join(tmpdir(), "pstack-junction-"));
    try {
      const linkDir = join(dir, "scripts-link");
      symlinkSync(join(repoRoot, "plugins/pstack/scripts"), linkDir, "junction");
      assert.equal(isDispatchEntryPoint(pathToFileURL(realDispatch).href, join(linkDir, "dispatch-worker.mjs")), true);
      assert.equal(isDetectEntryPoint(pathToFileURL(realDetect).href, join(linkDir, "detect-models.mjs")), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs read-only worker and writes report + log on success", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pstack-worker-test-"));
    try {
      const promptFile = join(dir, "prompt.md");
      const outDir = join(dir, "out");
      writeFileSync(promptFile, "Reply OK", "utf8");

      const summary = await runWorker(
        {
          provider: "agy",
          model: "gemini-4-neon-high",
          mode: "ro",
          promptFile,
          outDir,
          worktree: false,
          timeoutSec: 30,
          cwd: dir,
        },
        {
          exec: async () => ({ status: 0, signal: null, stdout: "OK\n", stderr: "", error: null }),
        }
      );

      assert.equal(summary.status, "ok");
      assert.equal(summary.exitCode, 0);
      assert.equal(summary.error, null);
      assert.equal(summary.worktree, null);
      assert.equal(readFileSync(summary.reportPath, "utf8"), "OK\n");
      assert.match(readFileSync(summary.logPath, "utf8"), /exitCode: 0/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails loud on non-zero worker exit and on res.error with status 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pstack-worker-test-"));
    try {
      const promptFile = join(dir, "prompt.md");
      const outDir = join(dir, "out");
      writeFileSync(promptFile, "Reply OK", "utf8");

      const summary = await runWorker(
        {
          provider: "agy",
          model: "gemini-4-neon-high",
          mode: "ro",
          promptFile,
          outDir,
          worktree: false,
          timeoutSec: 30,
          cwd: dir,
        },
        {
          exec: async () => ({ status: 2, signal: null, stdout: "", stderr: "quota exceeded\n", error: null }),
        }
      );

      assert.equal(summary.status, "error");
      assert.equal(summary.exitCode, 2);
      assert.match(summary.error, /quota exceeded/);
      assert.match(readFileSync(summary.logPath, "utf8"), /quota exceeded/);

      const errWithZero = await runWorker(
        {
          provider: "agy",
          model: "gemini-4-neon-high",
          mode: "ro",
          promptFile,
          outDir,
          worktree: false,
          timeoutSec: 30,
          cwd: dir,
        },
        {
          exec: async () => ({ status: 0, signal: null, stdout: "", stderr: "", error: "spawn agy ETIMEDOUT" }),
        }
      );
      assert.equal(errWithZero.status, "error");
      assert.equal(errWithZero.exitCode, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("removes stale report.md and fails clearly on missing cwd or bad prompt-file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pstack-worker-test-"));
    try {
      const outDir = join(dir, "out");
      const promptFile = join(dir, "prompt.md");
      writeFileSync(promptFile, "hi", "utf8");

      // Seed stale report.md
      await runWorker(
        { provider: "agy", model: "m", mode: "ro", promptFile, outDir, worktree: false, timeoutSec: 30, cwd: dir },
        { exec: async () => ({ status: 0, signal: null, stdout: "OLD REPORT\n", stderr: "", error: null }) }
      );
      assert.equal(existsSync(join(outDir, "report.md")), true);

      // Missing cwd removes stale report and blames cwd, not agy
      const badCwd = await runWorker(
        { provider: "agy", model: "m", mode: "ro", promptFile, outDir, worktree: false, timeoutSec: 30, cwd: join(dir, "nope") },
        { exec: async () => { throw new Error("should not spawn"); } }
      );
      assert.equal(badCwd.status, "error");
      assert.match(badCwd.error, /cwd does not exist/);
      assert.equal(existsSync(join(outDir, "report.md")), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("spills long prompts on Windows to outDir/prompt.md instead of hitting ENAMETOOLONG", async () => {
    if (process.platform !== "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "pstack-long-"));
    try {
      const promptFile = join(dir, "big.md");
      const outDir = join(dir, "out");
      writeFileSync(promptFile, "x".repeat(40000), "utf8");

      let capturedArgs = null;
      const summary = await runWorker(
        { provider: "agy", model: "m", mode: "ro", promptFile, outDir, worktree: false, timeoutSec: 30, cwd: dir },
        {
          exec: async (_cmd, args) => {
            capturedArgs = args;
            return { status: 0, signal: null, stdout: "OK\n", stderr: "", error: null };
          },
        }
      );

      assert.equal(summary.status, "ok");
      assert.ok(capturedArgs);
      const printArg = capturedArgs[capturedArgs.length - 1];
      assert.ok(printArg.length < 500);
      assert.match(printArg, /prompt\.md/);
      assert.equal(readFileSync(join(outDir, "prompt.md"), "utf8").length, 40000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates a git worktree for rw --worktree mode and cleans branch if worktree add fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pstack-worker-test-"));
    try {
      const promptFile = join(dir, "prompt.md");
      const outDir = join(dir, "out");
      writeFileSync(promptFile, "Make edit", "utf8");

      const calls = [];
      const summary = await runWorker(
        {
          provider: "agy",
          model: "gemini-4-neon-high",
          mode: "rw",
          promptFile,
          outDir,
          worktree: true,
          timeoutSec: 30,
          cwd: dir,
        },
        {
          exec: async (cmd, args, opts) => {
            calls.push({ cmd, args, opts });
            return { status: 0, signal: null, stdout: "done\n", stderr: "", error: null };
          },
        }
      );

      assert.equal(summary.status, "ok");
      assert.equal(calls.length, 2);
      assert.equal(calls[0].cmd, "git");
      assert.deepEqual(calls[0].args.slice(0, 3), ["worktree", "add", "-b"]);
      assert.equal(calls[1].cmd, "agy");
      assert.equal(calls[1].opts.cwd, summary.worktree);
      assert.match(summary.branch, /^pstack-worker\/agy-/);

      const failCalls = [];
      const failedWt = await runWorker(
        {
          provider: "agy",
          model: "gemini-4-neon-high",
          mode: "rw",
          promptFile,
          outDir,
          worktree: true,
          timeoutSec: 30,
          cwd: dir,
        },
        {
          exec: async (cmd, args) => {
            failCalls.push({ cmd, args });
            return { status: 128, signal: null, stdout: "", stderr: "already exists", error: null };
          },
        }
      );
      assert.equal(failedWt.status, "error");
      assert.equal(failCalls.length, 2);
      assert.deepEqual(failCalls[1].args.slice(0, 2), ["branch", "-D"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Covers only the new multi-provider script contracts; PSTACK_SESSION_HOOK=off
// stays in tests/generate.test.mjs and body-size stays in tests/poteto-mode-compaction-cut.test.mjs.
describe("skill contracts", () => {
  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

  it("references existing worker scripts", () => {
    assert.equal(existsSync(join(repoRoot, "plugins/pstack/scripts/detect-models.mjs")), true);
    assert.equal(existsSync(join(repoRoot, "plugins/pstack/scripts/dispatch-worker.mjs")), true);
  });

  it("setup-pstack documents detect-models, provider:model, and optional agy effort", () => {
    const text = readFileSync(join(repoRoot, "plugins/pstack/skills/setup-pstack/SKILL.md"), "utf8");
    const step1 = text.slice(text.indexOf("### 1. Detect available models"), text.indexOf("### 2."));
    const step3 = text.slice(text.indexOf("### 3. Map and confirm"), text.indexOf("### 4."));
    const step5 = text.slice(text.indexOf("### 5. Validate"), text.indexOf("### 6."));

    assert.match(step1, /scripts\/detect-models\.mjs/);
    assert.match(step1, /inherit-parent/);
    assert.match(step1, /`auto`/);
    assert.match(step3, /provider:model/);
    assert.match(step3, /agy:.*optional|optional.*agy/i);
    assert.match(step5, /detected\[provider\]/);
    assert.match(step5, /detected\.claude/);
  });

  it("poteto-mode documents dispatch-worker routing and fail-loud behavior", () => {
    const text = readFileSync(join(repoRoot, "plugins/pstack/skills/poteto-mode/SKILL.md"), "utf8");
    assert.match(text, /scripts\/dispatch-worker\.mjs/);
    assert.match(text, /--mode rw --worktree/);
    assert.match(text, /--mode ro/);
    assert.match(text, /Never silently fall back/i);
  });
});
