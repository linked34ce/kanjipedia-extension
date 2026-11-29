# 開発・データ収集の手順

拡張の開発、事前調査、データ収集・更新、ビルド、検証に関する手順です。拡張の導入・仕様・使い方は [README](../README.md) を参照してください。

調査の観測結果と利用条件の確認状況は [サイト確認記録](site-status.md)、実装・テスト結果と収集範囲は [実装・受入検証](verification.md) に記録しています。下つきリンク補完は実装済みで、87検索範囲の全468ページを収集済みです。解析保留5,513行は対応表から除外しています。言葉の大見出しから漢字一字ずつリンクする機能も実装済みです。漢字の読み検索による収集・再開・部分出力にも対応し、現在の公開範囲は`data/kanji/published/manifest.json`に記録します。全収録漢字の収集は完了していません。公開方針は下記のとおり、ユーザーの判断に基づいてGitHubのみを対象にしています。

GitHub向けの対応表は `data/published/`、その対応表から生成した読み込み用ファイルは `extension/data.js` と `extension/content.js` に保存し、Git管理します。取得HTML、HTTP証跡、収集キュー、ローカルの収集世代はGit対象外です。新しいチェックアウトからも追加収集なしで拡張を読み込めます。実サイト上でのChrome手動確認は未実施です。

漢字対応表の公開スナップショットは独立した`data/kanji/published/`、生成物は`extension/kanji-data.js`と`extension/kotoba.js`です。MV3は漢字ページで下つき用、言葉ページで漢字見出し用のデータJS・処理JSだけを読み込みます。共通CSS以外をページ間で初期化しません。追加権限・通信・service workerはありません。

漢字の読み検索は、表示件数ではなく一覧の実際の行数と固有URL数を採用します。ページ数はページャーで決め、表示との差はmanifestに記録します。受入条件・意味・既存runの再解析は[漢字検索の件数方針](kanji-count-policy.md)を参照してください。言葉検索の件数照合は変更しません。

漢字runの特定の読みでページ構造が不整合になった場合は、`resume-kanji --run RUN_ID --prefixes な,に`で他の読みを明示して再開できます。未受入ページと失敗記録は残り、全体は未完了のままです。HTTP拒否・冷却・連続失敗やURLの矛盾による停止は維持します。

