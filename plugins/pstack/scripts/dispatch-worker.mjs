#!/usr/bin/env node
// Dispatch a single headless worker to a non-Claude provider CLI (v1: agy).
// Writes report + log files under --out-dir and prints a short JSON summary.
// Fails loud on any error or timeout; never falls back to another provider/model.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_TIMEOUT_SEC = 300;
const MAX_TIMEOUT_MS = 2147483647;
const MAX_BUFFER_BYTES = 20 * 1024 * 1024;
const SAFE_WIN_PRINT_ARG_LEN = 16000;

export function isEntryPoint(metaUrl, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

export function decodePromptBuffer(buf) {
  let text;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    text = buf.subarray(2).toString("utf16le");
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    text = swapped.toString("utf16le");
  } else if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    text = buf.subarray(3).toString("utf8");
  } else {
    text = buf.toString("utf8");
  }
  if (text.includes("\u0000")) {
    return { ok: false, error: "prompt-file contains null bytes (unsupported binary encoding)" };
  }
  return { ok: true, text };
}

export function buildAgyArgs({ model, mode, prompt, timeoutSec }) {
  const isRw = mode === "rw";
  const args = [];
  // agy disables --mode plan when --disable-slash-commands is set.
  if (isRw) args.push("--disable-slash-commands");
  args.push(
    "--model",
    model,
    "--mode",
    isRw ? "accept-edits" : "plan",
    "--print-timeout",
    `${timeoutSec}s`,
    "--output-format",
    "text",
    `--print=${prompt}`,
  );
  return args;
}

export const ADAPTERS = {
  agy: {
    command: "agy",
    buildArgs: buildAgyArgs,
  },
};

export function parseArgs(argv) {
  const opts = {
    provider: null,
    model: null,
    mode: "ro",
    promptFile: null,
    outDir: null,
    worktree: false,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    cwd: process.cwd(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--worktree") {
      opts.worktree = true;
    } else if (arg === "--provider" && argv[i + 1]) {
      opts.provider = argv[++i];
    } else if (arg === "--model" && argv[i + 1]) {
      opts.model = argv[++i];
    } else if (arg === "--mode" && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (arg === "--prompt-file" && argv[i + 1]) {
      opts.promptFile = argv[++i];
    } else if (arg === "--out-dir" && argv[i + 1]) {
      opts.outDir = argv[++i];
    } else if (arg === "--timeout-sec" && argv[i + 1]) {
      opts.timeoutSec = Number(argv[++i]);
    } else if (arg === "--cwd" && argv[i + 1]) {
      opts.cwd = argv[++i];
    } else {
      return { ok: false, error: `unknown or incomplete argument: ${arg}` };
    }
  }

  if (!opts.provider) return { ok: false, error: "missing --provider" };
  if (!ADAPTERS[opts.provider]) {
    return {
      ok: false,
      error: `unsupported provider "${opts.provider}" (supported: ${Object.keys(ADAPTERS).join(", ")})`,
    };
  }
  if (!opts.model) return { ok: false, error: "missing --model" };
  if (opts.mode !== "ro" && opts.mode !== "rw") {
    return { ok: false, error: `invalid --mode "${opts.mode}" (expected: ro or rw)` };
  }
  if (!opts.promptFile) return { ok: false, error: "missing --prompt-file" };
  if (!opts.outDir) return { ok: false, error: "missing --out-dir" };
  if (!Number.isFinite(opts.timeoutSec) || opts.timeoutSec <= 0) {
    return { ok: false, error: `invalid --timeout-sec "${opts.timeoutSec}"` };
  }
  if (opts.worktree && opts.mode !== "rw") {
    return { ok: false, error: "--worktree is only valid with --mode rw" };
  }

  return { ok: true, opts };
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process already exited.
  }
}

function defaultExec(command, args, { cwd, timeoutMs } = {}) {
  return new Promise((resolvePromise) => {
    let settled = false;
    let timedOut = false;
    let bufferOverflow = false;
    const stdoutChunks = [];
    const stderrChunks = [];
    let totalBytes = 0;

    let child;
    try {
      child = spawn(command, args, {
        cwd,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolvePromise({
        status: null,
        signal: null,
        stdout: "",
        stderr: "",
        error: err.message,
      });
      return;
    }

    const clampedTimeout =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? Math.min(timeoutMs, MAX_TIMEOUT_MS)
        : 0;

    const timer =
      clampedTimeout > 0
        ? setTimeout(() => {
            timedOut = true;
            killProcessTree(child.pid);
          }, clampedTimeout)
        : null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise(result);
    };

    const appendChunk = (target, chunk) => {
      if (bufferOverflow) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BUFFER_BYTES) {
        bufferOverflow = true;
        killProcessTree(child.pid);
        return;
      }
      target.push(chunk);
    };

    child.stdout.on("data", (chunk) => appendChunk(stdoutChunks, chunk));
    child.stderr.on("data", (chunk) => appendChunk(stderrChunks, chunk));

    child.on("error", (err) => {
      finish({
        status: null,
        signal: null,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        error: `spawn ${command} ${err.code || err.message}`,
      });
    });

    child.on("close", (code, signal) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      let error = null;
      if (timedOut) {
        error = `spawn ${command} ETIMEDOUT`;
      } else if (bufferOverflow) {
        error = `spawn ${command} ENOBUFS`;
      }
      finish({
        status: typeof code === "number" ? code : null,
        signal: signal || null,
        stdout,
        stderr,
        error,
      });
    });
  });
}

