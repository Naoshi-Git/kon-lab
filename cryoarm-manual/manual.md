---
title: CryoARM 撮影一気通貫マニュアル
created: 2026-07-29
updated: 2026-12-08
status: draft
basis: 260809手書き最終版 + 260810実機walkthrough + 261208現場教示
source_pr: Naoshi-Git/Git-dir#40 (synced through 763e768f)
audience: CryoARM の操作訓練を受けた初回・低頻度担当者
scope: Sample 名登録から自動撮影開始後の初期確認まで
machine_scope: 難波研 CryoARM + Gatan K3 + SerialEM（初号機・弐号機の差分を含む）
tags:
  - cryoem
  - cryoarm
  - serialem
  - protocol
---

# CryoARM 撮影一気通貫マニュアル

## 1. このマニュアルの目的と根拠

このマニュアルは、CryoARM の操作訓練を受けた担当者が、**Sample 名の登録から自動撮影開始後の初期確認までを、上から順に一続きで進める**ための手順書である。単なるボタン列ではなく、「いま何を合わせているのか」「次に何ができればよいのか」を理解しながら進められるようにする。

基本骨格は、2026-08-09 に後輩が追記した61ページの手書き最終版とする。2026-08-10にはこの手書き最終版を見ながら実機を上から操作し、その際に確認できた追加知見を反映した。**260809手書きと260810実機操作が食い違う場合、現行ラボ運用については260810実機walkthroughを優先する。** 操作動画・元音声は実施順と理由のcross-check、公式印刷本文・PPTXは機能説明、fallback、機体差の補助に使う。

Dose、Defocus、撮影数など試料依存の値は過去例をそのまま既定値にしない。機体やSerialEM scriptが更新された場合は、実画面を確認してsource noteを更新する。

本書の範囲は、自動撮影を開始し、最初の1グループ相当が正常に処理され、Log／Navigator／frame出力を確認するところまでとする。長時間撮影中の当番、撮影完了後のデータ移送、装置終了操作は別手順で扱う。

## 2. 操作全体の流れ

**Sample 登録 → 前session終了 → SerialEM起動 → Batch Grid Map → Grid Load → Atlas–Square補正 → Square登録／Square Map → Low Dose beam → slit → Square–View補正 → Z → Screening → Multi-shot／Hole選択 → Coma/Stig → Final TestShot／Camera → Record–View補正 → Final Acquisition → 初期取得確認**

特に重要なのは、倍率を変えた後の位置補正、Low Dose各modeのbeam、Z、Record–Viewの位置関係、TestShotとCamera timing、最終保存先である。ここがずれたまま進むと、後段の自動撮影が動いていても正しい場所・条件で撮れていない可能性がある。

## 3. 操作を止める場面

対象外GridをLoadした、Grid ID／Sample／Navigatorが一致しない、見慣れない警告が出た、位置補正が反復しても収束しない、AutoFocusが繰り返し失敗する、Navigatorが進まない、frameが保存されない、といった場合は先へ進まない。

起動時などの既知popupは、**完全に同じ文言と同じ機体・SerialEM環境であることを確認してから**過去の回答を参照する。似た警告を同一視しない。

---

# Part I. 起動と Atlas

## 4. Sample 名を登録する

中央上モニタの `Sample Storage` で、自分のGridが格納されていることを確認する。対象行の `Cartridge information` を開き、`Sample` 欄へ試料名を入力する。

Grid ID、Sample名、実物のマガジン位置を対応させて記録する。複数Gridの日は、このIDを後のMulti Grid Operations、Navigator、保存folderでも一貫して使う。

## 5. 前の SerialEM session を閉じる

前利用者のSerialEMが残っている場合は先に終了する。Log保存を尋ねられたら `Yes` を選び、前sessionのLogを失わない。既存Navigatorも、所有者・保存先が不明なまま上書きしない。

## 6. 当日の保存先を用意する

Atlas／Navigator／Square Mapと、最終frameの保存先を混同しない。`Set Current Dir` で選ぶ親directoryの下に当日folderを作る。

