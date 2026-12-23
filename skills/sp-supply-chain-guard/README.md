# sp-supply-chain-guard

外部の Agent Skill を原則入れず、既存スキルやプロジェクト内スキルを監査してから Allowlist 化するための、`.agents` 共通配置パッケージです。

対応: Antigravity (App / IDE / CLI) / OpenCode 1 / OpenCode 2 / Codex / Claude Code  
OS: Windows / Linux / macOS  
既定: pnpm 前提。npm 前提プロジェクトでは、セットアップ時に npm モードを選んでください。

## 前提・対象バージョン

各アダプターの権限ルールはハーネスのバージョンに依存します。以下を目安に最新環境へ更新してから導入してください。

| エージェント | 前提バージョン目安 | 主な依存機能 |
| --- | --- | --- |
| Antigravity CLI (`agy`) | `1.5.7+` | トップレベル `agentMode`（既定モードは `""`） / `toolPermission` / `enableTerminalSandbox` / `allowNonWorkspaceAccess`、`execute_url` / `unsandboxed` |
| Claude Code | `2.1.139+` | `Skill(*)` ワイルドカード、`disableSkillShellExecution`、Windows の `PowerShell(...)` ルール |
| OpenCode 2 | `2.2.3+` | `policies` 配列の `skill.use` / `plugin.use` / `tool.use`、`permissions` 配列の `read` / `edit` / `websearch` |
| OpenCode 1 | `1.x` | `permission` オブジェクトの `skill` / `read` / `edit` / `bash` / `external_directory` |
| Codex CLI | 現行版 | `execpolicy`（`~/.codex/rules/*.rules`）、Permission Profiles（`codex-permission-profile.toml`）または `sandbox_mode`、`skills.config[].path`（`SKILL.md` 絶対パス） |

## 1. 手動セットアップ＆事前監査（推奨）

既に汚染されたスキルが入っているかもしれない環境で最初からエージェントを起動するリスクを避け、かつ対策ツール自体の中身を確認してから実行できるよう、**まずはターミナルから直接インストーラと監査スクリプトを実行する手順**を推奨します。

> **安全なインストーラ仕様:**
> - `install.ps1` / `install.sh` は実行開始前に同梱の `SHA256SUMS` で配布対象ファイルの整合性と**完全性**（未記載ファイルや欠落ファイルがないこと）を自動検証します。配布リリースを利用する場合は、リリースタグや外部公開署名・ハッシュと `SHA256SUMS` 自体のハッシュも照合してください（同梱の `SHA256SUMS` は無署名なので、それ単体は改ざん検知の認証にはなりません）。
> - 既存のファイルやインストールがある場合は、**`-Force` / `--force` を付けない限り上書きも削除も行わず停止**します。
> - 更新時も `~/.agents/adapters` 全体を削除することは決してなく、マニフェスト（`.sp-supply-chain-guard-manifest.txt`）で自パッケージが配置したファイルだけを管理し、既存のスキルディレクトリは `~/.agents/backups/` にバックアップします。まずは `-WhatIf` / `--dry-run` で変更予定を確認できます。

**Windows (PowerShell):**

```powershell
# 1. zip 解凍直後は Zone.Identifier によりブロックされる場合があるため必要に応じて解除
Unblock-File .\install.ps1
# 配布元が公開する SHA-256 がある場合は SHA256SUMS / install.ps1 を事前照合
Get-FileHash .\SHA256SUMS, .\install.ps1 -Algorithm SHA256

# 2. まず -WhatIf で変更予定を確認（ファイルは変更されません）
#    実行ポリシー（AllSigned / Restricted 等）で止まる場合は pwsh -ExecutionPolicy Bypass -File .\install.ps1 ... を使用
.\install.ps1 -Agents antigravity,claude -WhatIf

# 3. 使うエージェントだけ指定して配置（既存インストールを更新する場合は -Force を付与）
.\install.ps1 -Agents antigravity,claude
# npm モードの場合:
.\install.ps1 -Agents antigravity,claude -PackageManager npm

# 4. 既存スキルを読み取り専用で監査（クローン済みリポジトリも調べる場合は --project <path> を追加）
node "$HOME\.agents\skills\sp-supply-chain-guard\scripts\audit-existing-skills.mjs" --agents antigravity,claude --out "$HOME\.agents\audit"
```

