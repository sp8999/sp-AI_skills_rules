# npm mode

This package is pnpm-first by default. The default adapters hard-deny `npm` / `npx` / `pnpm dlx` / `pnpm create` and translate npm-written docs to pnpm commands.

Use npm mode only when a project or organization explicitly requires npm, for example exact `package-lock.json` reproduction, npm workspaces, `overrides`, or CI templates built around `npm ci`.

npm mode rules:

- Prefer `npm ci --ignore-scripts` when `package-lock.json` exists.
- `npm ci`, `npm install`, `npm i`, `npm add`, `npm update`, `npm exec` / `npm x`, and bare `npm init` require explicit user approval (`ask`).
- `skills add`, `npx`, `pnpx`, `bunx`, `uvx`, `pipx`, `npm create`, `npm init <initializer>`, `pnpm dlx`, `pnpm create`, `yarn`, `bun`, and shell downloaders/loaders (`curl`, `wget`, `iwr`, `irm`, `bitsadmin`, `certutil`, `mshta`, `pwsh -enc`) remain **hard-denied (`deny`)** by default. Prefer already-installed project-local binaries; if a one-off exception is truly needed, add an explicit user exception manually rather than weakening global defaults.
- Merge `npm-mode/global-rules.md` into your agent's global always-on instructions (`GEMINI.md` / `CLAUDE.md` / `AGENTS.md`).
- Review `package.json` and `package-lock.json` diffs as code.
- Do not mix npm and pnpm installs in the same working tree without telling the user.
- If lifecycle scripts are truly required, name the exact packages and get approval before allowing them.

Install with (preview with `-WhatIf` / `--dry-run`; pass `-Force` / `--force` when updating an existing installation):

Windows (PowerShell):

```powershell
.\install.ps1 -Agents antigravity,opencode2 -PackageManager npm -WhatIf
.\install.ps1 -Agents antigravity,opencode2 -PackageManager npm -Force
```

Linux / macOS (POSIX sh):

```sh
sh ./install.sh --agents antigravity,opencode2 --package-manager npm --dry-run
sh ./install.sh --agents antigravity,opencode2 --package-manager npm --force
```

Then merge the npm-mode adapter and `npm-mode/global-rules.md` for each selected agent instead of the default pnpm adapter. For OpenCode 1 / 2, both strict (`opencode-v*.jsonc`) and existing-skills-preserving (`opencode-v*-existing-skills-ask.jsonc`) variants are provided.