260809手書き基準では、親directoryは機体ごとに分かれている（初号機 `Imai`、弐号機 `Kon-Lab` の記録）。実際には、その日の本体で現在使われている親directoryを確認してから作成する。

## 7. SerialEM を起動する

施設指定の `Zero-Fring`／`Zero_fring(e)` 系iconを起動する。JADAS、MDSが起動している場合はOFFにする。

電顕本体でbeamが正常に出ていることを確認する。現行手書き基準のEmission目安は、初号機 約10 µA、弐号機 約6–7 µA。beamが立ち上がっていない場合に限り、`Ten One Line Scripts > Long Operation FF` を使用する。正常時に反射的に実行しない。

起動時に既知とされるpopupは、現在の全文が過去記録と一致するときだけ既知回答を使う。この時点でPixel sizeも日次記録へ残す。

## 8. Batch Grid Map を取得する

`Setup_MultiGrid_Batch-GridMap` を実行し、本体倍率がAtlas用（現行手書きではx50）へ変わったことを確認する。自動で開かない場合は `Navigator > Montaging & Grids > Multiple Grid Operations...` を開き、必要なら `Run Inventory` → `Get Names` を実行する。

Atlasを取得するGridだけを選択し、`Acquire Grid Maps` をONにする。`Set States` から当日のGrid Map Imaging Stateを選ぶ。`Run Script at end` は `AfterTakeGridMap` とし、不要なMedium Mag／Final Acquisitionが同時に有効になっていないことを確認する。

現行手書き基準のGrid Map用CLは、初号機200 µm、弐号機Open。script／EMPropertiesが自動で入れる構成では、実行後の本体表示がこの状態になったかを見る。

`Set Current Dir` で当日folderを選び、`Start Run`。Montage Setupが出たら対象Grid、倍率、保存先を見直して開始する。選択したGridのAtlasが順に完成するまで、手動で別GridをLoadしない。

一度中断したMulti-grid sessionを再開する場合は、`Navigator > Montaging & Grids > Reopen Multi-grid Session` から当日folderの `.adoc` を開き、Grid／Navigator／保存先が一致することを確認してから再開する。

---

# Part II. Grid Load、Atlas–Square、Square Map

## 9. 観察する Grid を Load する

Atlasを比較して観察するGridを決める。本体のSample Storage／Stageで対象Gridを選び、Cartridge Controlの `Load` を実行する。Load中の点滅が消え、交換が完了するまで待つ。

Multi Grid Operationsでも同じIDを選択し、`Open Nav`。NavigatorがそのGridの `.nav` に切り替わり、Atlasを表示できることを確認する。**Stage上のGrid、Sample名、Multi Grid OperationsのID、Navigatorの4者が一致してから次へ進む。**

## 10. Atlas と Square 倍率を合わせる

Atlas上で、Square倍率へ移っても再同定できる基準を選び、Marker → `Add Marker` で登録する。

目印は、単なる小さな点状のゴミより、**大きな氷の塊、非対称な形、2つ並んだ特徴、edgeと汚れの組合せ**のような、大きくずれても「同じものだ」と分かる構造がよい。倍率を変えると想像以上に位置がずれることがあるため、別のゴミを同じ目印と誤認しないことが重要である。本撮影候補への不要照射を避けるため、可能なら撮影優先度の低い周辺の特徴を使う。

`CallSquareMag` を実行し、当日のSquare Imaging Stateへ移る。印刷本文x150、動画／過去手書きx200の例があるため、**数値ではなく現在のImaging Stateと本体倍率を正本にする。**

登録pointを選んで `Go to XY`。ステージ停止後、必要なときだけgun valveを開き、蛍光板／Screen Cameraとステージコントローラで特徴を中央付近へ寄せる。`View` で撮影し、同じ特徴にMarkerを置く。

Navigatorで元のAtlas pointを選び、`Navigator > Transformations > Shift to Marker`。260809原本の当時画面では、`Which item to shift` と `Saving shift for reuse` はともに中央の選択肢を使う記録である。現行dialogの文言が同じ意味であることを読んで確認する。