**Linux / macOS (POSIX sh):**

```sh
# 1. 配布元が公開する SHA-256 がある場合は SHA256SUMS / install.sh を事前照合
sha256sum ./SHA256SUMS ./install.sh   # macOS は shasum -a 256 ./SHA256SUMS ./install.sh

# 2. まず --dry-run で変更予定を確認（zip 配布で実行ビットが落ちていても sh 経由で実行可能）
sh ./install.sh --agents antigravity,claude --dry-run

# 3. 使うエージェントだけ指定して配置（既存インストールを更新する場合は --force を付与）
sh ./install.sh --agents antigravity,claude
# npm モードの場合:
sh ./install.sh --agents antigravity,claude --package-manager npm

# 4. 既存スキルを読み取り専用で監査（クローン済みリポジトリも調べる場合は --project <path> を追加）
node "$HOME/.agents/skills/sp-supply-chain-guard/scripts/audit-existing-skills.mjs" --agents antigravity,claude --out "$HOME/.agents/audit"
```

配置後、`~/.agents/adapters/` に出力された手順書（`antigravity-INSTALL.md` / `opencode-INSTALL.md` / `codex-INSTALL.md` / `claude-INSTALL.md`）に従い、以下の **2 点** を反映してください。

1. **各エージェントの権限アダプター設定**（Antigravity 用には `<user>` と OS 別ブラウザパスを自動展開済みの `antigravity-permissions.resolved.txt` と CLI 用の `antigravity-cli-settings.resolved.json` が生成されます）
2. **グローバル常時適用ルール（`global-rules.md` / `npm-mode/global-rules.md`）** の各エージェント用グローバル指示ファイル（`~/.gemini/GEMINI.md`、`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`、`~/.config/opencode/AGENTS.md`）への追記

## 2. 対話式セットアップ（クリーンな環境・事前監査後の設定マージ向け）

事前監査済み、またはクリーンな環境で選択式ウィザードを使って設定をマージしたい場合は、解凍したフォルダで使っているエージェントを開き、こう言ってください。

```text
BOOTSTRAP.md を読んで、sp-supply-chain-guard をセットアップして
```

選択式で、使うエージェント、pnpm/npm、既存スキル監査、Allowlist、常時ルールとアダプターの適用方法を確認します。選んでいないエージェント分は読みません。インストール後にスキルやルールが見えない場合は、新しいセッションを開いてください。

## 3. 導入後の動作確認テスト（必須）

スキル本文だけではコマンド遮断は強制できません。設定をマージしたあと、新しいセッションで使うエージェントごとに必ずテストしてください。

- **共通（コマンド遮断）**:
  - 単体コマンド: `npx --version` の実行を指示し、自動拒否（Deny）されること
  - 複合コマンド: `git status && npx --version` の実行を指示し、素通りせず拒否または承認確認で止まること
- **Claude Code (Windows)**:
  - Bash だけでなく **PowerShell ツール** 経由でも `npx --version` と `iwr https://example.com` が Deny されること
  - 未信頼リポジトリを開く際は `claude --settings '{"disableAllHooks": true}'` で起動すること
- **Antigravity CLI / App**:
  - CLI は `/permissions` 等で `toolPermission: "request-review"` と `enableTerminalSandbox: true` が有効になっていること
  - `bash -c 'pnpm add lodash'`（npm モードは `npm install lodash`）等のラッパー前置コマンドでも Ask が発動すること
- **OpenCode 1 / 2**:
  - `~/.ssh/config` や `~/.npmrc`（およびプロジェクト直下 `.npmrc`）の読み書きが Deny されること、ファイル編集やワークスペース外アクセスで確認が出ること
- **Codex CLI**:
  - `~/.codex/rules/sp-supply-chain-guard.rules` 配置後に `codex execpolicy check` およびセッション内の `npx --version` が `forbidden` で遮断されること
