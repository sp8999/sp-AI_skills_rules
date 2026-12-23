# sp-AI_skills_rules

AI エージェント向けスキル・ルール集。

## スキル一覧

### [sp-safe-dependency-update](./skills/sp-safe-dependency-update/)
- 任意の言語・パッケージマネージャ（Node/JS/TS・Rust・Python・Go・PHP 等）に対応した、安全な依存関係アップデート手順。
- 脆弱性監査（CVE/GHSA）・古さ調査・軽量サプライチェーン点検・未使用依存の棚卸しを読み取り専用で実施し、承認ゲート後に小バッチで更新・検証・ロールバック管理を行う。
- 詳細: [SKILL.md](./skills/sp-safe-dependency-update/SKILL.md)

### [sp-supply-chain-guard](./skills/sp-supply-chain-guard/)
- 外部 Agent Skill や不審なパッケージ・リポジトリから環境を守るための共通ガードレール（`.agents` 配置パッケージ）。
- Antigravity / OpenCode 1・2 / Codex / Claude Code 向けに、危険コマンドの遮断・既存スキルの事前監査・Allowlist 化・常時適用ルール・インストーラ（`SHA256SUMS` 検証付き）を提供する。
- 詳細: [README.md](./skills/sp-supply-chain-guard/README.md) / [SKILL.md](./skills/sp-supply-chain-guard/skills/sp-supply-chain-guard/SKILL.md)

## ライセンス

[MIT License](./LICENSE)