`OK` 後、同じpointへ再度 `Go to XY` → `View`。同一特徴が再現するまで反復する。

## 11. 撮影候補 Square を登録する

Atlasを表示し、`Add Points` で候補Squareを選ぶ。後から追加するより、明らかな不良Squareを除いて最初は多めに確保する。

Squareは飛び飛びに選ばず、**ステージの長距離移動を減らすよう、近いSquareを順にたどる。** 「完全な一筆書き」にすること自体が目的ではない。

**最初と最後には、Holeが明瞭で比較的きれいなSquareを残す。** 後段のLow Dose beam、AutoFocus、Coma/Stig、Record–View調整に使う。

`Stop Adding` 後、対象itemをまとめて選択し、`Acquire` を付ける。Navigatorに `A` が付いたことを確認する。

## 12. Batch Square Map を取得する

Multi Grid Operationsで対象Gridを選び、`Acquire Medium Mag Maps` のみを有効にする。`CallSquareMag`、当日のStates、`Set Mapping Parameters` を確認する。

Square Mapを開始する前に `Camera & Script > Setup > Record` でExposure timeを1.0 s、Dose Fractionation modeをOFFにする。これはSquare Map取得用の条件であり、後の本撮影Camera条件とは別物である。

`Acquire at Items` では、`Run Script before Action = BeforeTakeSquares`、`How often run task = Only at start of group`、`Run Script after Action = AfterTakeSquare`、`Close gun valve at end = ON` を現行基準とする。

`Start Run`。全 `A` itemにSquare Mapが作られ、Navigatorに追加されたことを確認する。

---

# Part III. Low Dose、beam、slit、Square–View、Z

## 13. Low Dose Record mode へ移る

最後に残したclean Square／軸合わせ用Squareへ移動してから `CallRecordMag` を実行し、Low Dose ControlのRecord modeへ移る。

現行手書き基準のRecord用CLは、初号機50 µm、弐号機5 µm。script／EMProperties実行後、本体表示が意図したapertureになったことを確認する。

2026-12-08の現場での教示では、CL1とCL2のうち調整対象は `CL2` aperture。今回の教示を記録し、機体差や他のImaging Stateにも共通するかは未確認とする。

## 14. Low Dose の各 mode を理解する

ここからは、単に `Rec → View → Focus → Trial` と押すのではなく、各modeの役割を意識する。

**Record (Rec)** は本撮影条件。260810実機walkthroughでは約x60kで、最終movie取得の基準になる。beam centeringとslit補正はRecordを基準に行う。

**View** は約x8000で、Holeを探す、Square内をScreeningする、位置を確認するための観察mode。Final movie取得には使わない。

**Focus** はHole外の領域でAutoFocusを行うためのmode。

**Trial (Try)** はbeam centeringで重要なmode。Record／View／Focus／Trialが相互にずれていないことを確認する。

**Preview** はRecord条件側の基準像を取得するために使い、後段のRecord–View位置合わせで特に重要になる。

## 15. beam をセンタリングする

最初から手動でSHIFT X/Yを探すより、現行scriptの `CenterBeam` を先に実行して粗く中心へ寄せると作業しやすい。scriptが正常終了しても、それだけでcentering完了とはしない。

Recordでgun valveを開き、蛍光板を下ろし、本体 `SHIFT X/Y` でRecord beamを中央へ合わせる。その後 `Rec → View → Focus → Trial` の順に切り替え、各beamを確認する。

View／Focus／Trialがずれているmodeでは `Additional beam shift` を有効にしてX/Yを調整し、調整後はチェックを外して通常状態へ戻す。2～3周切り替え、modeを往復しても中心が再現することを確認する。

## 16. slit を補正する

slit補正は、**本撮影に使うRecord条件で行う。260810実機walkthroughでは約x60k Record、slit widthは20 eV。**

Energy filterは、試料を通過した電子のうちエネルギーを失った非弾性散乱成分を主に除き、zero-loss近傍の電子を選択してbackgroundを減らす。20 eVはそのenergy-selection windowの幅であり、slit補正では本撮影条件でそのslit／energy filterの位置を正しく合わせる。

