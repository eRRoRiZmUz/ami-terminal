/** Coding assistants for the terminal. Each one signs in by itself, so Ami never sees a password or key. */
export const AIS = [
  { name: "Claude Code", from: "Anthropic", cmd: "claude", unix: "curl -fsSL https://claude.ai/install.sh | bash", windows: "irm https://claude.ai/install.ps1 | iex" },
  { name: "Codex", from: "OpenAI, ChatGPT", cmd: "codex", unix: "curl -fsSL https://chatgpt.com/codex/install.sh | sh", windows: "irm https://chatgpt.com/codex/install.ps1 | iex" },
  { name: "Antigravity", from: "Google, Gemini", cmd: "agy", unix: "curl -fsSL https://antigravity.google/cli/install.sh | bash", windows: "irm https://antigravity.google/cli/install.ps1 | iex" },
];

/** The shell has no such program. PowerShell gives no code of its own for that, only a message. */
export const notFound = (code: number | undefined, output: string) =>
  code === 127 || (code === 1 && /CommandNotFoundException|is not recognized as a name/.test(output));
