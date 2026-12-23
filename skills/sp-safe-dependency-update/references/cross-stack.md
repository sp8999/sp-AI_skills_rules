# 複合スタック・クロスエコシステム整合リファレンス

複数言語・複数パッケージマネージャが共存するリポジトリ（デスクトップアプリ、モノレポ、フルスタック構成等）において、片側のみの更新による版不整合・ビルド破壊を防ぐための追加ルール。

---

## 1. Tauri（v1 / v2：JS/TS + Rust）

### 版整合チェック対象
フェーズ1の報告で、以下の npm 側と Cargo 側のメジャー・マイナー版対応を必ず照合・明示：

| npm 側（`package.json`） | Cargo 側（`src-tauri/Cargo.toml`） |
| --- | --- |
| `@tauri-apps/api` | `tauri` |
| `@tauri-apps/cli` | `tauri-build` / `tauri` |
| `@tauri-apps/plugin-<name>` | `tauri-plugin-<name>` |

### 更新・検証ルール
- 上記ペアは片側だけ更新せず、**同一バッチ内で対応する版へ同時更新**。
- バッチごとの検証：フロント側（typecheck / test / build）＋ Rust 側（`cargo check` / `cargo test`）。
- 最終検証：プロジェクト定義の Tauri ビルドコマンド（例：`pnpm tauri:build` / `cargo tauri build` 等、実スクリプト名をフェーズ0で確認）が通ることを確認。

---

## 2. Electron（Node + Native Addons）

- `electron` の更新時は内蔵 Node.js / Chromium ABI が変化するため、ネイティブアドオン（`better-sqlite3`、`node-pty`、`sharp` 等）および `@electron-forge/*` / `electron-builder` の互換性を事前確認。
- メジャー更新は必ず単独バッチ＋最終パッケージング確認。

---

## 3. モノレポ（Workspaces）

対象：pnpm workspaces (`pnpm-workspace.yaml`)、npm/yarn workspaces、Turborepo (`turbo.json`)、Nx (`nx.json`)、Cargo workspace、Go workspace (`go.work`)。

- **バージョン統一**：複数ワークスペース間で共通利用されるコア依存（`react`、`typescript`、`vite`、`eslint`、`serde` 等）はバージョンズレによる二重バンドル・型衝突を防止。
- **検証範囲**：更新対象パッケージ単体だけでなく、依存元（reverse dependencies）およびルート全体の typecheck / test / build を実行。
- **カタログ / プロトコル配慮**：pnpm `catalog:` や `workspace:*` を壊さないよう、カタログ定義更新時は影響を受ける全パッケージを報告。

---

## 4. フルスタック構成（Frontend + Backend API）

例：React + Vite / TypeScript ＋ Python (FastAPI / Django) / Go / PHP (Laravel / Symfony) / Rust (Axum / Actix)。

- **バッチ分離**：原則としてフロントエンド側バッチとバックエンド側バッチを分けて検証し、失敗時の原因切り分けを容易にする。
- **契約・スキーマ生成ツールの整合**：OpenAPI / GraphQL / gRPC / tRPC のコード生成ツールやクライアントライブラリ（`openapi-typescript`、`@hey-api/openapi-ts`、`protoc` 系、`@trpc/*` 等）を更新する場合、生成コード差分が発生しないか確認し、アプリコード変更が伴う場合は事前承認を取得。