機械的な補正は、蛍光板を下ろし、slitを `In`、`Multi Function` を押す。本体モニタを見ながらノブを反時計回りへ回して影を出し、次に時計回りへ戻して影が完全に消える位置を探し、**そこからさらに時計回りへ10ノッチ**。

終了後はgun valveを閉じ、蛍光板を上げる。slit `Width`（eV）を日次記録へ残す。

## 17. Square Map と View の位置を合わせる

Square Map上で、Viewでも再同定できる目印を選び、Marker → `Add Marker`。

ここでも小さな単独のゴミではなく、**大きな氷、非対称な構造、複数特徴の組合せ**を使う。Square倍率とView倍率では位置が大きくずれる場合があり、特徴の弱い目印だと別物を選びやすい。

大きな移動時はgun valveを閉じ、`Go to XY/XYZ` 後に必要な観察状態へする。Viewで同じ特徴を撮影し、Markerを置く。Navigatorで元のSquare Map pointを選び `Navigator > Transformations > Shift to Marker`。更新pointに再度移動してViewで確認し、同じ特徴が中央へ再現するまで反復する。

成功条件は倍率の数字ではなく、**Square Mapで指定した地点がViewで再現すること**である。

## 18. YoneoHole を確認し、Eucentric focus と Z を合わせる

Z合わせ前にYoneoHoleが起動していることを確認する。通常はWindows右側taskbarに黒いTerminal／Command Prompt系iconがあり、そのterminal内で `YoneoHole.bat` が動いていればよい。起動していなければDesktop上の起動用icon／batから起動する。

clean Holeを `Shift + 右ドラッグ` で画面中央へ移動し、ViewでHole全体が中央にあることを確認する。

2026-12-08の現場教示では、Hole内の微調整は `右ドラッグ` のみでもよい。ただし移動量はHoleの直径程度までとする。Shiftなしの右ドラッグはImage Shiftであり、beamの向きへの影響があるとの教示を受けた。大きな移動には `Shift + 右ドラッグ`（stage移動）を使う。

`Ten One Line Scripts > Set Eucentric Focus` を実行する。**正常なら短時間ですぐ終了する。** 長時間止まったように見える場合は正常終了とみなさない。

続けて `Auto Focus Script(s)` を実行し、Logの完了表示を確認する。本体ZとNavigatorのZが15 µm以上異なる場合、対象となるSquare群へ `Update Z` を反映する。

AutoFocusが失敗した場合は連打せず、Hole中央、YoneoHole、View像、Zの大外れを確認して戻る。

### AF failed 時の切り分け（2026-12-08 現場教示）

`AF failed` が出た場合は、長く変更したラベルを元の短いラベルに戻す。現場では長すぎるラベルがエラー原因となる場合があるとの教示を受けた。

次に焦点の探索範囲を外れていないか確認する。現場メモでは「±30程度」「-11だったため-120や80を試す」との説明があったが、対象パラメータ・単位・符号・設定箇所は未同定。これらの数値を一般的な操作値として適用せず、実機担当者と確認する。

それでも失敗する場合、Test Shotを使ってThon ringの出現を確認し、像が安定してringが確認できる状態で再試行する。待ってもringが得られない場合は連続撮影を避け、担当者に相談する。

Slit異常が疑われる場合は、AF failedのみを根拠に調整せず、Record条件で§16のslit状態を確認し、必要時に施設手順に従って補正する。通常の再補正は§24のComa/Stig後。

---

# Part IV. Screening と撮影点作成

## 19. Square を Screening する

Navigatorから調べるSquareを開き、Holeに `Add at Marker`。移動後にView、必要に応じてAutoFocusを行い、氷厚、Hole形状、汚れ、粒子／TMV等を確認する。見たい領域は `Shift + 右ドラッグ` で中央へ移す。 Holeの直径程度までの微調整はShiftなしの右ドラッグでもよい（§18参照）。

長距離移動中は不要照射を避け、観察に必要な状態へしてから撮像する。

