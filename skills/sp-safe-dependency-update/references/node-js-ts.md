# Node / JavaScript / TypeScript / React / Vite リファレンス

## 1. パッケージマネージャ検出

ロックファイルおよび `package.json` の `packageManager` フィールドから使用する PM を判定（複数ロックファイル混在時はプロジェクト規約・CI定義を優先し、混在を報告）：

| ロックファイル | パッケージマネージャ |
| --- | --- |
| `pnpm-lock.yaml` | pnpm |
| `package-lock.json` | npm |
| `yarn.lock` | yarn（`.yarnrc.yml` 有無で Berry v2+ / Classic v1 判別） |
| `bun.lock` / `bun.lockb` | bun |

※`packageManager` フィールドの変更・PM 本体の self-update は禁止。

---

## 2. 調査コマンド（フェーズ1：Read-only）

| 操作 | pnpm | npm | yarn (v2+/v1) | bun |
| --- | --- | --- | --- | --- |
| 脆弱性監査 | `pnpm audit` (`--json`) | `npm audit` (`--json`) | `yarn npm audit --recursive` (v2+) / `yarn audit` (v1) | `bun audit`（未対応版時は `lockfile` 照合で代替） |
| 古さ確認 | `pnpm outdated` | `npm outdated` | `yarn outdated` (v1) / `yarn upgrade-interactive` 確認不可時はマニフェスト照合 | `bun outdated` |
| 依存経路確認 | `pnpm why <pkg>` | `npm explain <pkg>` | `yarn why <pkg>` | `bun pm ls` |
| 未使用依存候補 | 導入済みなら `knip` / `depcheck`（未導入時は無断導入禁止・コード/設定ファイル参照照合で代替） | 同左 | 同左 | 同左 |

※未使用候補の誤検知注意：`@types/*`、ESLint / Vite / PostCSS / Tailwind プラグイン、`package.json` の `scripts` から呼ばれる CLI、動的 `import()`、peerDependencies。

---

## 3. 更新コマンド（フェーズ2：承認後）

- **semver 範囲内の更新**
  - pnpm: `pnpm update <pkg>`（特定パッケージのみ指定。全体一括 `pnpm update` の乱用を避ける）
  - npm: `npm update <pkg>`
  - yarn: `yarn up <pkg>` (v2+) / `yarn upgrade <pkg>` (v1)
  - bun: `bun update <pkg>`
- **メジャー更新（承認後・1件ずつ）**
  - pnpm: `pnpm add <pkg>@<ver>`（devDependencies は `-D` 維持）
  - npm: `npm install <pkg>@<ver>`（`-D` 維持）
  - yarn: `yarn up <pkg>@<ver>` / `yarn add <pkg>@<ver>`
  - bun: `bun add <pkg>@<ver>`
- **推移的依存の強制指定構文（提案のみ・無断適用禁止）**
  - pnpm: `package.json` の `"pnpm": { "overrides": { ... } }`
  - npm: `package.json` の `"overrides": { ... }`
  - yarn: `package.json` の `"resolutions": { ... }`
  - bun: `package.json` の `"overrides": { ... }`

---

## 4. 検証コマンド検出基準

`package.json` の `scripts` から以下を優先抽出し、フェーズ1報告で提示：

- 型チェック：`typecheck` / `check-types` / `tsc --noEmit`（`tsconfig.json` 存在時）
- Lint / Format：`lint` / `check`（ESLint / Biome）
- テスト：`test` / `test:unit` / `test:ci`（Vitest / Jest / Node test runner）
- ビルド：`build`

---

## 5. 主要フレームワーク・パッケージ固有の版整合チェック

フェーズ1の調査報告で以下に該当する不整合・破壊的変更リスクを必ず明示。

### TypeScript
- `typescript` はマイナー更新（例：5.x → 5.y）でも型推論・厳格化の仕様変更で既存コードが型エラーになる場合あり。単体バッチ扱いを推奨。
- 連動ペア：`typescript` ↔ `@typescript-eslint/*` / `typescript-eslint`、`@types/node`、`vue-tsc`、`ts-node` / `tsx`。

### React エコシステム
- **厳密一致ペア**：`react` と `react-dom` は同一バージョンに揃える。`@types/react` / `@types/react-dom` は `react` のメジャー版と一致させる。
- **peerDependencies 確認対象**：`react-router` / `react-router-dom`、`@tanstack/react-query`、`react-hook-form`、`@testing-library/react`、状態管理（Zustand / Jotai / Redux Toolkit）、UI ライブラリ（MUI / Radix / Chakra / Ant Design）。
- **メジャー移行注意**：React 18 → 19 等は非推奨 API 削除・ref 仕様変更・型定義変更を伴うため、アプリコード変更枠として事前承認必須。

### Vite / Vitest / ビルドツール系
- **Vite 連動ペア**：`vite` ↔ `@vitejs/plugin-react` / `@vitejs/plugin-react-swc` / `@vitejs/plugin-vue`、`vitest`、`@tailwindcss/vite`、各種 `vite-plugin-*`。
- **確認項目**：
  - `engines.node`（Vite メジャー更新で最低 Node.js バージョンが引き上がるケース）
  - `vite.config.*` の設定オプション非推奨・CJS API 廃止
  - `vitest` 更新時の `@vitest/coverage-*` / `@vitest/ui` / `jsdom` / `happy-dom` 版整合

### その他頻出パッケージ系
- **Next.js**：`next`、`eslint-config-next`、`@next/bundle-analyzer` 等の版一致、および対応 `react` / `react-dom` バージョン確認。
- **ESLint**：v8 → v9 は Flat Config（`eslint.config.*`）移行および各プラグインの対応確認が必須。メジャー更新は別枠扱い。
- **Tailwind CSS**：v3 → v4 は設定方式（`tailwind.config.*` → CSS ベース、`@tailwindcss/vite` / `@tailwindcss/postcss`）の破壊的変更あり。
- **Biome**：メジャー更新時に `biome.json` のスキーマ変更・ルール名変更が発生。
- **バンドラ / トランスパイラ**：`esbuild`、`rollup`、`webpack`、`@swc/core` は関連ローダー・プラグインの peerDependencies 整合を確認。

---

## 6. 軽量サプライチェーン点検

- **非推奨（deprecated）警告**：`outdated` やレジストリ情報（`npm view <pkg> deprecated` 等）で非推奨宣言された直接依存を移行検討候補として報告。
- **ライフサイクルスクリプト警戒**：更新前後で `preinstall` / `install` / `postinstall` が新規追加・不審変更されたパッケージは適用前に警告。
- **保護設定の維持**：pnpm v10+ の `onlyBuiltDependencies` 等、ビルドスクリプト自動実行を制限する設定を無断緩和禁止。