async function createWorktree(repoCwd, outDir, provider, exec) {
  const suffix = `${Date.now()}-${randomBytes(3).toString("hex")}`;
  const branch = `pstack-worker/${provider}-${suffix}`;
  const worktreePath = join(outDir, "worktree");
  const res = await exec("git", ["worktree", "add", "-b", branch, worktreePath, "HEAD"], {
    cwd: repoCwd,
    timeoutMs: 30000,
  });
  if (res.error || res.status !== 0) {
    // Clean up empty branch if worktree creation failed after branching.
    await exec("git", ["branch", "-D", branch], { cwd: repoCwd, timeoutMs: 10000 });
    return {
      ok: false,
      error: res.error || res.stderr.trim() || `git worktree add exited with ${res.status}`,
      worktreePath: null,
      branch: null,
    };
  }
  return { ok: true, error: null, worktreePath, branch };
}

function escapeEstimate(str) {
  let len = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    len += ch === '"' || ch === "\\" ? 2 : 1;
  }
  return len;
}

export async function runWorker(opts, { exec = defaultExec } = {}) {
  const outDir = resolve(opts.outDir);
  const repoCwd = resolve(opts.cwd);
  const reportPath = join(outDir, "report.md");
  const logPath = join(outDir, "worker.log");

  const summary = {
    status: "error",
    provider: opts.provider,
    model: opts.model,
    mode: opts.mode,
    worktree: null,
    branch: null,
    reportPath,
    logPath,
    exitCode: 1,
    error: null,
  };

  try {
    mkdirSync(outDir, { recursive: true });
    rmSync(reportPath, { force: true });
  } catch (err) {
    summary.error = `failed to prepare out-dir: ${err.message}`;
    return summary;
  }

  if (!existsSync(repoCwd) || !statSync(repoCwd).isDirectory()) {
    summary.error = `cwd does not exist or is not a directory: ${repoCwd}`;
    writeFileSync(logPath, `ERROR: ${summary.error}\n`, "utf8");
    return summary;
  }

  let prompt;
  try {
    const decoded = decodePromptBuffer(readFileSync(resolve(opts.promptFile)));
    if (!decoded.ok) {
      summary.error = decoded.error;
      writeFileSync(logPath, `ERROR: ${summary.error}\n`, "utf8");
      return summary;
    }
    prompt = decoded.text;
  } catch (err) {
    summary.error = `failed to read prompt-file: ${err.message}`;
    writeFileSync(logPath, `ERROR: ${summary.error}\n`, "utf8");
    return summary;
  }

  let promptToPass = prompt;
  let promptCopyPath = null;
  if (process.platform === "win32" && escapeEstimate(prompt) > SAFE_WIN_PRINT_ARG_LEN) {
    promptCopyPath = join(outDir, "prompt.md");
    writeFileSync(promptCopyPath, prompt, "utf8");
    promptToPass = `Read and follow all instructions in ${promptCopyPath}`;
  }

  let workerCwd = repoCwd;
  if (opts.worktree) {
    const wt = await createWorktree(repoCwd, outDir, opts.provider, exec);
    if (!wt.ok) {
      summary.error = `failed to create worktree: ${wt.error}`;
      writeFileSync(logPath, `ERROR: ${summary.error}\n`, "utf8");
      return summary;
    }
    summary.worktree = wt.worktreePath;
    summary.branch = wt.branch;
    workerCwd = wt.worktreePath;
  }

  const adapter = ADAPTERS[opts.provider];
  const args = adapter.buildArgs({
    model: opts.model,
    mode: opts.mode,
    prompt: promptToPass,
    timeoutSec: opts.timeoutSec,
  });

  const startedAt = new Date().toISOString();
  const timeoutMs = Math.min((opts.timeoutSec + 15) * 1000, MAX_TIMEOUT_MS);
  const res = await exec(adapter.command, args, {
    cwd: workerCwd,
    timeoutMs,
  });

  const logBody = [
    `startedAt: ${startedAt}`,
    `provider: ${opts.provider}`,
    `model: ${opts.model}`,
    `mode: ${opts.mode}`,
    `cwd: ${workerCwd}`,
    `worktree: ${summary.worktree || "(none)"}`,
    `branch: ${summary.branch || "(none)"}`,
    promptCopyPath ? `promptFileCopy: ${promptCopyPath}` : null,
    `exitCode: ${res.status}`,
    `signal: ${res.signal || "(none)"}`,
    res.error ? `spawnError: ${res.error}` : null,
    "--- STDOUT ---",
    res.stdout,
    "--- STDERR ---",
    res.stderr,
  ]
    .filter((line) => line !== null)
    .join("\n");

  writeFileSync(logPath, `${logBody}\n`, "utf8");
  writeFileSync(reportPath, res.stdout, "utf8");

  if (res.error) {
    summary.exitCode = res.status && res.status !== 0 ? res.status : 1;
    summary.error = res.error;
    return summary;
  }
  if (res.signal) {
    summary.exitCode = res.status && res.status !== 0 ? res.status : 1;
    summary.error = `worker terminated by signal ${res.signal}`;
    return summary;
  }
  if (res.status !== 0) {
    summary.exitCode = res.status !== null ? res.status : 1;
    const stderrTail = res.stderr.trim().split(/\r?\n/).slice(-3).join(" | ");
    summary.error = stderrTail || `worker exited with code ${res.status}`;
    return summary;
  }

  summary.status = "ok";
  summary.exitCode = 0;
  return summary;
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stdout.write(
      `${JSON.stringify({ status: "error", exitCode: 1, error: parsed.error }, null, 2)}\n`
    );
    process.exit(1);
  }
  const summary = await runWorker(parsed.opts);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.exit(summary.status === "ok" ? 0 : summary.exitCode || 1);
}
