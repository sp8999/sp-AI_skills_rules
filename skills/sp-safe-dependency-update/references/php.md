# PHP (Composer) リファレンス

## 1. 検出対象

- `composer.json`、`composer.lock`
- `config.platform.php` および `require.php`（対象 PHP バージョン制約）

※Composer 本体の `composer self-update` や PHP ランタイム変更は禁止。

---

## 2. 調査コマンド（フェーズ1：Read-only）

| 操作 | コマンド | 補足 |
| --- | --- | --- |
| 脆弱性監査 | `composer audit`（JSON は `--format=json`） | Composer 2.4+ 標準内蔵。旧版で未対応時は `composer.lock` と FriendsOfPHP / Packagist / OSV 照合で代替 |
| 古さ確認（直接依存） | `composer outdated --direct` | semver 範囲内とメジャー更新を色・表記で判別可能 |
| 古さ確認（全体） | `composer outdated` | 推移的依存含む |
| 依存経路確認 | `composer why <vendor/package>` | 推移的依存の親を特定 |
| 未使用依存候補 | 導入済みなら `vendor/bin/composer-unused` | 未導入時は無断導入禁止・`composer.json` と `use` / 設定ファイル照合で代替 |

※未使用候補の誤検知注意：Laravel Package Discovery、Symfony Bundle、PSR 実装パッケージ、`ext-*` 拡張要件、CLI ツール。

---

## 3. 更新コマンド（フェーズ2：承認後）

- **semver 範囲内の更新**
  - `composer update <vendor/package> --with-minimal-changes`
  - 推移的依存の連動更新が必要な場合のみ `--with-dependencies` を最小限で使用（全体一括 `composer update` の乱用禁止）。
- **メジャー更新（承認後・1件ずつ）**
  - `composer require <vendor/package>:^<major>`（`require-dev` の場合は `--dev` を維持）。
- **推移的依存の強制指定（提案のみ・無断適用禁止）**
  - 直接依存更新で解消しない場合のみ、`composer.json` の `conflict` 制約追加や明示的バージョン制約案を「提案」として報告。

---

## 4. 検証コマンド検出基準

`composer.json` の `scripts` および導入済みツールを確認して実行：

- マニフェスト検証：`composer validate --strict`
- テスト：`vendor/bin/phpunit` / `vendor/bin/pest` / `php artisan test`
- 静的解析：`vendor/bin/phpstan analyse` / `vendor/bin/psalm`
- コードスタイル：`vendor/bin/phpcs` / `vendor/bin/pint --test`

---

## 5. PHP 固有の注意点

- **PHP バージョン互換**：`composer.json` の `config.platform.php` を確認し、本番 PHP バージョンとローカル PHP バージョンの乖離による解決ズレに注意。
- **フレームワーク連動ペア**：
  - **Laravel**：`laravel/framework` と `laravel/*` 公式パッケージ（Sanctum / Horizon / Breeze 等）、`nunomaduro/collision`、`phpunit/phpunit` の対応範囲。
  - **Symfony**：`symfony/*` コンポーネント群のバージョン統一（`extra.symfony.require` 指定の有無確認）。
- **WordPress / CMS プラグイン構成**：Composer 管理外（コア・手動配置プラグイン等）はスコープ外である旨を報告へ明記。
- **`composer.lock` 手編集禁止**：必ず `composer` コマンド経由で更新。
- **軽量サプライチェーン点検**：`composer outdated` / `composer audit` が出力する `abandoned`（放棄済み・代替推奨付き）パッケージを必ず一覧報告。`composer.json` の `config.allow-plugins` を無断で追加・緩和禁止。
