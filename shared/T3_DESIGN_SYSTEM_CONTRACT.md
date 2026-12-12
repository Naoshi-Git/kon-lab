# T3 Design System 契約

この文書と `shared/` は `Naoshi-Git/web-tools` の T3 Design System 正本（SSOT）を定義する。`Naoshi-Git/web-tools-private` は正本から片方向同期する利用側であり、Private 側の独自画面・アイコン・アプリ台帳は正本へ逆同期しない。

## CSS 層

共通 CSS は `@layer tokens, base, layout, components, app;` の順序を守る。層の優先順位は宣言順で決まり、各層は次の役割を持つ。

1. `tokens`: 色、寸法、タイポグラフィ等の変数
2. `base`: reset、要素既定値、アクセシビリティ基礎
3. `layout`: shell、sidebar、topbar、drawer、配置
4. `components`: 再利用可能な部品と responsive component override
5. `app`: 個別アプリによる上書き

共通の `t3-ui.css` は各共通層の CSS を対応する `layer(...)` で import する。アプリ固有 CSS は `app` 層に置く。層外の規則は全ての層内規則より優先されるため、意図しない層外共通規則を追加しない。

## 片方向同期対象

Public 正本から Private 利用側へ同期する共通7ファイルは次のとおり。

- `shared/t3-ui.css`
- `shared/t3-ui.js`
- `shared/t3-boot.js`
- `shared/css/tokens.css`
- `shared/css/base.css`
- `shared/css/layout.css`
- `shared/css/components.css`

`shared/apps.json` はスイートごとのアプリ登録、`shared/icons/*` はスイート固有アイコンであり、同期対象外である。Private 固有の値に Public の `apps.json` を上書きしてはならない。

## Private 契約クラス（削除厳禁）

Public 側で未使用でも `Naoshi-Git/web-tools-private` の git-md / rab / portal が依存する。下記は名前・意味・互換動作を維持し、削除・改名しない。

`.t3-exp-toolbar`, `.t3-exp-search-wrap`, `.t3-exp-search-icon`, `.t3-exp-search-input`, `.t3-exp-search-clear`, `.t3-exp-toolbar-actions`, `.t3-exp-tree`, `.t3-exp-node`, `.t3-exp-row`, `.t3-exp-label`, `.t3-exp-caret`, `.t3-exp-icon`, `.t3-exp-meta`, `.t3-exp-children`, `.t3-exp-hover-path`, `.t3-section-title`, `.t3-panel-tab-count`, `.t3-badge-success`, `.t3-badge-warn`, `.t3-topbar-hide-md`, `.t3-exp-`。

## DOM 属性契約

共通 runtime が認識する属性は次のとおり。既存属性の意味を変えず、追加属性は後方互換にする。

- shell/registry: `data-t3-sidebar`, `data-t3-portal`, `data-t3-preload-fallback`, `data-active-app`, `data-base-path`, `data-show-search`, `data-t3-guide-href`
- drawer/sidebar/popover: `data-t3-drawer-collapse-below`, `data-t3-sidebar-toggle`, `data-t3-drawer-toggle`, `data-t3-popover-toggle`, `data-t3-tabs`
- settings/help/theme: `data-t3-open-settings`, `data-t3-guide-href`, `data-t3-theme-toggle`, `data-t3-theme-cycle`, `data-t3-theme-seg`

`data-t3-preload-fallback="true"` は初期同期 fallback 描画への明示的 opt-in である。指定がなければ suite registry の取得を待つ。

## JavaScript API・イベント契約

- `window.KonLabT3` は theme、cache、toast、sidebar、help、registry 等の共通 API。
- `window.KONLAB_T3_INITIAL_REGISTRY` があれば同期初期描画に使用する。
- `window.KONLAB_T3_FALLBACK_REGISTRY` は registry 読み込み失敗時の suite fallback。初期同期描画は DOM の opt-in がある場合だけ使用する。
- `konlab:shellrendered` は shell の描画完了ごとに発火し、`detail` は `{ registry, initial }`。
- `konlab:cachetoggle` は cache 有効状態変更時に発火し、`detail.enabled` を持つ。
- `konlab:cacheclear` は cache 消去完了時に発火する。

## 更新・同期手順

1. Public 正本で共通7ファイルを変更し、`node scripts/verify-t3-ui.mjs` と Portal / 共通 UI QA を通す。
2. Private 利用側は `sync-t3-ui.sh` を実行して正本から片方向同期する。Public から `apps.json` や `icons/*` を同期しない。
3. `package.json`、`shared/apps.json`、JS/CSS、HTML のバージョンを `node scripts/bump-version.mjs <version>` で揃え、検証を再実行する。
4. Private で共通契約を変更する必要が見つかった場合は、Public 正本で互換変更を行ってから同期する。利用側だけで共通ファイルを恒久修正しない。