Screeningでも `Test Shot` を使う。ここではSquare／Hole評価用であり、本撮影Dose決定用とは別工程。Exposure timeを反映するか聞かれるpopupはScreening中は `No`。

2026-12-08の現場メモ：Test Shotを「ビームChill」としても実施するとの教示。用語の正式表記、目的および実施条件は未確認のため、標準手順としてはまだ規定しない。

### Screening結果を色で管理する

Square番号だけのメモでは迷いやすいため、`Navigator > Color` を使って状態を色分けする。

260810実機で使いやすかった運用例は、Yellow = 次に優先して見る候補、Green = 良好で本撮影候補、Magenta = 不良で候補から落とす、Red／default = 未整理または採用しない領域、である。

色自体を絶対規則にする必要はない。**未評価・良・悪をNavigator上で一目で区別できること**が目的である。

## 20. Multi-shot を設定する

最初のclean Squareへ移り、Holeを `View` で撮影して画面中央へ置く。ここで `Navigator > Montaging & Grids > Set Multi-shot Parameter` を開く。

`Do records in multiple holes` がONになっていることを確認する。260810現行運用ではmulti-holeは通常 **5×5**。1 Hole内は3 shots、main ring distance 0.38–0.40 µm、circle diameter 0.7 µmを現行基準とする。

数値を入れるだけで終わらせない。表示されたmulti-shot patternについて、**Holeの真ん中を実際にクリックしてpattern中心を合わせる。** 今回のwalkthroughでは、pattern中心がわずかにずれた事例があった。

Multiple Record Setup／Multiple Hole Setupのwindowは、この後もMap Hole Vectors等で使うため、設定直後に `OK` を押して閉じず、開いたまま進める。

Hole vectorに関する確認popupは、現行手書きでは `Yes Always` の運用記録がある。文言が異なる場合はその場で確認する。

## 21. Hole Finder で撮影範囲を作る

対象Squareを選択し、必要なら `Add Polygon` で撮影領域を囲う。描画を戻すときはBackspaceを使える。

`Navigator > Montaging & Grids > Find Holes in Regular Grid` → `Find Holes`。Hole格子と一致するようdiameter、spacing、edge、intensity／cutoff等を調整し、画像上で採用・除外の結果を確認する。

`Make Navigator Points` を実行する。

## 22. Map Hole Vectors と Combine Points

Multiple Record Setupの `Map Hole Vectors` を実行し、Hole Finderの格子とmulti-hole vectorを対応させる。

`Navigator > Montaging & Grids > Combine Points for Multishot` を開き、`In same group as current point` の状態で `Combine Points`。各Squareの結果を目視し、edge、汚れ、厚すぎる領域、不自然なpointを除外する。

`If combined item has < ... holes` は、**260810実機では <5 holes程度を除外する目安**で問題なかった。これは少数Holeしか残らないgroupを撮らないための実務上のcutoffであり、試料条件によって変更可能。

Squareごとに `Navigator > Save`。全Square終了後、`Count Movie records`／同等scriptを実行し、Hole数とmovie数をLogから記録する。

---

# Part V. Coma/Stig、Dose、Camera、Record–View

## 23. Coma・非点補正の前にもう一度センタリングする

最初または最後のclean Squareへ戻り、薄くきれいな視野を選ぶ。必要ならAutoFocusでZを合わせる。

Coma/Stigの前に、もう一度 `CenterBeam` で粗センタリングし、`Rec → View → Focus → Trial` を確認する。centeringがずれて視野端やedgeが入った状態では補正が不安定になり得るため、できるだけきれいな視野にしてから補正へ入る。

ScreeningでDefocusを大きくしていた場合は補正用へ戻す。過去手書きには `Focus/Tune > Set Target = -1.4 µm` の実施例があるが、試料計画を優先する。

## 24. Coma/Stig を実行し、終了後も再センタリングする

`FullAutoAlignComaAndStig` または `AlignComaAndStig` を実行する。

