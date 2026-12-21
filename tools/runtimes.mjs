// Registry of every runtime pstack ships to. Only Claude Code is supported here.
import { CLAUDE_CODE } from "./harnesses/claude.mjs";
import {
  obligationFaults,
  registryFaults as checkRegistry,
  renderWakeUpVerdicts,
  SESSION_HOOK_OFF_FORMS,
  WAKE_UP_ANSWERS,
  WINDOWS_COMMAND_FORMS,
  WINDOWS_HOOK_FORMS,
  windowsSessionStart,
} from "./harnesses/obligations.mjs";
import { roleSkills, SESSION_START_STATUS } from "./harnesses/shared.mjs";

export {
  CLAUDE_CODE,
  obligationFaults,
  renderWakeUpVerdicts,
  roleSkills,
  SESSION_HOOK_OFF_FORMS,
  SESSION_START_STATUS,
  WAKE_UP_ANSWERS,
  WINDOWS_COMMAND_FORMS,
  WINDOWS_HOOK_FORMS,
  windowsSessionStart,
};

export const RUNTIMES = [];

export const OBLIGED = [CLAUDE_CODE];

export const runtimeById = (id) => OBLIGED.find((subject) => subject.id === id);

export const registryFaults = (subjects = OBLIGED, profiles) => checkRegistry(subjects, profiles);

export const PLATFORM_ADAPTATION_OPEN = "These skills use Claude Code tool names";

export function platformAdaptation() {
  return (
    `${PLATFORM_ADAPTATION_OPEN} (the \`Skill\` tool, the \`Agent\` tool, \`AskUserQuestion\`) and the Claude model names ` +
    "the `Agent` tool accepts, as each Models section lists them. On Claude Code they work as written."
  );
}

const englishList = (items, conj = "and") =>
  items.length <= 1 ? (items[0] ?? "") : items.length === 2 ? `${items[0]} ${conj} ${items[1]}` : `${items.slice(0, -1).join(", ")}, ${conj} ${items.at(-1)}`;

export function autoRoutingRuntimesSentence() {
  const names = OBLIGED.filter((r) => ["hook", "module", "prompt"].includes(r.routing)).map((r) => r.name);
  return `pstack provides automatic routing on ${englishList(names)}.`;
}

export function sessionHookRuntimesSentence() {
  const plugins = OBLIGED.filter((r) => r.sessionHookOff.form !== "none").map((r) => r.name);
  return `The \`session hook\` line applies to the ${englishList(plugins)} plugin.`;
}

export function envOptOutPhrase() {
  return "on Claude Code";
}

export function envOptOutSheetOnlyClause() {
  return "";
}

export function envOptOutSheetSentence() {
  return "Setting `PSTACK_SESSION_HOOK=off` in the environment also keeps the hook off on Claude Code.";
}

export const declaredUnknowns = () =>
  OBLIGED.flatMap((subject) => [
    ...(subject.windowsHook?.form === "unknown" ? [`${subject.name}: windowsHook: ${subject.windowsHook.why}`] : []),
    ...(subject.reflect?.unknown !== undefined ? [`${subject.name}: reflect: ${subject.reflect.unknown}`] : []),
    ...(subject.wakeUp ?? []).filter((entry) => entry.answer === "unknown").map((entry) => `${subject.name}: wakeUp: ${entry.when}: ${entry.why}`),
  ]);

export const sessionHookOffIn = (tests) =>
  OBLIGED.filter(({ sessionHookOff: off }) => off?.cases === tests || off?.windowsCases === tests).map((subject) => subject.name);

export const sheetReadersIn = (tests) =>
  OBLIGED.flatMap((subject) =>
    (Array.isArray(subject.sheetReaders) ? subject.sheetReaders : [])
      .filter((reader) => reader.cases === tests || reader.windowsCases === tests)
      .map((reader) => ({ runtime: subject.name, file: reader.file })),
  );
