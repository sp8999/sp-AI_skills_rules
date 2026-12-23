# Bootstrap

This file is for the first setup only, before `sp-supply-chain-guard` is installed.
(If you suspect your machine already has untrusted skills installed, run `install.ps1` / `install.sh` and `audit-existing-skills.mjs` directly from a terminal first — see `README.md`.)

When the user asks to set up this package from the extracted folder:

1. Detect the OS. Windows uses `install.ps1`; Linux/macOS uses `sh ./install.sh`.
2. Read `skills/sp-supply-chain-guard/references/setup-wizard.md`.
3. Present the setup choices with the harness's native choice UI when available. Otherwise use numbered options.
4. After the user chooses agents and package-manager mode, show the exact installer command (including `-WhatIf` / `--dry-run` preview if an existing install may be present, or let the user inspect `install.ps1` / `install.sh` and `SHA256SUMS` first) and run the matching installer for only the selected agents. Never wipe unrelated user files in `~/.agents/adapters`.
5. Audit existing skills if selected (including `--project <path>` if the user wants the current repository audited too), show the report (`SELF_GUARD` / `PASS_MD_ONLY` / `REVIEW` / `REVIEW_WITH_SCRIPTS` / `REJECT`), and ask which `PASS_MD_ONLY` / reviewed `REVIEW` Markdown skills to allowlist. Do not offer `REVIEW_WITH_SCRIPTS` as default allowlist candidates, and never allowlist `REJECT` skills.
6. Show the exact adapter/config changes **and** the global always-on rule file (`~/.gemini/GEMINI.md`, `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or `~/.config/opencode/AGENTS.md` from `global-rules.md`) before applying them, unless the user chose automatic apply. Even with automatic apply, show which files will change first and keep `sp-supply-chain-guard` skill permission on `ask` by default.
7. Tell the user to start a new agent session if the newly installed skill or rules are not visible yet, and remind them to run the OS/platform verification tests in `README.md` (including PowerShell on Windows for Claude Code, `toolPermission` for Antigravity CLI, and `external_directory` / credential-read denials).

Do not read adapters or skill folders for unselected agents. Do not install external skills during bootstrap.