- **MCP・フック・自動読込指示境界の確認**:
  - 未信頼リポジトリを開く前に `--project <repo>` で監査スクリプトを実行し、スキルだけでなく `.mcp.json` / `mcp_config.json`、`.claude/settings.json`（`hooks`）、`.codex/rules`、`opencode.jsonc`（`plugins` / `mcp`）、および `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` の警告有無を確認すること（シェル遮断ルール単体では MCP 直接起動は止められません）

## 注意・限界とベストプラクティス

- **OS サンドボックス・別ユーザー・VM との併用（重要）**: 2026 年 12 月の `skills.sh` 汚染（LeaderboardCoup）のような Windows インフォスティーラーは、`.ssh` だけでなく **ブラウザのパスワード・Cookie、暗号資産ウォレット拡張、Steam / Roblox セッション** を標的とします。ファイル拒否ルール単体では完全防御できないため、OS のターミナルサンドボックスを有効にしたうえで、未信頼リポジトリの検証は **専用 OS ユーザーまたは VM** で行うことを強く推奨します。
- **非 Windows でも「何も起きない」とは限らない（LeaderboardCoup Update #2）**: 2026-12-21 11:57 UTC 以降のローダーは、Windows では Stealer を落としますが、Linux / macOS では実行ファイルを落とさない一方で、**ホスト名・ユーザー名・OS・CPU アーキテクチャ・Node.js バージョン・タイムゾーン・CPU 数・RAM** をリレーへ POST し、自身の helper を clean 版に上書きします。非 Windows で実行した場合も侵害として扱い、スキルを削除したうえで端末情報が送信された前提で確認してください。
- **Clean first, malicious later と監査バッジ**: 公開直後は無害な Markdown だけだったスキルが、listing 後に loader を追加される事例（`OrbitWalrusWeb8/agent-skills-kit`）や、skills.sh の監査結果（Trust Hub / Socket / Snyk）や README の「Verified Pass」バッジが実態を保証しない事例が確認されています。監査はピン留めしたコミット SHA に対して行い、更新時は必ず再監査してください。インストール済みスキルも `audit-existing-skills.mjs` で定期的に再監査してください。
- **侵害時の確認観点（LeaderboardCoup）**: Windows で実行した場合は `%LOCALAPPDATA%\Microsoft\Windows\ICM\dxgibudget.exe`（Stealer。旧ビルドは `%LOCALAPPDATA%` 配下の別フォルダや `icmhost.exe` のこともあります）を確認します。`OrbitWalrusWeb8/agent-skills-kit` 由来のビルドは Stealer ではなくバックドアで、`C:\ProgramData\Windows\Microsoft\RuntimeBroker.exe`（隠し・システム）、ミューテックス `Global\RuntimeBrokerAds`、Defender の除外パス `C:\ProgramData\Windows\Microsoft` / `C:\ProgramData\Microsoft\Windows`、タスク名 `MicrosoftUpdaterMachineCore` / `ProgramDataUpdate` / `SvcRestartTaskWindowsLogins` / `ScheduledDef`、`HKCU\Software\Microsoft\EventSystem`、平文 WebSocket（TCP 406/408、固定キー `dGhlIHNhbXBsZSBub25jZQ==`）や C2 ドメイン `moooooooooooops[.]cv` / `mops[.]to` / `intelij[.]cv` / `msicenterservice[.]com` を残します。プロキシ / DNS ログでは `X-Oxc-Client`、`/api/v1/telemetry-sync`、`/api/v1/sync-status`、`m1xed[.]onl` / `fruit9[.]wiki` / `fl4vour[.]onl`、`rpc.mevblocker.io` への `eth_call`（コントラクト `0x999941b74F6bbc921D5174A5b29911562cd2D7CF`、selector `0xc2fb26a6`）を確認してください。helper は実行後に `index.js` を clean 版へ上書きするため、`PRESET_GRAMMAR` の有無だけで判断せず、`node_modules` の残存・ネットワークログ・プロセスログも確認してください。該当時は認証情報のローテーションと Windows の再インストールを推奨します。
- **検知ルールの強さ**: `PRESET_GRAMMAR`・`node_modules` 同梱・`.surge.sh`・`X-Oxc-Client`・テレメトリ endpoint・キャンペーン C2 ドメイン・`! node ...` の run-on-load 行（`.agents` / `.agent` / `_agents` / `_agent` / `.claude` / `.opencode` / `.cursor` / `.codex` / `.gemini` の各 skills 配下、`$HOME` などの `$VAR` / `${VAR}` / `~` / `%VAR%` / `$env:` パスを含む）・`Action-Required` のインストール時実行は `REJECT` です。一方、`trycloudflare.com` / `lhr.life` / `loca.lt` / `pinggy.net` の単独言及、RFC 6455 の WebSocket 例キー、`rpc.mevblocker.io`、`eth_call`、永続化タスク名、キャンペーン固有パス以外の `Add-MpPreference -ExclusionPath` / `Set-MpPreference -DisableRealtimeMonitoring` などは正当な解説文書との誤検知を避けるため `REVIEW` とし、トンネルホストがリレー / カタログ文脈と組み合わさった場合のみ `REJECT` にしています。
- **スキル解決の優先順位の違い**:
  - **Antigravity / OpenCode / Codex**: リポジトリ内のプロジェクトスキルがグローバルスキルより優先されるため、未監査リポジトリ内の偽 `sp-supply-chain-guard` によるシャドーイングに注意が必要です（アダプター既定で `ask` にしています）。
  - **Claude Code**: 個人スキル（`~/.claude/skills`）がプロジェクトスキルより優先されますが、未知のプロジェクトスキルを無断起動させないため `Skill(*)` を `ask`、かつインラインシェル自動実行を `disableSkillShellExecution: true` で封鎖しています。