終了後に「現在のRecord state／detector設定等を保存するか」に相当するpopupが出た場合、**260810現行運用では `No`**。初心者が既存の基準設定を上書きしないためである。

補正後は再度 `CenterBeam` を使い、`Rec → View → Focus → Trial` を確認する。特にTrialを中心へ合わせ、mode間の中心が相互に整合することを見る。

その後、**約x60k Record条件でslit補正をもう一度行う。** Coma/Stigを通した後も、本撮影に使うenergy-filter条件を最終状態へ合わせておく。

自動補正が止まる場合は、公式手順の `Correct Astigmatism by CTF`／`Coma-free Alignment by CTF` へ戻る。成立しないまま本撮影へ進まない。

## 25. Final TestShot で Dose と Camera timing を決める

このTestShotはScreening用ではなく、**本撮影のDoseとCamera timingを決める最終測定**である。

膜がなく真空になっている領域へ移動し、Viewで何もないことを確認する。`Test Shot` を実行し、LogのTotal dose、Dose per frame、Exposure time、Frame time、Number of framesを記録する。Ice thicknessが表示される構成ではそれも確認する。

Exposure time／Frame timeを反映するか聞かれるpopupは、**Final TestShotでは `Yes`**。Screeningの `No` と取り違えない。

Dose targetは試料固有。過去の80 e-/Å²、2 e-/Å²/frameなどは実施例としてのみ参照する。

## 26. Camera Setup と保存条件を決める

`Camera & Script > Setup > Record` を開く。Dose Fractionation modeをON、Save framesをONにし、Final TestShotのExposure timeとFrame timeが一致していることを確認する。

**Processing は `Gain Normalized` になっていることを必ず確認する。ここは見落とさない。**

一方、File Optionsには `Save unnormalized frames even if Gain Normalized is selected` の項目があるため、画面表示用Processingと保存raw frameの正規化状態は別に理解する。

`Set File Options` では、Base nameは `img` のまま変更しない。連番・label等も既存正常Runと揃える。

**`Set Folder` は触らない。** 現行Multi-grid workflowではFinal保存先を後段のFinal Data Parametersで管理するため、Setup側のSet Folderを変更して別経路を混在させない。

## 27. Record と View の位置を手動で合わせる

最初のclean Squareへ戻る。目印には、**氷と氷の隙間、特徴的なedge間**など、PreviewとViewの両方で同じ場所だと判断できる構造を使う。

まずViewでSquare内の目印へおおまかに当たりをつける。次に `Preview` を撮り、Record側の基準像として氷と氷の隙間等を中心へ置く。その後 `View` を撮り、Previewと同じ位置へView側を合わせる。

View像がずれていれば、**Shiftを押さずに右ドラッグ**してPreviewで見えた中心へ特徴を動かす。これはstage移動ではなくViewのImage Shift／offset調整である。`Offsets for: View > Set` で保存する。

最後に **Preview → View** を再取得し、同じ特徴が一致することを確認する。`Shift + 右ドラッグ` のstage移動と混同しない。

---

# Part VI. Final Data Collection

## 28. Final前の状態を戻す

Finalへ入る直前に、Record用CL、Rec／View／Focus／Trialのbeam、Record–View offset、slit、aperture、Final TestShotとCameraのExposure／Frame time、Navigator保存をもう一度一連で確認する。

## 29. Run Final Acquisition を設定する

Multi Grid Operationsで `Run Final Acquisition` をONにし、対象Gridを確認する。

`Set Final Data Parameters` では、260809原本の2.10で追加された新項目を現行実機でもそのまま使用する。

- `Make frame directories under grid directories` → ON
- `Set vectors for multiple Records from: Setting for each grid`

`Acquire at Items` では `Run script` をONにし、`SPADataCollection` を選ぶ。Screening用scriptと取り違えない。

Manage Nitrogen、Flash FEG、ZLP alignmentは当日の施設設定を確認して用いる。

### Defocus cycleのstep数

両端を含めるため、step数は

`(|to - from| / interval) + 1`

で数える。

例えば -0.7 µm から -2.2 µm まで0.1 µm刻みなら、差は1.5 µmなので、`1.5 / 0.1 + 1 = 16 steps`。

