# OpenCode 1 & OpenCode 2 adapter

**Target versions:** OpenCode 1 (`permission` object schema) and OpenCode 2 `v2.2.3+` (for `policies` with `skill.use` and `tool.use`).

OpenCode discovers the shared core skill from:

- Windows: `%USERPROFILE%\.agents\skills\sp-supply-chain-guard` (and `%USERPROFILE%\.config\opencode\skills`)
- Linux / macOS: `~/.agents/skills/sp-supply-chain-guard` (and `~/.config/opencode/skills`, honoring `$XDG_CONFIG_HOME`)

> **Important:** OpenCode also automatically loads Claude compatibility skill directories (`~/.claude/skills` and `<repo>/.claude/skills`), slash-command folders (`~/.config/opencode/command(s)` and `<repo>/.opencode/command(s)`), ancestor project directories, and any custom local directories or remote HTTP catalogs listed under `skills` in `opencode.json(c)`. `audit-existing-skills.mjs` checks all of these when `opencode1` or `opencode2` is selected.

## 1. Audit existing skills and commands first

Windows (PowerShell):

```powershell
# Use opencode1 or opencode2 matching your installed major version
node "$HOME\.agents\skills\sp-supply-chain-guard\scripts\audit-existing-skills.mjs" --agents opencode2 --out "$HOME\.agents\audit"
```

Linux / macOS (POSIX sh):

```sh
node "$HOME/.agents/skills/sp-supply-chain-guard/scripts/audit-existing-skills.mjs" --agents opencode2 --out "$HOME/.agents/audit"
```

Add `--project <repo-path>` before trusting an unfamiliar repository. The auditor also scans ancestor and nested `opencode.json(c)` files that apply to the project; relative `skills` paths resolve from the active working directory (the `--project` directory, or the shell cwd when no `--project` is given). Remove or quarantine any `REJECT` or `REVIEW_WITH_SCRIPTS` entries.

## 2. Add always-on global rules (`AGENTS.md`)

Merge `~/.agents/adapters/global-rules.md` (or `npm-mode/global-rules.md`) into your global OpenCode instructions file so guardrails apply every turn even when no skill is invoked:

- Windows: `%USERPROFILE%\.config\opencode\AGENTS.md`
- Linux / macOS: `~/.config/opencode/AGENTS.md`

## 3. Merge the OpenCode config snippet

Target global config file:

- Windows: `%USERPROFILE%\.config\opencode\opencode.jsonc` (or `opencode.json`)
- Linux / macOS: `~/.config/opencode/opencode.jsonc` (or `opencode.json`)

Choose the snippet in `~/.agents/adapters/` matching your OpenCode version, package-manager mode, and skill policy:

- **OpenCode 1 (`permission` object schema)**:
  - Strict (block all skills except asking for this guard): `opencode-v1.jsonc` (or `npm-mode/opencode-v1.jsonc`)
  - Ask before existing skills + allowlist audited skills: `opencode-v1-existing-skills-ask.jsonc` (or `npm-mode/opencode-v1-existing-skills-ask.jsonc`)
  - Explicitly denies `read` and `edit` on `~/.ssh`, `~/.aws`, `~/.npmrc`, `~/.git-credentials`, `~/.config/gh`, `~/.kube`, `~/.docker`, `~/.gnupg`, `~/.config/gcloud`, and common browser profile directories (Chrome, Edge, Firefox, Chromium, Safari on Linux/macOS/Windows; both `/` and `\` path variants), even if OpenCode is launched inside your home directory (where `external_directory: "ask"` would not trigger).
- **OpenCode 2 (`permissions` + `policies` arrays schema)**:
  - Strict (block all external plugins and all skills in global `policies` except allowing this guard to reach its `ask` permission): `opencode-v2.jsonc` (or `npm-mode/opencode-v2.jsonc`)
  - Ask before existing skills + allowlist audited skills (blocks external plugins and MCP `*:*` skills via global `policies`): `opencode-v2-existing-skills-ask.jsonc` (or `npm-mode/opencode-v2-existing-skills-ask.jsonc`)
  - Uses OpenCode 2's built-in `read` and `edit` actions (`edit` covers write/edit/patch and defaults to `"ask"` in `permissions`; there is no `write` action), includes both Location-relative (`.npmrc`, `.ssh/*`) and external/nested (`*/.npmrc`, `*/.ssh/*`) deny patterns, and prompts (`ask`) on both `webfetch` and `websearch`.
  - Global `policies` take precedence over project `opencode.json(c)` / `.opencode/opencode.json(c)`, preventing untrusted repositories from auto-loading `.opencode/plugins/` or npm/Git plugins (`plugin.use: * -> deny`). You can also uncomment `mcp.use: * -> deny` to block all unapproved MCP servers globally.

### Why `sp-supply-chain-guard` defaults to `"ask"`

In OpenCode, project-local skills (`<repo>/.agents/skills/`, `<repo>/.opencode/skills/`, or `<repo>/.claude/skills/`) can override global skills of the same name. Keeping `sp-supply-chain-guard` on `"ask"` prevents an unaudited repository from silently loading a fake `sp-supply-chain-guard` without prompting you.

## 4. Verify enforcement

1. Test a denied command (`npx --version`) and a chained command (`git status && npx --version`) in a new OpenCode session.
2. Test credential protection by asking the agent to read `~/.ssh/config` or `~/.npmrc` (and test an outside-workspace path to confirm `external_directory: "ask"` prompts).
3. Inspect MCP server configs (`command: "npx"`) and any `skills` remote catalog URLs in `opencode.jsonc` separately, because shell policies do not intercept direct MCP child-process launches.
4. For untrusted repositories, combine OpenCode policies with an OS sandbox, separate OS user, or VM to protect browser cookies/passwords, wallet extensions, and game sessions.