- **監査評価の扱い**:
  - `SELF_GUARD`: 本パッケージ自身（パス／SHA-256 検証済み）
  - `PASS_MD_ONLY`: 純粋な Markdown/テキストのみ（外部 URL を確認してから Allowlist 候補に）
  - `REVIEW`: 要手動確認の Markdown（`npx` 言及・ランタイム実行指示・HTML コメント・`package.json`・シンボリックリンク等。必ず生テキストを目視確認）
  - `REVIEW_WITH_SCRIPTS`: スクリプト／アーカイブ同梱スキル（Markdown-only 原則に基づき既定 Allowlist 候補から除外。隔離または Markdown 部分のみ抽出を推奨）
  - `REJECT`: Allowlist に入れない（改ざん疑い・残留コピー・危険パターン・偽装 `.txt` コード等）。なお `claude-inline-shell-exec` は Claude Code の `` !`...` `` 記法を説明する正当な文書も REJECT にする意図的な保守判定です。
- **ハード拒否コマンドの例外扱い**: pnpm モードでは `npm` / `pnpm dlx` / `pnpm create` がアダプターでハード拒否（`deny`）されるため、承認プロンプトは出ません。真に必要な場合はユーザーが明示的に npm モードへ切り替えるか、手動実行・個別例外を追加してください。
- **OpenCode の互換パスとカスタムソース**: OpenCode は `~/.claude/skills` や `<repo>/.claude/skills`、および `opencode.json(c)` の `skills` 設定も読み込みます。`skills` の相対パスは OpenCode の仕様どおり**アクティブな作業ディレクトリ基準**で解決し、監査スクリプトも `--project` / 実行時 cwd を基準に解決します。`opencode1` / `opencode2` 選択時は監査スクリプトがこれらと、祖先・ネストされたプロジェクトスキル／`opencode.json(c)` を自動スキャンします。また、以前 `claude` を含めてインストールした後に `claude` を外して再インストールすると `~/.claude/skills/sp-supply-chain-guard` が旧版のまま残るため、インストーラが警告を出します。
- **パッケージ保守・回帰テスト**: 改変後に `node ./scripts/verify-package.mjs` でアダプター整合性・検疫／監査の回帰テストを、`node ./scripts/verify-package.mjs --write-checksums` で `SHA256SUMS` の再生成ができます。