Defocus範囲そのものは試料固有であり、この例を既定値にはしない。

## 30. Start Run と初期確認

`Start Run` の直前にもう一度beam centeringを確認する。

Objective aperture関連のpopupは、260809現行手書きでは `Yes` の運用記録がある。完全に同じprompt／機体状態であることを確認できる場合だけ従う。

開始後はNavigator item、Log、frame directoryを同時に見る。標準の5×5 multi-hole × 3-shot構成では、25 holes × 3 = 75 acquisitionsが最初の完全なgroupの目安になる。欠損・除外がある場合は実際のitem数を正本とする。

**最低でも最初の1 group相当が正常に進み、LogとNavigatorに致命的エラーがなく、frameが保存されていることを確認してから装置を離れる。** `Start Run` を押しただけでは撮影開始完了とみなさない。

## 31. 途中停止・再開

通常停止は `End Nav`／`End Navigator` を使い、現在処理が安全に止まるのを待つ。STOPを使った場合を含め、停止後は `SetImageShift 0 0` を実行してImage Shiftを基準へ戻す。

停止時刻、最後に正常取得したitem、未完了item、Log、frame保存状態、Navigator保存状態を記録する。Multi-grid sessionそのものを閉じた後の再開は、`Reopen Multi-grid Session` から当日 `.adoc` を開き、Grid／Navigator／保存先を再確認する。

## 32. よくある異常と戻り先

Multi Grid Operationsが動かない場合はGrid名先頭の `N/n` を確認する。Image Shift撮影でHoleが徐々にずれる場合はHole vector精密化／`Step To & Adjust IS` へ戻る。beam edgeが見える場合はRecord／Trial beam centerを確認し、`CenterBeam` と手動centeringへ戻る。

Logの赤字は、既知scriptで動作継続可能な例がある一方、赤字全般を無視してよいわけではない。初見エラー、Navigator停止、frame欠損を伴う場合は停止する。

UltraFoilでSkipが頻発する場合や20時間超の長時間runでは、公式資料にOL apertureの記載がある。現行施設運用を確認して実施する。

### Multi Grid operationを使えない場合のfallback

標準workflowが正常動作しないときだけ、公式手順の非Multi-grid routeへ切り替える。Navigatorを開き、`CallAtlasMag` → Screen Cameraでbeam center → Full Montage → Montage ControlのStart。Square候補をAcquireにし、`New file at item`、File Properties、Save Asを設定し、`Acquire at Items` で `BeforeTakeSquares`／`AfterTakeSquare` を使ってSquare Mapを作る。その後は通常手順と同様にHole Finder、Coma/Stig、TestShot、Camera、CL／beam／Record–Viewを確認して収集する。

fallbackへ移ったことを日次記録に残し、標準Multi-grid手順と設定を混在させない。

---

## 33. その日の記録

実施日、担当者、機体、Grid ID／Sample、Pixel size、SerialEM setting、主要script版、Atlas／Navigator／frame保存先、Atlas／Square／View／Record倍率、CL／Objective aperture、slit Width、Z／Update Z、Multi-shot配置、Hole／movie数、Coma/Stig結果、TestShot Dose、Exposure／Frame time、Defocus range、Camera変更点、開始時刻、警告と対処を残す。

既定から変更した値は、「何を」「なぜ」変えたかも残す。

## 34. 関連する根拠資料

本文の調査過程、資料間の不一致、採否判断は同directoryの `source_notes` に分離する。

現行版では、以下を主なsourceとして照合している。

- `source_notes/09_実機Walkthrough_FB_260810.md` — 260810実機操作での訂正・追加知見
- GitHub `01_Inbox/260809-1350_CryoSPARC手書き3.md` — Gemini二次解釈
- 61ページの260809手書き最終版PDF
- 1:48:17の操作動画／音声
- 公式PDF／PPTX、Version1／Version2手書き資料

260809最終版から260810実機walkthroughで変更した箇所は `09_実機Walkthrough_FB_260810.md` を参照する。
