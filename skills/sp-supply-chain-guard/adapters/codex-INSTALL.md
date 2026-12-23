# Codex adapter

Codex reads the shared core skill from:

- Windows: `%USERPROFILE%\.agents\skills\sp-supply-chain-guard`
- Linux / macOS: `~/.agents/skills/sp-supply-chain-guard`

(Codex also checks `$CODEX_HOME/skills` — default `~/.codex/skills` — `/etc/codex/skills` on Unix, and ancestor/project `.agents/skills` / `.codex/skills`, where project skills can shadow global skills.)

## 1. Audit existing skills first

Audit `~/.agents/skills`, `$CODEX_HOME/skills` (`~/.codex/skills`), and `/etc/codex/skills` before enabling or keeping skills:

Windows (PowerShell):

```powershell
node "$HOME\.agents\skills\sp-supply-chain-guard\scripts\audit-existing-skills.mjs" --agents codex --out "$HOME\.agents\audit"
```

Linux / macOS (POSIX sh):

```sh
node "$HOME/.agents/skills/sp-supply-chain-guard/scripts/audit-existing-skills.mjs" --agents codex --out "$HOME/.agents/audit"
```

Add `--project <repo-path>` before working in an unfamiliar repository to scan project-root, nested subdirectory, and ancestor `.agents/skills` and `.codex/skills` (plus project `.codex/rules/*.rules`, `.codex/config.toml`, and `AGENTS.md` auto-context risks).

## 2. Add always-on global rules (`AGENTS.md`)

Merge `~/.agents/adapters/global-rules.md` (or `npm-mode/global-rules.md`) into your global Codex instructions file so core guardrails apply every turn even when no skill is activated:

- Windows: `%USERPROFILE%\.codex\AGENTS.md` (or `$CODEX_HOME\AGENTS.md`)
- Linux / macOS: `~/.codex/AGENTS.md` (or `$CODEX_HOME/AGENTS.md`)

## 3. Install command-level execpolicy rules (`~/.codex/rules/`)

`codex-config.toml` alone only sandboxes network/writes and does **not** auto-deny local command invocations like `npx --version`. Copy the shipped Starlark execpolicy file (`codex-execpolicy.rules`, or `npm-mode/codex-execpolicy.rules` in npm mode) into your global Codex rules folder:

- Windows: `%USERPROFILE%\.codex\rules\sp-supply-chain-guard.rules`
- Linux / macOS: `~/.codex/rules/sp-supply-chain-guard.rules`

Verify with `codex execpolicy check` (or test `npx --version` in a new Codex session to confirm it is blocked as `forbidden`). Never add `decision = "allow"` to `.rules` files unless intentional, because Codex runs `allow` rules outside the sandbox.

## 4. Merge Permission Profile (recommended) or `codex-config.toml`, and disable unapproved skills

Merge into your Codex user config (`%USERPROFILE%\.codex\config.toml` on Windows, `~/.codex/config.toml` on Linux / macOS, honoring `$CODEX_HOME`):

- **Recommended (current Codex builds with Permission Profiles):** Merge `~/.agents/adapters/codex-permission-profile.toml`. This enforces workspace-write sandboxing, `network.enabled = false`, **and** filesystem `deny` rules for `~/.ssh`, `~/.aws`, `~/.npmrc`, `~/.git-credentials`, `~/.netrc`, `~/.pypirc`, `~/.cargo`, `~/.config/gh`, `~/.kube`, `~/.docker`, `~/.gnupg`, `~/.config/gcloud`, and browser/keychain stores (`"~/Library/Safari" = "deny"`, Chrome, Edge, Firefox, Keychains). Do **not** mix `default_permissions` with legacy `sandbox_mode` in the same `config.toml`.
- **Legacy fallback:** On older Codex builds without Permission Profiles, merge `~/.agents/adapters/codex-config.toml` (`approval_policy = "on-request"`, `sandbox_mode = "workspace-write"`, `network_access = false`).

For skills the user does not approve, disable them in `~/.codex/config.toml` or move them out of skill directories. Per Codex's official configuration specification, `skills.config[].path` must be the **absolute path to the `SKILL.md` file itself** (not only the directory), or use `name`:

Windows example:

```toml
[[skills.config]]
path = "C:\\Users\\<user>\\.agents\\skills\\<skill-name>\\SKILL.md"
enabled = false
```

Linux / macOS example:

```toml
[[skills.config]]
path = "/home/<user>/.agents/skills/<skill-name>/SKILL.md" # macOS: /Users/<user>/...
enabled = false
```

Or by skill name (where supported by your Codex build):

```toml
[[skills.config]]
name = "<skill-name>"
enabled = false
```

Notes:

- Do not trust unfamiliar projects. Project `.codex/config.toml`, `.codex/rules/*.rules`, MCP configs, and project `.agents/skills` should be audited with `--project` before use.
- Note that `execpolicy` `prefix_rule` matches direct command prefixes; shell wrappers (`bash -lc ...`) or env-prefixed commands still rely on Codex's sandbox (`network.enabled = false` + filesystem `deny`). For untrusted repositories, pair Codex settings with a separate OS user or VM.