利用者が実在しない末尾ページと確認した場合は、`exclude-tail-kanji --run RUN_ID --prefixes と --page 6 --reason "確認理由"`で保存証跡を検証して対象外にできます。候補は追加せず、元の失敗記録と除外理由を保持します。[件数方針の除外条件](kanji-count-policy.md#確認済みの範囲外末尾の除外)に従い、確認済みの範囲だけに使用してください。

漢字辞書のschemaVersion 2は通常文字の`entries`と標準字体画像識別子の`images`を独立して保持します。schemaVersion 1も読み込めます。画像の収集・URL検証・元のimgを保つリンク化の契約は[標準字体画像の漢字リンク](kanji-images.md)を参照してください。`node collector/cli.js reparse-kanji --run RUN_ID --accepted-only`は受入済みページだけをオフライン再解析し、失敗・未受入ページを維持します。解析器更新後に部分辞書を更新する用途で使い、未完了なら従来どおり終了コード2となります。

## 環境とオフライン検証

Node.js 24系LTSとnpmを使用します。依存バージョンは `package.json` と `package-lock.json` で固定しています。

以下のコマンドは[一時ファイルの運用](#一時ファイルの運用)に従い、事前確認後に子PowerShell内で`TEMP`・`TMP`・`TMPDIR`を絶対パスの`.local/tmp/`へ指定して実行してください。終了すると親の環境変数は変わりません。npmの一時コンパイルキャッシュを抑止する場合は同じ子プロセスで`NODE_DISABLE_COMPILE_CACHE=1`を指定します。既存のブラウザを再利用できる場合は再インストール不要です。

```powershell
npm ci
npm run format:check
npm run lint
npm test
npx playwright install chromium
npm run test:browser
```

テスト自体は外部サイトへアクセスしません。ブラウザのインストールは初回のみダウンロードが必要です。ブラウザテストは合成データを一時フォルダーにビルドして本物のMV3拡張として読み込み、通信を遮断したページで比較します。結果と比較画像は `artifacts/` に出力します。普段のChromeプロファイルは使用しません。

`npm run test:browser`は下つき・言葉大見出しの通常文字・標準字体画像を検証します。`node tests/browser-kotoba.js --evidence`は少数調査で保存した螺旋HTML・4つのCSSをハッシュ検証して再利用します。画像の2例は`node tests/browser-images.js --evidence`で保存HTML/CSSを検証します。画像応答は白背景・黒字形の不透明な合成PNGに差し替え、元の画像URL・要素・属性・レイアウト・操作と、描画画素での色の合成・読みへの重なりを確認します。サイトのスクリプトを除き、外部通信を遮断した状態で検証するため、実サイトでの手動確認とは区別します。`--extension DIR`でビルド済みの配布フォルダーも検証できます。

期待値の独立性、異常系・保存障害の確認方法、対象別の検証範囲は [テストの方針と全体点検](testing.md) を参照してください。ブラウザ試験は受入例の期待リンクを固定しています。別の受入例では `node tests/browser.js --input FILE --html HTML_FILE --expected EXPECTED_JSON` として、仕様や確認済み資料から用意した `{ text, href }` の配列を渡します。一時フォルダーとブラウザプロファイルは終了時に削除します。

Windows PowerShellでの引数の取り違えを避けるため、引数を付ける収集操作は `node collector/cli.js` で直接実行します。

## 一時ファイルの運用

この節は、エージェントが作る調査・検証用の補助ファイル、テストの作業領域、ブラウザプロファイルに共通の方針です。削除できない環境でも残骸の所在と増加量を管理します。プロジェクト内での削除可否も、確認できるまでは未確認として扱います。

| 保存先                                                                        | 用途と扱い                                                         |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `.local/tmp/`                                                                 | 一時ファイルの共通ルート。用途・実行単位で分け、使用後に後始末する |
| `.local/tools/`                                                               | 再利用するスキル検証等の依存環境。毎回の一時領域とは分けて維持する |
| `artifacts/`                                                                  | 比較画像・検証結果など、確認のために残す成果物                     |
| `.local/http/`、`.local/survey/`、`.local/runs/`、`.local/gate.json`、`data/` | 証跡・再開状態・辞書。一時ファイルの掃除対象に含めない             |

### 作成・実行前

- まずメモリ内の処理や既存の依存環境で済むかを確認します。PyYAML等を使う形式検証のために、OSのTempへ毎回依存パッケージをインストールしません。新しく用意する環境は `.local/tools/` に固定し、使える既存環境があれば再利用します。
- `.local/tmp/` の使用中の領域と未使用の残骸、件数・容量を確認します。初期の運用上限は未使用の作業ディレクトリ100件、共通ルートの総容量512MiBとし、どちらかに達していれば追加生成を止めます。上限を変える場合は、必要な作業量と変更後の値を実行前に記録します。上限を決めただけで自動制御を実装済みとは報告しません。
- 実際に起動する処理の保存先を調べます。`os.tmpdir()` や `tempfile` に任せる場合は、起動する子プロセスに限って `TEMP`・`TMP`・`TMPDIR` を絶対パスの `.local/tmp/` へ向けます。環境変数を変更した親プロセスでは終了時に元へ戻し、ユーザー・システム全体の設定は変更しません。独自の保存先を持つツールは、その設定も確認します。保存先を制御できない処理は起動しません。
- テスト入力・ビルド出力・ブラウザプロファイルは実行ごとに分離し、並列処理で共有・上書きしません。古い出力を正解として読み込む形の再利用は避け、依存環境の再利用と区別します。

### 後始末と停止

- 作成した処理が `finally` やテストの終了フックで後始末します。ブラウザ・子プロセスを終了し、開いたファイルを閉じてから削除します。Windowsで読み込んだPython拡張モジュール等を削除するときは、それを使う検証を子プロセスで実行し、その終了後に片付けます。
- 削除前に解決後の絶対パスが専用ルート配下にあることと、使用中でないことを確認します。シンボリックリンクやジャンクションの先を再帰削除せず、`.local/` 全体やOSのTemp全体を掃除しません。
- 削除が拒否されたり失敗したりしたら、残ったパス・件数・容量・停止理由を報告します。同じ用途の新規生成は上限未満でも止め、残骸が解消するまで作り直しません。検証そのものの成否と後始末の成否は別に報告します。別の場所・ツール・権限設定に切り替えて削除拒否を回避しません。
- 強制終了等で残った領域も、次回の作成前確認で把握します。従来OSのTempに残ったファイルは、由来を確認した個別一覧で扱い、新しい一時ルートへ自動移動したりまとめて消したりしません。

### 現在の実装との差分

2026-11-18 JST時点では、`tests/helpers/files.js` と `tests/browser.js` は `os.tmpdir()` を使っています。専用ルートへの変更と件数・容量の自動制御は未実装です。それまでは上記の事前確認と子プロセス限定の環境変数指定で運用し、実装済みと取り違えないでください。この方針の文書検証では既存の検証依存環境を再利用し、新しい一時領域を作りません。

## 整形と静的解析

`npm run format` でPrettierによる整形、`npm run format:check` で整形状態の確認を行います。`npm run lint` でESLintの推奨ルールによる静的解析、`npm run lint:fix` で自動修正を行います。警告も検証失敗として扱います。

整形はPrettierに集約し、ESLint設定の最後に `eslint-config-prettier` を適用して競合する整形ルールを無効化します。Node.js用コードとブラウザ用コードのグローバル変数はファイルごとに指定しています。競合の確認は `npx eslint-config-prettier collector/cli.js extension/source.js shared/core.js tests/browser.js eslint.config.js` で行えます。

ローカルの収集データ、ビルド・テスト出力、生成済みの `extension/data.js` と `extension/content.js` は整形・静的解析から除外します。公開辞書とmanifestの `data/published/` はハッシュ整合性を保つため整形対象外です。生成される `package-lock.json`、プロジェクトSkill、空白を維持するHTMLフィクスチャも整形対象外です。拡張のJavaScriptは `extension/source.js` と `shared/core.js` を修正・検証し、`npm run build` で生成ファイルを更新します。

## 調査と小規模収集

```powershell
node collector/cli.js help
node collector/cli.js survey --group terms
node collector/cli.js survey --group search
node collector/cli.js survey --group kana
node collector/cli.js survey --group article
node collector/cli.js survey --group target
node collector/cli.js collect --prefixes あ --from-survey
```

`terms` はrobots・サイト紹介・メニューと協会の方針、`search` は「あ」の先頭（page省略／明示1）・2・動的に検出した末尾、`kana` は「か／が」「は／ば／ぱ」、`article` は亜と白亜の代表2記事、`target` は「はくあ」の検索です。記事全件を巡回しません。保存済みの調査はHTTP状態にかかわらずローカルの証跡を再使用します。条件や失敗した調査を改めて確認するときは `survey --group terms --refresh` のように指定すると、robotsも含め共通ゲートで再取得します。robotsの通常キャッシュ期限は24時間です。

`collect` は新しいrunを作成しIDを出力します。既定は「あ」、**1回10 HTTP要求まで**です。`--from-survey` は保存済みの調査をこの収集の出典として取り込み、本文ハッシュを検証してから解析します。省略すれば新しく取得します。`--seed-page 2` は先頭が取得できない場合の調査に使えますが、ページ1を取得済みにするものではありません。

中点は一律に分割しません。代表記事と検索結果を照合したうえで異表記として確認できる行だけ、パス・原見出し・原読みが完全一致するレビューを登録できます。

```powershell
node collector/cli.js review-variants --path /kotoba/0005614200 --variants 白亜,白堊
```

これは保存した検索と個別記事の見出し・読み・ハッシュが整合する場合だけ登録できます。中点の意味そのものは確認者が判断する必要があります。他の項目への一般化はしません。レビューは `.local/verified-variants.json` に保存し、新しいrunへコピーします。

## 全接頭辞の収集・再開・更新

run `9f47a2d6-db36-449d-94f5-455490ae081f` は 2026-11-17 20:33 JSTに87検索範囲の全468ページの収集を完了しました。辞書は35,037見出し、解析保留は5,513行です。`complete: true` は指定した検索範囲のページ収集を示し、辞典全語への対応を意味しません。検証した同梱辞書は `data/published/`、完成したローカル世代は `data/generations/` に保存しています。

収集状態は次のコマンドで確認できます。日次枠の切り替えは翌日09:00 JST（00:00 UTC）です。再開時も既存runと保存した日次カウンターを使ってください。自動で翌日再開する設定はしていません。

```powershell
node collector/cli.js report --run 9f47a2d6-db36-449d-94f5-455490ae081f
Get-Content -Raw -Encoding UTF8 .local/gate.json
```

収集CLIは `.local/runs/RUN_ID/run.json` にキューと処理状態、`.local/gate.json` に日次カウンター・次回要求可能時刻・冷却期限を保存します。過去の収集で使用した `collection-job.json`、`latest-collection-report.json`、`collection-finalizer.stderr.log` はローカルの補助実行で作った記録であり、収集CLIが通常生成するファイルではありません。

```powershell
node collector/cli.js collect --full --from-survey
node collector/cli.js report --run RUN_ID
node collector/cli.js resume --run RUN_ID
node collector/cli.js reparse --run RUN_ID
```

`--full` は `collector/prefixes.js` の86接頭辞を対象にします。濁音・半濁音、ゐ・ゑ・を・ん、小書き、ゔも対象です。除外・清音への包含は仮定していません。`--prefixes はくあ` のような追加範囲も併用できます。ページ数は応答から動的に求めます。未調査の接頭辞は総件数・最終ページとも未確定です。検索接頭辞の完全性と辞典全体の収録範囲は別です。

`--full` でも既定の10要求上限を維持します。必要に応じて `--max-requests 20` のように指定できます（1～500）。UTC日次上限は500要求で、robots、検証、失敗、転送、再試行も数えます。再起動でリセットしません。全工程で同時実行1、応答終了後10秒以上＋0～5秒のジッターを設け、robotsの長い間隔を優先します。検索条件違い・反復ページ・件数変動・ブロックは停止します。

`resume` は同じキューと証跡を使い、成功ページを再取得しません。`reparse` はネットワークなしで保存本文を再解析します。HTMLや完了状態の保存が中断しても、保存済みの応答一式から復元できます。3試行目の取得後に保存で失敗した場合も、保存応答のハッシュを検証してから追加HTTP要求なしで復元します。試行上限は新しい取得が必要な場合に適用します。Ctrl+Cでは状態を保存し、進行中の応答処理の終了後に停止します。

429はRetry-After（秒／日時）と最低15分のうち遅い方まで全体を停止し、冷却後も自動再起動しません。401／403／CAPTCHA、robots拒否は即停止します。収集ページとrobotsの取得ではネットワーク障害・5xxを最大3試行し、待機は60秒、180秒＋ジッターです。`survey` の調査ページは5xxを再試行せず、その応答を保存します。連続3失敗後は原因と `.local/http/` の証跡を確認してください。再調査を明示的に始める場合のみ `node collector/cli.js reset-failures` で連続失敗停止を解除できます。冷却時間や日次要求数は解除されません。3試行を使い切ったページの再取得には、新しいrunを作成してください。

更新は新しい `collect` で別世代を作ります。古いrunと辞書を自動混合しません。件数変動を検出したrunも、新しい世代で取り直してください。

終了コードは0=指定範囲の処理成功、1=入出力・設定・スキーマ等のエラー、2=要求上限・中断・未完了、3=アクセス拒否・収集の解析／整合性検証による停止です。`survey` は検索DOMの解析エラーでは1を返します。また、0は調査保存の成功を示すだけで、調査先のHTTP 200や収集完成を意味しません。保存した5xx応答もあるため、出力のHTTP状態を確認してください。

## 辞書の出力・ビルド

```powershell
node collector/cli.js export --run RUN_ID
npm run validate
npm run build
```

指定した検索範囲のページ・件数が整合したrunだけ `data/generations/RUN_ID/` に出力し、検証後に `data/current.json` の参照を更新します。この操作はローカルファイルへの出力であり、公開・アップロードではありません。`complete: true` はそのrunの検索範囲についてのみ成立します。解析保留行があれば辞書はその分を含みません。

途中データは明示的に別の場所へ出力・ビルドします。完成世代の参照を更新しません。

```powershell
node collector/cli.js export --run RUN_ID --partial
node collector/cli.js validate --input data/partial/RUN_ID/dictionary.json
node collector/cli.js build --input data/partial/RUN_ID/dictionary.json
```

辞書は語→候補配列です。同形異読と同じ読みの別URLを保持し、確定できなければリンクを作りません。`validate` と `build` は共通の読み込み処理でJSON SchemaとURL形式を検証し、入力と同じフォルダーにmanifestがある場合に辞書のSHA-256を照合します。不一致や破損manifestはエラーとして終了します。合成辞書などmanifestがない入力も検証・ビルドできます。`package-data.js` による公開用出力ではmanifestが必須です。本文は時刻を含まず安定順で出力し、収集期間・範囲・不足・衝突・解析保留は別manifestに保存します。生成JSはJSON.parseと安全なシリアライズを使い、evalや外部HTML挿入を使いません。

同一URLで見出し・読みが矛盾する場合は、該当ページを失敗状態にし、応答・解析結果・停止理由を保存して終了コード3で即停止します。後続ページは取得しません。`report` の `conflicts` には失敗ページの解析結果も含めて矛盾URLを記録し、完成世代への出力を拒否します。部分出力ではそのURLを先に取得した候補も含めて除外します。矛盾を含むrunの再開も追加要求前に停止します。保存本文の `reparse` で再検証できますが、矛盾が残れば同様に停止するため、証跡を確認して新しいrunで取り直してください。

現在の公開用辞書の再ビルドと、保存した実HTMLでの再検証は次のとおりです。後半の2コマンドにはローカルに保存した亜の調査証跡が必要です。`verify-local.js` がその本文ハッシュを検証し、ブラウザ用の `.local/acceptance.html` を生成します。

```powershell
node collector/cli.js build --input data/published/dictionary.json
node scripts/verify-local.js data/published/dictionary.json
node tests/browser.js --input data/published/dictionary.json --html .local/acceptance.html
```

通常の `npm run build` と `npm run validate` は、同梱した `data/published/dictionary.json` を使います。このファイルがまだない開発環境では、`data/current.json` が指す完成世代を使います。個別の収集世代を試す場合は上記の明示指定を使ってください。

## ローカルデータの削除

収集プロセスが終了したことを確認してから、対象runの `.local/runs/RUN_ID/` と対応する `data/partial/RUN_ID/` または `data/generations/RUN_ID/` をエクスプローラーで削除します。完成世代が `data/current.json` の参照先なら、この参照も削除または別の完成世代へ更新してください。

調査本文は `.local/survey/`、HTTP証跡は `.local/http/`、中点レビューは `.local/verified-variants.json`、テスト画像等は `artifacts/` にあります。生成済み辞書も削除する場合は `extension/data.js` と `extension/content.js` を削除し、Chromeから拡張を削除します。**日次上限・冷却時間の維持のため、収集を続ける間は `.local/gate.json` を削除しないでください。** プロセスロックは通常自動解放され、異常終了したPIDのロックも次回起動で回復します。

ロックの取得・古いPIDの回収・解放は、排他的に作る `.local/collector.lock.guard/` ディレクトリで保護します。競合時は待たずに停止するため、別の収集が動いていなければ再実行してください。ロック操作の途中で異常終了してこのディレクトリが残った場合は、自動回収せず停止します。すべての収集CLIが終了し、別の起動処理もないことを確認してから、エクスプローラーで空の `collector.lock.guard` ディレクトリだけを削除して再実行してください。`collector.lock` が正常なJSONなら終了済みPIDは自動回収します。空・破損したJSONの場合も停止するため、同じ終了確認の後にそのファイルを削除してください。日次カウンターやキューは残します。

公開用ファイルに取得HTMLや収集キューを混入させないでください。今後も機能・修正・データ更新などの適切な作業単位で検証してコミットします。

## GitHub向けの公開データと配布

### 拡張機能のZIP

READMEのダウンロードリンクは、GitHub Releasesの最新版に添付した `kanjipedia-extension.zip` を参照します。公開するときは `extension/manifest.json` のバージョンに `v` を付けたタグを使い、対象コミットからChromeの読み込みに必要なファイルをまとめます。

```powershell
$releaseCommit = git rev-parse HEAD
git archive --format=zip --output=.local/tmp/extension-release/kanjipedia-extension.zip $releaseCommit extension/manifest.json extension/content.css extension/content.js extension/data.js extension/kotoba.js extension/kanji-data.js
```

実行前に[一時ファイルの運用](#一時ファイルの運用)に従って出力先を用意します。ZIP内の `extension/` にmanifestと参照先がそろっていることを確認し、同じコミットを指すGitHubリリースにこのファイル名で添付します。リリースを最新版として公開し、READMEからダウンロードを確認します。

### 言葉見出し用の漢字対応表

少数調査は既存の共有ゲート・ロック・日次枠を使います。次の調査グループは保存済み応答を再利用し、`--refresh`を明示した場合のみ再取得します。`kotoba-kanji`は螺旋と螺・旋の完全一致検索、`kanji-articles`は照合済みの両漢字本文、`kotoba-style`は螺旋から参照されるreset・common・pages・spの4つのCSSです。

```powershell
node collector/cli.js survey --group kotoba-kanji
node collector/cli.js survey --group kanji-articles
node collector/cli.js survey --group kotoba-style
node collector/cli.js export-kanji-seed
```

`export-kanji-seed`は追加HTTPなしで検索条件・文字・URL・記事・先頭リンクと各本文ハッシュを照合し、原表示と出典を`.local/kanji-runs/RUN_ID/records.json`、部分原本を`data/kanji/partial/RUN_ID/`へ保存します。この初期照合では確認済みの単一結果構造以外を採用しません。読み検索の本収集には別の`collect-kanji`・`resume-kanji`・`reparse-kanji`・`report-kanji`・`export-kanji`を使います。専用run・基準世代の継承・出力先・小規模収集で検出した件数不整合は[漢字の収集手順](kanji-collection.md)を参照してください。既存の言葉runと`data/current.json`は変更せず、不足・解析保留をmanifestに残します。

```powershell
node scripts/package-data.js --input data/published/dictionary.json --kanji-input data/kanji/partial/RUN_ID/dictionary.json
node collector/cli.js validate --kanji-input data/kanji/published/dictionary.json
npm run build
```

ビルドとvalidateは両辞書を独立したスキーマ・ハッシュで検証します。合成fixtureでは`build --input FILE --kanji-input FILE`で両入力を指定できます。公開パッケージでは両方のmanifestが必須で、不正な辞書・ハッシュ・漢字収集範囲では既存の公開物を書き換えません。漢字JSONは互換漢字・IVSを正規化せず、同じ文字の別URLは候補配列で保持し、同一URLの未説明の別字は拒否します。

字形衝突の確認済み文脈は、漢字辞書と同じディレクトリの`contexts.json`に分けて保存します。表記・読み全体・字・UTF-16位置・URLだけを含み、manifestの`contextsSha256`と検証します。ファイル欠落・未参照ファイル・ハッシュ不一致・候補外URL・余分な本文を拒否し、公開物への書き込み前に検証します。`--base`で新しい漢字runを作る際にも継承し、出力・公開用パッケージ・拡張のビルドまで保持します。公開manifestにはハッシュと`contextRecords`を記録します。

「芸」の対応を保存証跡から再生成する手順は次のとおりです。2つの調査グループは合計20記事に限定し、保存済み応答を再利用します。`enrich-contexts-kanji`自体は追加HTTPを行いません。追加16語の意味による判断と根拠は[字形衝突の記録](kanji-collisions.md)を参照してください。

```powershell
node collector/cli.js survey --group kanji-collisions --max-requests 6
node collector/cli.js survey --group kanji-collision-words --max-requests 20
node collector/cli.js enrich-contexts-kanji --run RUN_ID
node collector/cli.js export-kanji --run RUN_ID
node scripts/package-data.js --input data/published/dictionary.json --kanji-input data/kanji/generations/RUN_ID/dictionary.json
```

実行時は同梱文脈とページ内の先頭漢字リンクだけを参照し、追加検索は行いません。保存済みの園芸・芸閣・安芸のHTMLと共通CSSによる検証には`node tests/browser-kotoba.js --evidence`を使います。

### 漢字の網羅性の照合

`audit-kanji`は総画数索引の親字・旧字・その他の参照を収集し、読み検索由来の対応表とURL集合を比較します。`#soukakusuList`・`#soukakusuChildList`の実リンクから画数範囲、ページャーから各末尾を検出します。表示件数は完了判定に使いません。画数・現在ページ・項目構造・反復を検査し、エラー本文を空の一覧として扱いません。

```powershell
node collector/cli.js survey --group kanji-coverage --max-requests 8
node collector/cli.js audit-kanji --run stroke-coverage-20261128 --max-requests 20
```

キューと解析結果は`.local/kanji-audits/ID/run.json`に永続化し、同じコマンドで再開します。保存済みHTMLは`.local/survey/`からハッシュを検証して再利用します。共有ロック・HTTPゲート・日次枠を使い、失敗時は状態と停止理由を保存します。5xx等の再試行可能な失敗もその実行を停止し、次回実行前に共有待機を予約します。再開時も1ジョブ3試行までです。索引の照合完了は、読み検索の完了と独立した状態です。旧字URLを既存の漢字へ推測で割り当てたり、そのまま公開辞書へ加えたりしません。

三十一画の保存応答で確認した正常な空索引は、結果一覧自体を省略します。画数の選択・見出し・所定のコンテナ直下要素・空のページャーがすべて一致する場合だけ空索引として受け入れます。一覧の欠落や空の表だけで0件と判断しません。

索引の親字URLは10桁、`other`参照は確認済みの10～11桁を扱います。十二画6ページ目の皓の旧字参照`/kanji/other/00022778001/`で11桁を確認しました。これは照合用の参照URLであり、拡張の漢字リンク先や原本の親字URLを11桁へ拡張する変更ではありません。

旧字の添字が指す親字表記を、索引内の一意な親字URLへ照合します。画像は実際の画像URL同士で照合し、ファイル名から文字コードを作りません。添字だけでは決められない参照は、索引完了後に`audit-kanji-references --run ID --max-requests 10`で転送先を調べます。Locationを保存するだけでHTTPへの降格や別オリジンへ転送せず、収集済みの親字URLに限って照合します。要求・robots・拒否検査は共有ゲートを通し、元のHTTP証跡ともハッシュ・日時・Locationを検証します。参照キューは同じ索引runの`references.json`に保存します。取得失敗も保存し、通常の再開では再取得しません。原因を確認して再調査する場合だけ`--refresh`を明示します。共有ゲートの冷却・拒否・失敗停止は維持します。

公式配当表の調査・オフライン照合には次を使います。PDFは可逆なbase64と明示的な`bodyEncoding`でローカル保存します。バイナリ指定でも拒否画面・robots・日次枠の検査を保ちます。

```powershell
node collector/cli.js survey --group kanji-grade-reference --max-requests 6
node collector/cli.js survey --group kanji-variants --max-requests 6
node collector/cli.js survey --group kanji-grade-supplement --max-requests 6
npm install --prefix .local/tools/pdf pdfjs-dist@6.5.438 --no-audit --no-fund --ignore-scripts --cache .local/tools/npm-cache
node scripts/audit-grade-reference.js
```

検証依存環境は`.local/tools/pdf/`を再利用します。インストール時も本書の一時領域の設定を適用してください。2020年版の15ページ構造と10級～2級それぞれの累計を検査して2,136字を抽出し、`.local/kanji-audits/grade-reference-2020.json`へ照合結果を出力します。コードが異なる4字は、保存した親字記事の「異体字」欄を検査して別途照合します。この照合だけで通常字のキーを異体字へ流用しません。説明文やPDF本体は公開しません。1級・準1級や、同じ文字コードを使うPDFフォントの字形差はこの集合照合の対象外です。

`kanji-grade-supplement`は利用者が指定した辞典オンラインの1級・準1級・1/準1級の3一覧です。公式資料と分け、表示件数・実際の行数・固有項目URL・文字ラベルを検査します。参照サイトの画像に明記されたaltは参照元のラベルとして記録し、漢字ペディア画像との対応へ流用しません。画像自体は取得しません。

索引と配当表の照合後は`enrich-coverage-kanji --run RUN_ID`で保存証跡をオフライン検証してrunへ要約を付け、`export-kanji`と`package-data.js`で公開manifestへ反映します。`coverage.audit`は親字URL、2～10級、1級・準1級、別字体、IVSの判定を分けます。辞書のSHA-256に結び付け、`--base`から継承しても辞書が変わった世代では古い完了判定を公開しません。生HTML等は要約に含めません。

### 確認済みの旧字・異体字の別表記

追加調査は言葉見出しで観測した未対応の文字・画像・文脈を対象にします。全親字記事を巡回する収集は撤去しました。保存済み言葉検索HTMLは解析保留行・画像も含めて棚卸しし、既存の対応表で解決しない箇所だけ個別確認します。検索一覧と詳細見出しの表記差にも注意してください。確認済みの対応データと根拠の保存HTML・共通HTTP証跡は維持します。

親字の原本`dictionary.json`とは別に、同じディレクトリの`aliases.json`へ確認済みの表記と親字URLだけを保存します。manifestの`aliasesSha256`と検証し、基準世代の継承・出力・公開用パッケージ・拡張のビルドに含めます。画像や本文は含めません。ファイル欠落・未参照ファイル・ハッシュ不一致・未収集の親字URL・余分な項目を拒否します。原本に対する「同じURLの未説明の別字」の検査は維持します。

別表記対応表のschemaVersion 1は文字の`entries`だけ、schemaVersion 2は`entries`と画像URLの`images`を持ちます。親字辞書のschemaVersionとは独立した形式です。画像別表記はサイズ・枝番を含む同一オリジンの相対URL全体をキーにします。確認した旧字・異体字の欄と索引の添字から親字へ照合し、未登録サイズ・ファイル名だけの一致・画像から推定した文字コードへ流用しません。manifestの`aliasImages`は登録画像URL数です。実行時には独立した`imageAliases`として同梱し、従来の標準字体画像`images`と分けます。

```powershell
node collector/cli.js enrich-aliases-kanji --run RUN_ID
node collector/cli.js export-kanji --run RUN_ID
node scripts/package-data.js --input data/published/dictionary.json --kanji-input data/kanji/generations/RUN_ID/dictionary.json
```

`enrich-aliases-kanji`は追加HTTPなしで、保存した索引・参照転送・配当表・親字記事を再検証します。記事は親字を照合し、明示された旧字・異体字欄の文字だけを採用します。画像から文字コードを推定しません。ビルド時に原本と別表記の候補を合併し、同じ文字の別URLを上書きしません。原本・別表記のどちらかを変更すると古い`coverage.audit`を継承できないため、再照合してから出力してください。

少数調査の`kanji-alias-probes`・`kanji-alias-articles`・`kanji-alias-words`は、それぞれ確認対象6検索・4親字記事・2言葉記事です。既存の共有ゲートと保存応答を使います。採用範囲・保留は[網羅性の記録](kanji-coverage.md#確認済みの別表記をリンクへ反映)、保存記事を使ったブラウザ検証は`node tests/browser-kotoba.js --evidence`を参照してください。

`survey --group kanji-alias-zou --max-requests 4`は「弉」の対応を確認した奘の親字記事と言葉2記事を扱います。`kanji-collision-words`には、保留行の棚卸しで見つかった「芸える」も含めています。取得済み本文は再利用し、`--refresh`を付けない限り再取得しません。採用結果と点検範囲は[網羅性の照合](kanji-coverage.md)に記録しています。

別表記406字の採用後も既存の言葉辞書に現れた未対応19文字は、次の少数調査で確認します。全収録文字を一字ずつ検索する方式ではありません。

```powershell
node collector/cli.js survey --group kanji-alias-word-probes --max-requests 20
node collector/cli.js survey --group kanji-alias-word-articles --max-requests 20
```

後者は保存検索の条件・本文ハッシュ・正常0件・原本内の親字または画像・URLを検査してから、重複しない候補記事だけを取得します。表示件数と実際の行数を別に記録し、ページャーがある未知の構造は拒否します。検索の5xxは正常0件にせず失敗として保存し、候補を作りません。照合記録は`.local/kanji-audits/word-alias-probes.json`、本文は既存の`.local/survey/`に保存します。検索結果だけでは別表記を採用せず、記事の旧字・異体字欄の検査を経て`enrich-aliases-kanji`で反映します。途中停止後も同じコマンドで保存済み応答を再利用できます。

保存した検索の失敗原因を確認して再調査する場合は、`survey --group kanji-alias-word-failed --refresh --max-requests 3`で失敗した検索だけを再取得できます。正常に完了した検索は再取得せず、共有ゲートの待機・拒否・日次枠を維持します。その後、記事確認のコマンドを再実行します。記事の失敗応答は通常のsurveyと同様に保持します。

### 下つき用の言葉辞書

2026-11-15のユーザー判断に基づき、言葉の表記・読み・URLの対応表を公開対象にします。配布先はGitHubのみとし、Chromeウェブストアへの公開・申請は行いません。説明本文、画像、取得HTML、HTTPヘッダー、認証情報、キューは配布しません。調査で確認したサイトの記載とプロジェクトとしての公開判断は、[サイト確認記録](site-status.md)に分けて記録しています。

公開用スナップショットと読み込み用拡張ファイルを更新するには、検証済みのローカル辞書を明示して実行します。

```powershell
node scripts/package-data.js --input data/generations/RUN_ID/dictionary.json
npm run validate
npm run build
```

`package-data.js` は入力manifestのSHA-256と辞書スキーマを検証し、対応表と収集範囲の要約だけを `data/published/` にコピーして拡張をビルドします。途中のrunを公開する場合は入力を `data/partial/RUN_ID/dictionary.json` にし、manifestの `complete: false`、不足ページ、解析保留を維持します。
