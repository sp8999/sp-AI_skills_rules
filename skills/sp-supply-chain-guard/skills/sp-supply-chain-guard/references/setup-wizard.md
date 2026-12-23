# Setup wizard

Use this only when the user invokes setup, install, configure, onboarding, or allowlist selection for this skill. Do not read adapter files for unselected agents.

## UI rule

Use the harness's native choice UI when available. Do not ask these as free-form prose if a choice tool exists.

- Antigravity: `ask_question` with `is_multi_select` where noted.
- OpenCode 1 / 2: `question` tool; set multiple selection where noted.
- Claude Code: `AskUserQuestion`; it supports up to 4 options per question, so split the agent list into two questions if needed.
- Codex: `request_user_input` if available in the current surface.
- Fallback: numbered options in chat, one question at a time. Accept replies like `1,3` or the option labels.

Keep each question short. Mark the recommended option first or with `(Recommended)` where the UI supports it.

## Questions

First detect the OS from the environment when possible. Do not ask if it is obvious.

- Windows: use `install.ps1 -Agents ...` (`-WhatIf` to preview; `-Force` if updating an existing install) and PowerShell paths.
- Linux / macOS: use `sh ./install.sh --agents ...` (`--dry-run` to preview; `--force` if updating an existing install) and POSIX paths.
- If the OS cannot be determined, ask one single-select question: Windows / Linux / macOS.

### 1. Agents (multi-select)

Question: Which agents do you actually use? Only selected agents will be installed, audited, and read.

Options:

- Antigravity
- OpenCode 1
- OpenCode 2
- Codex
- Claude Code

If the UI limits options to 4, ask first: Antigravity / OpenCode 1 / OpenCode 2 / Codex+Claude details. If the last is chosen, ask a follow-up multi-select: Codex / Claude Code / Both.

### 2. Package manager mode (single-select)

Question: Which package-manager mode should be the default?

Options:

- pnpm (Recommended)
- npm
- Ask per project

Meaning:

- pnpm: default adapters and `global-rules.md`; `npm`, `pnpm dlx`, and `pnpm create` are hard-denied, and npm-written docs are translated to pnpm.
- npm: npm-mode adapters and `npm-mode/global-rules.md`; `npm ci/install/i/add/update/exec/x` and bare `npm init` ask, while `npx`/`pnpx`/`bunx`/`uvx`/`pipx`/`npm create`/`npm init <pkg>`/`pnpm dlx`/`pnpm create` stay hard-denied.
- Ask per project: install pnpm adapters by default, and stop to let the user switch to npm mode or run a manual exception when a project is clearly npm-based.

### 3. Existing skills audit (single-select)

Question: Audit existing skills now before allowlisting?

Options:

- Audit now (Recommended)
- Audit now (including current project folder)
- Audit later
- Skip audit

If audit now, run `scripts/audit-existing-skills.mjs` with only the selected agents (add `--project <path>` if the user chose project audit). Show the evaluation report before changing allowlists.

### 4. Skill policy (single-select)

Question: How should existing skills be handled after audit?

Options:

- Ask, then allowlist approved Markdown skills (Recommended)
- Strict: block all except prompting for this guard
- Report only, change nothing

Policy notes by harness:

- Always-on global rules: for every selected agent, also plan merging `global-rules.md` (or `npm-mode/global-rules.md`) into its global instructions file (`~/.gemini/GEMINI.md`, `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`) so core protections apply even when no skill is loaded.
- Same-name shadowing defense: `sp-supply-chain-guard` defaults to `ask` in Claude Code and OpenCode adapters so an unaudited repository cannot silently load a malicious project-local skill.
- OpenCode 1 / 2: both pnpm mode and npm mode include `*-existing-skills-ask.jsonc` (ask) and `opencode-v*.jsonc` (strict). OpenCode also loads `~/.claude/skills`, `<repo>/.claude/skills`, and custom `skills` entries in `opencode.json(c)`.
- Claude Code: sets `disableSkillShellExecution: true`, `Skill(*)` to `ask`, and both `Bash(...)` and `PowerShell(...)` rules. Remind the user that `disableAllHooks` needs `--settings '{"disableAllHooks": true}'` (or Managed Settings) for untrusted repositories.
- Antigravity: use `antigravity-cli-settings.resolved.json` (CLI `1.5.7+`, top-level `toolPermission` / `agentMode` / `enableTerminalSandbox`) and/or `antigravity-permissions.resolved.txt` (Desktop App / IDE).
- Codex: copy `codex-execpolicy.rules` (or `npm-mode/codex-execpolicy.rules`) to `~/.codex/rules/sp-supply-chain-guard.rules` for command-level `forbidden`/`prompt` enforcement, merge `codex-permission-profile.toml` (recommended where Permission Profiles are supported) or `codex-config.toml` into `~/.codex/config.toml`, and use `[[skills.config]]` with the absolute path to `SKILL.md` (or `name`) to disable unapproved skills.

### 5. Apply method (single-select)

Question: After I show the plan, how should changes be applied?

Options:

- Show plan, then apply after confirmation (Recommended)
- Show plan only
- Apply selected adapters automatically

Even with automatic apply, never allowlist `REJECT` or unreviewed `REVIEW_WITH_SCRIPTS` skills, and never edit config before showing which files will change.

## After answers

1. Summarize the selected agents, package-manager mode, audit choice, skill policy, and apply method.
2. Preview installer changes with `-WhatIf` / `--dry-run` first if an existing install is present, and never wipe user-owned files in `~/.agents/adapters`.
3. Read or copy only the selected agents' adapters (including `global-rules.md` / `npm-mode/global-rules.md`).
4. If audit was selected, run the audit for selected agents only and show `SELF_GUARD` / `PASS_MD_ONLY` / `REVIEW` / `REVIEW_WITH_SCRIPTS` / `REJECT` results.
5. Keep `SELF_GUARD` installed (with skill loading on `ask` by default). Ask allowlist choices with multi-select UI:
   - `PASS_MD_ONLY` skills: multi-select allowlist candidates (mention any external URLs found).
   - `REVIEW` Markdown skills: separate multi-select only after explaining the raw-source review points (symlinks, flat files, hidden HTML comments, `package.json`, `npx`/install/runtime command mentions).
   - `REVIEW_WITH_SCRIPTS` skills: **do not** offer as default allowlist candidates; explain that bundled scripts violate the Markdown-only policy and recommend quarantine or Markdown-only extraction.
   - `REJECT` skills: do not offer allowlisting.
6. Show the exact config files and global `GEMINI.md`/`CLAUDE.md`/`AGENTS.md` files to change and the resulting allowlist.
7. Apply only according to the chosen apply method.
8. Remind the user to run the platform-specific verification tests from `README.md` and to use OS sandboxing / separate OS user / VM for untrusted repositories.

## Token-saving rule

Do not load this wizard for ordinary dependency or security questions. Do not read unselected agents' adapters, skill folders, or config. The wizard exists so the user can click choices instead of typing commands or reading every adapter.
