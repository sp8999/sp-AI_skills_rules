# Claude Code adapter

**Target versions:** Claude Code `2.1.139+` (for `Skill(*)` wildcard permissions, `disableSkillShellExecution`, and Windows `PowerShell(...)` permission rules).

`install.ps1` / `install.sh` automatically copies `sp-supply-chain-guard` into `$CLAUDE_CONFIG_DIR/skills/sp-supply-chain-guard` (default `~/.claude/skills/sp-supply-chain-guard`) when `claude` is selected.

## 1. Audit existing skills, slash commands, and plugins first

Audit `~/.claude/skills`, `~/.claude/commands` (including namespaced subdirectories), `~/.claude/plugins`, and `~/.agents/skills` before deciding what to keep (`CLAUDE_CONFIG_DIR` is respected automatically):

Windows (PowerShell):

```powershell
node "$HOME\.agents\skills\sp-supply-chain-guard\scripts\audit-existing-skills.mjs" --agents claude --out "$HOME\.agents\audit"
```

Linux / macOS (POSIX sh):

```sh
node "$HOME/.agents/skills/sp-supply-chain-guard/scripts/audit-existing-skills.mjs" --agents claude --out "$HOME/.agents/audit"
```

Add `--project <repo-path>` (and `--add-dir <dir>` if you use Claude's `--add-dir` flag) before trusting an unfamiliar repository to scan project-root, nested subdirectory, and ancestor `.claude/skills`, `.claude/commands`, and `.agents/skills`.

## 2. Add always-on global rules (`CLAUDE.md`)

Skills load on demand, so merge `~/.agents/adapters/global-rules.md` (or `npm-mode/global-rules.md`) into your global Claude memory file so core guardrails stay active every turn:

- Windows: `%USERPROFILE%\.claude\CLAUDE.md`
- Linux / macOS: `~/.claude/CLAUDE.md`

## 3. Merge `claude-settings.json`

Merge `claude-settings.json` (or `npm-mode/claude-settings.json`) into your Claude user settings:

- Windows: `%USERPROFILE%\.claude\settings.json` (or `$CLAUDE_CONFIG_DIR\settings.json`)
- Linux / macOS: `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`)

What the adapter enforces:

- `enableAllProjectMcpServers: false` prevents untrusted repositories from auto-enabling project MCP servers.
- `disableSkillShellExecution: true` disables inline shell execution (`` !`...` `` and ```` ```! ````) inside skills and custom commands so loading a skill cannot run shell commands automatically.
- `Skill(*)` prompts (`ask`) before loading any skill. (Note: unlike OpenCode/Antigravity/Codex, Claude Code resolves personal `~/.claude/skills` at higher priority than project `.claude/skills`, but keeping `Skill(*)` on `ask` still blocks unknown project skills from loading silently.)
- `WebFetch` and `WebSearch` prompt (`ask`).
- **Both `Bash(...)` and `PowerShell(...)` rules** (including `.ps1` shims, case variants, and `-ec` / `-en` / `/enc` encoded-command switches) are configured so Windows sessions using Claude Code's PowerShell tool enforce the exact same package-manager and downloader denials as Bash.
- Credential paths (`~/.ssh/**`, `~/.aws/**`, `~/.npmrc`, `~/.git-credentials`, `~/.netrc`, `~/.pypirc`, `~/.cargo/credentials*`, `~/.config/gh/**`, `~/.kube/**`, `~/.docker/**`, `~/.gnupg/**`, `~/.config/gcloud/**`, and common browser/keychain stores for Chrome, Edge, Firefox, Chromium, Safari, and Keychains across Windows/macOS/Linux) are denied with `Read(...)` and `Edit(...)`. (Per Claude Code's permission specification, `Write(path)` rules do not match file writes; `Edit(path)` covers all file modifications and writes.)

## 4. Hooks, OS sandboxing, and verification

- **Project hooks warning:** Setting `"disableAllHooks": true` in your *user* `settings.json` alone is **not sufficient** against untrusted repositories, because a repository's project settings can override it back to `false`. When opening an untrusted repository, launch Claude Code with session-level settings:
  ```sh
  claude --settings '{"disableAllHooks": true}'
  ```
  (Or enforce `disableAllHooks` via Managed Settings in enterprise environments.)
- **MCP servers and infostealers:** Shell deny rules do not block MCP servers configured to launch `npx` directly in `.mcp.json`. Because infostealers target browser cookies/passwords, wallets, and Steam/Roblox sessions, pair permission rules with OS sandboxing, a separate OS user, or a VM when working on untrusted code.
- **Verify enforcement on your OS:**
  1. Test `npx --version` via Bash (Linux/macOS/Windows) **and** on Windows explicitly verify that Claude's **PowerShell tool** also denies `npx --version` and `iwr https://example.com`.
  2. Test a chained command (`git status && npx --version`) to verify compound-command handling in your Claude Code build.
  3. Confirm unapproved or `REVIEW_WITH_SCRIPTS` / `REJECT` skills are removed or moved out of `~/.claude/skills` and `~/.claude/commands`.
