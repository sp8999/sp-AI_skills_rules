# Rust (Cargo) リファレンス

## 1. 検出対象

- `Cargo.toml`、`Cargo.lock`（ルートおよび workspace 配下のメンバー crate）
- `rust-toolchain.toml` / `rust-toolchain`、`Cargo.toml` の `rust-version`（MSRV）

※`rust-toolchain*` の変更や `rustup update` は禁止。

---

## 2. 調査コマンド（フェーズ1：Read-only）

| 操作 | 標準・推奨コマンド | 未導入時の代替手段（無断インストール禁止） |
| --- | --- | --- |
| 脆弱性監査 | `cargo audit`（または `cargo deny check advisories`） | `cargo install` は禁止。未導入を報告し、`Cargo.lock` からクレート名・版を抽出して RustSec Advisory DB / OSV と照合 |
| 古さ確認 | `cargo outdated`（workspace は `-w` / `--root-deps-only`） | `cargo install` は禁止。未導入を報告し、`Cargo.toml` / `Cargo.lock` と crates.io の最新安定版を比較 |
| 依存ツリー確認 | `cargo tree -i <crate>` | 標準内蔵コマンドのためそのまま使用 |
| 未使用依存候補 | `cargo machete` / `cargo udeps` | `cargo install` は禁止。`Cargo.toml` とソース内 `use` / マクロ / `build.rs` の参照照合で代替 |

※`cargo audit` / `cargo outdated` / `cargo machete` の有無は `cargo --list` または `--version` で事前確認。未使用候補の誤検知注意：proc-macro、リンクのみで作用するクレート、`build-dependencies`、`#[cfg(feature = ...)]` 配下の依存。

---

## 3. 更新コマンド（フェーズ2：承認後）

- **semver 範囲内の更新**
  - `cargo update -p <crate>`（特定クレートのみ更新。全体一括 `cargo update` の乱用を避ける）
  - 複数バージョンが存在する場合は `cargo update -p <crate>@<old_ver>` で対象を明示
- **メジャー更新（承認後・1件ずつ）**
  - 対象 `Cargo.toml` のバージョン指定を編集し、`cargo check` / `cargo update -p <crate>` で `Cargo.lock` を更新（`Cargo.lock` の手編集は禁止）
- **推移的依存の強制指定（提案のみ・無断適用禁止）**
  - 直接依存更新で解消しない場合のみ、以下を「提案」として報告：
    - `cargo update -p <crate> --precise <safe_ver>`（semver 互換範囲内のピン止め）
    - `Cargo.toml` の `[patch.crates-io]`（互換外のパッチ差し替えが必要な場合）

---

## 4. 検証コマンド

- 基本検証：`cargo check --workspace --all-targets`（単一クレート時は `cargo check --all-targets`）
- 静的解析：`cargo clippy --all-targets`（CI で利用している場合）
- テスト：`cargo test --workspace`（または `cargo test`）
- 最終ビルド：`cargo build`（リリース設定検証が必要な場合は `cargo build --release`）

---

## 5. Rust 固有の注意点

- **MSRV 超過**：パッチ／マイナー更新でもクレート側の MSRV が引き上がり、現在の `rustc` でコンパイル不能になる場合あり。失敗時は即ロールバックし、MSRV 起因であることを報告。
- **feature フラグ変更**：メジャー更新時にデフォルト feature 構成が変わるケース（例：`tokio`、`reqwest`、`serde`、`axum`、`sqlx`、`openssl` vs `rustls`）を事前に確認。
- **システムライブラリ依存**：`*-sys` クレート更新時は OS 側 C ライブラリやビルドツール要件の変化に注意。
- **Tauri 共存時**：[複合スタック整合リファレンス](./cross-stack.md) の Tauri 版整合ルールを併用。
- **軽量サプライチェーン点検**：`yanked` 済みクレートや RustSec の `unmaintained` / `unsound` 警告を報告対象に含める。更新対象で `build.rs` や proc-macro が新規追加・大幅変更された場合は注意喚起。
