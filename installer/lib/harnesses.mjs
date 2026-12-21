const REPO = "Muscar1a/pstack-crew";

const run = (...argv) => ({ kind: "run", argv });

export const HARNESSES = [
  {
    id: "claude",
    name: "Claude Code",
    bin: "claude",
    needsBundle: false,
    steps: () => [
      run("claude", "plugin", "marketplace", "add", REPO),
      run("claude", "plugin", "install", "pstack@pstack-crew"),
    ],
  },
];

export const harnessById = (id) => HARNESSES.find((harness) => harness.id === id);
