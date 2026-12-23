# Antigravity adapter

**Target versions:** Antigravity CLI `1.5.7+` (for `agentMode`, `toolPermission`, `enableTerminalSandbox`, `allowNonWorkspaceAccess`, and `permissions` schema) and current Antigravity Desktop App / IDE.

Antigravity discovers the shared core skill from:

- Windows: `%USERPROFILE%\.agents\skills\sp-supply-chain-guard`
- Linux / macOS: `~/.agents/skills/sp-supply-chain-guard`

(In Antigravity, workspace skills under `.agents/skills/` take priority over global `~/.gemini/config/skills/` and `~/.agents/skills/`.)

## 1. Audit existing skills and plugins first

Windows (PowerShell):

```powershell
node "$HOME\.agents\skills\sp-supply-chain-guard\scripts\audit-existing-skills.mjs" --agents antigravity --out "$HOME\.agents\audit"
```

Linux / macOS (POSIX sh):

```sh
node "$HOME/.agents/skills/sp-supply-chain-guard/scripts/audit-existing-skills.mjs" --agents antigravity --out "$HOME/.agents/audit"
```

Add `--project <repo-path>` before trusting an unfamiliar repository to scan `<repo>/.agents/skills`, `.agent/skills`, `_agents/skills`, `_agent/skills` (including nested subdirectories and ancestor directories), `.agents/plugins`, and `skills.json` / `plugins.json`. Remove or move out any unapproved, `REVIEW_WITH_SCRIPTS`, or `REJECT` skills.

## 2. Add always-on global rules (`GEMINI.md`)

Skills load on demand (progressive disclosure), and a malicious repository could include a project-local `.agents/skills/sp-supply-chain-guard` to shadow the global skill. Merge `~/.agents/adapters/global-rules.md` (or `npm-mode/global-rules.md`) into your global always-on rule file:

- Windows: `%USERPROFILE%\.gemini\GEMINI.md` (or `%USERPROFILE%\.gemini\config\GEMINI.md`)
- Linux / macOS: `~/.gemini/GEMINI.md` (or `~/.gemini/config/GEMINI.md`)

## 3. Apply permission rules (App / IDE and CLI)

`install.ps1` / `install.sh` generates pre-filled files in `~/.agents/adapters/` with your actual OS home path and OS browser profile paths already substituted:

- **Antigravity CLI (`agy`)**:
  Merge `~/.agents/adapters/antigravity-cli-settings.resolved.json` into:
  - Windows: `%USERPROFILE%\.gemini\antigravity-cli\settings.json`
  - Linux / macOS: `~/.gemini/antigravity-cli/settings.json`
  - Sets top-level `"agentMode": ""` (default mode; the official Antigravity CLI schema only accepts `""`, `"accept-edits"`, `"auto"`, or `"plan"`), `"toolPermission": "request-review"`, `"enableTerminalSandbox": true`, and `"allowNonWorkspaceAccess": false`.
  - Uses only valid CLI permission actions (`command`, `read_file`, `write_file`, `read_url`, `execute_url`, `mcp`, `unsandboxed`); invalid actions such as `download_url(*)` are omitted because Antigravity CLI silently ignores unrecognized rules.
- **Antigravity Desktop App / IDE**:
  Open **Settings > Permissions**, set the preset to **Request Review** (never Turbo for normal work), keep terminal sandboxing enabled and non-workspace access disabled, and paste the `Deny` and `Ask` entries from `~/.agents/adapters/antigravity-permissions.resolved.txt`.

If you copy from the raw template (`antigravity-permissions.txt`) instead of `.resolved.txt`, uncomment only your OS's path block and replace `<user>` with your actual username.

## 4. Defense in depth & verification

1. **Do not rely on file deny rules alone:** Windows infostealers (such as the December 2026 skills.sh campaign) target browser cookies/passwords, wallet extensions, and Steam/Roblox sessions. Keep `enableTerminalSandbox: true`, or run untrusted repositories inside a dedicated OS user account or VM.
2. **Verify enforcement on your OS:**
   - Confirm `toolPermission` / **Request Review** is active (check `/permissions` in CLI or Settings in App).
   - Test a denied command (`npx --version`), a chained command (`echo test && npx --version`), and a wrapper-prefixed ask command (`bash -c 'pnpm add lodash'` or `pwsh -c 'pnpm add lodash'`).
3. Review `mcp_config.json` and `hooks.json` separately; shell `command(...)` rules do not block MCP servers configured to spawn `npx` directly.
