# Python リファレンス

## 1. パッケージマネージャ検出

| ファイル | パッケージマネージャ |
| --- | --- |
| `uv.lock` | uv |
| `poetry.lock` | Poetry |
| `Pipfile.lock` | Pipenv |
| `pdm.lock` | PDM |
| `requirements*.txt` / `pyproject.toml`（ロック無し） | pip / pip-tools |

※仮想環境（`.venv` / Poetry env 等）を特定して実行。グローバル Python 環境への無断インストールは禁止。Python 本体バージョン変更・PM の self-update 禁止。

---

## 2. 調査コマンド（フェーズ1：Read-only）

| 操作 | uv | Poetry | pip / venv |
| --- | --- | --- | --- |
| 脆弱性監査 | 導入済みなら `pip-audit` を実行（未導入時は無断導入禁止・ロックファイル照合で代替） | 同左 | 同左 |
| 古さ確認 | `uv pip list --outdated` | `poetry show --outdated`（直接依存は `--top-level`） | `python -m pip list --outdated` |
| 依存ツリー確認 | `uv tree --invert <pkg>` | `poetry show --tree` | `pip show <pkg>` / `pipdeptree`（導入済み時） |
| 未使用依存候補 | 導入済みなら `deptry`（未導入時は無断導入禁止・`import` / 設定ファイル照合で代替） | 同左 | 同左 |

※`pip-audit` / `deptry` が未導入の場合、勝手にインストールせず未導入の旨を報告し、代替調査（脆弱性は `uv.lock` / `poetry.lock` / `requirements*.txt` と PyPA Advisory DB / OSV の照合、未使用は `import` / 設定ファイル照合）を実施。未使用候補の誤検知注意：配布名と import 名の不一致（例：`Pillow` → `PIL`、`scikit-learn` → `sklearn`、`PyYAML` → `yaml`）、pytest / Django プラグイン、WSGI / ASGI サーバー（`uvicorn` / `gunicorn`）。

---

## 3. 更新コマンド（フェーズ2：承認後）

- **semver / 制約範囲内の更新**
  - uv: `uv lock --upgrade-package <pkg>` → `uv sync`
  - Poetry: `poetry update <pkg>`
  - PDM: `pdm update <pkg>`
  - pip-tools / requirements: 制約確認のうえ該当パッケージのみピン更新
- **メジャー更新（承認後・1件ずつ）**
  - `pyproject.toml` のバージョン制約を更新後、該当パッケージ単位で lock & sync（例：`uv add <pkg>>=<ver>`、`poetry add <pkg>@^<ver>`）。
- **推移的依存の強制指定（提案のみ・無断適用禁止）**
  - uv: `pyproject.toml` の `[tool.uv]` 配下 `override-dependencies` / `constraint-dependencies`
  - Poetry / pip: constraints 指定または明示的バージョン制約の追加案を提示

---

## 4. 検証コマンド検出基準

`pyproject.toml` / `Makefile` / CI 設定から導入済みツールのみ実行：

- 静的解析：`ruff check` / `flake8`
- 型チェック：`mypy` / `pyright`
- テスト：`pytest` / `python -m unittest`
- パッケージング確認（ライブラリの場合）：`uv build` / `poetry build` / `python -m build`

---

## 5. Python 固有の注意点

- **`requires-python` 整合**：最新パッケージが現在の Python バージョン（例：3.9 / 3.10）のサポートを終了していないか確認。
- **バイナリ wheel / ネイティブ拡張**：`numpy`、`scipy`、`pydantic`、`cryptography`、`pillow`、`torch` 等は ABI 変更やビルド環境要件に注意（例：Pydantic v1 → v2、NumPy 1.x → 2.x は破壊的変更が大きく別枠承認必須）。
- **Web フレームワーク連動ペア**：Django と `djangorestframework` / `django-*` プラグイン、FastAPI と `starlette` / `pydantic` / `uvicorn` の対応バージョン範囲を確認。
- **軽量サプライチェーン点検**：`yanked` 版やアーカイブ済みパッケージを移行検討候補として報告。wheel が無くソース配布（sdist / `setup.py`）経由でインストール時コード実行が走る更新は注意喚起。
