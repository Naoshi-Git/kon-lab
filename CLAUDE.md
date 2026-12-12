# Web Tools 作業契約

このリポジトリ `Naoshi-Git/web-tools` は T3 Design System の正本（SSOT）です。`Naoshi-Git/web-tools-private` は共通7ファイルを Public から片方向同期して利用します。同期・契約の詳細は [`shared/T3_DESIGN_SYSTEM_CONTRACT.md`](shared/T3_DESIGN_SYSTEM_CONTRACT.md) を参照してください。

## 変更時に守ること

- Private 契約クラスを削除・改名しない。Public 側で未使用でも git-md / rab / portal が依存します。
- `FALLBACK_REGISTRY` を全ページで無条件に先行描画しない。`KONLAB_T3_INITIAL_REGISTRY` または `[data-t3-preload-fallback="true"]` がある場合だけ同期描画します。
- 共通 UI を変更したら必ず `node scripts/verify-t3-ui.mjs` を実行します。
- Private 利用側では `sync-t3-ui.sh` で Public 正本から同期します。`apps.json` と `icons/*` はスイート固有なので同期しません。
- バージョン変更は `node scripts/bump-version.mjs <version>` を使います。
