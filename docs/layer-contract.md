# J-Space 圖層契約（Layer Contract）

2026-12-28 訂立。起因：繞行時標籤反覆被一塊半透明色塊洗掉，追了好幾輪。
隔離實驗（`qa-skin/iso-*.png`，同視角逐層關閉）指名元兇是**關聯節點的
halo 球殼**——固定半徑 0.56 世界單位的透明球，對半徑 0.34 的小節點來說
是一片直徑 1.6 倍本體的填色圓盤，滑到任何標籤後方就把字洗掉。
問題不在某一顆星，在於「皮」與「圖層保證」綁在一起：每次換皮、調透明層，
標籤可讀性就得重驗一次。本契約把三層拆開，讓換皮永遠不碰標籤。

## 三層與規則

### 1. 本體層（皮住這裡）
- 節點本體：表面紋理、顏色、發光。**永遠不透明、永遠寫深度**
  （`transparent: false`、`opacity: 1`、`depthWrite: true`）。
- 換皮只准動這一層的參數：色盤（`typeColors` 身分色 → `deriveNodeCelestialPalette`）
  與紋理生成器（`createCelestialSurface` 的 painter）。
- 身分色（`getNodeColor`／側欄／類型色相）不是皮，不隨主題變。

### 2. 光層（透明元素全歸這層）
- 成員：大氣殼、halo 殼、flare／corona 精靈、本體 shader 內的 reflection pool。
- **硬規則：任何光層元素在標籤帶（本體盤面中央帶，`dot(N, V)` 高值區）的
  貢獻必須為零**——不是調暗，是結構性歸零：
  - 球殼一律用工廠 `makeHaloShellMaterial`（fresnel rim：面中心 alpha ∝
    `(1-|dot(N,V)|)^2.4` ≈ 0，只剩邊緣細環），半徑必須與本體成比例，
    **禁止固定世界半徑**（固定半徑就是這次元兇的成因）。
  - 大氣殼（`createSummonAtmosphereMaterial`）rim 之外另有明文的
    label-band dip 乘算，中心恆為 0。
  - reflection pool 的中心 dip 是 **1.0（全零）**，不准只寫 0.6 之類的
    「調暗」值。
  - 扁平環（RingGeometry）不是填色盤，沿用 `makeHaloMaterial` +
    back-arc 處理即可，但不得改成填色圓盤（DiscGeometry 全圓填色禁止
    出現在標籤可能經過之處）。
- 新增光層元素時，先回答一句：「它在標籤帶的貢獻如何歸零？」答不出來
  就不准上。

### 3. 標籤層
- 可讀性是契約，不是調參結果：標籤 renderOrder 42–48、`depthTest` 開、
  錨點 1.12R、白字＋深色描邊／柔影背襯（`createNodeLabelTexture`）。
- **自身深度保證（2026-12-28 晚間獵捕定案）**：標籤 sprite 的平面恆
  垂直於相機 forward 軸，錨點卻沿「節點→相機」軸出去——節點離軸時，
  平面靠畫面外側的那一翼會斜插回本體前半球，被 depth test 咬掉一個
  圓形缺口（實錄：邊緣節點末字被削成碎片、凍結幀首字被吃掉只剩一截
  筆畫，缺口內是本體表面的掠射糊斑）。逐層隔離實證：關 reflection
  pool 缺口原封不動；關標籤 depthTest 或關本體 depthWrite，字即完整
  復原——**元兇是標籤被「自己的本體」深度剔除，不是任何光層的洗字**。
  修法是幾何保證、不是調參：標籤迴圈每幀把錨點沿自身視線拉向相機
  （螢幕位置不變），直到整個 sprite 平面的 view-depth ≤ 本體最近點
  view-depth − 0.03，本體在任何角度／距離都咬不到自己的標籤；
  鄰居本體的跨節點遮擋不受影響（`depthTest` 保持開）。
  新增標籤種類（如召喚籤號）必須走同等保證，不准只給 1.12R 錨點
  就上線。
- 任何換皮、調光層的工作都不需要、也不應該動標籤層。標籤異常分兩類
  查：**被洗**（整片變淡）→ 查光層是否違反第 2 層規則；**被咬**
  （圓形缺口、單字消失）→ 查深度保證是否被繞過。不要搞混、不要
  回頭改標籤視覺設計。

## 主題預設（換皮的唯一入口）
- 結構：`src/scene/celestialThemes.ts` 的 `CELESTIAL_THEMES`。
  預設只能改：本體色盤的色相／飽和／明度偏移、星塵色相偏移。
- 切換：URL `?theme=<id>`（預設 `default` 為恆等預設，出貨長相不變）。
  表面貼圖 cache key 含 theme id，不同預設不混皮。
- 範例：`newyear`（跨年：整體往金紅暖移、星塵跟暖）。驗證方式：
  `qa-harness.html?...&theme=newyear` 截圖對照——版面、標籤、光層
  行為必須與 default 完全同構，只有顏色變。
- `stardust`（星塵）：第二種換色引擎——不是 HSL 偏移，而是照
  J-Pet 天使星塵配方（`themeStardustColors`／`stardustSprite`）依
  色盤角色（core／glow／halo／particle）重建：明度壓進粉亮帶、
  高光混白與暖金 `#ffe9a8`、星塵粒子改白熱核心 sprite＋加權色池
  （白×2＋暖金＋淺色）。本體 emissive 與召喚場六色同步適用；
  深色本體（未知新星，HSL 明度 < 0.30）保留深色發光區間，
  不被粉彩化。實作在 `celestialThemes.ts` 的 `applyStardustToHex`
  ／`applyThemeToPalette`／`stardustDustPool`，QA 在 `qa-stardust/`。
- 新增節慶預設 = 在 `CELESTIAL_THEMES` 加一筆，不准為了節慶去改
  材質、開新透明層、或動標籤。

## 驗收慣例
換皮或動光層後，至少拍：主圖全景、選取狀態（含關聯節點）、一張近拍。
檢查三件事：標籤帶無色塊、本體不透明、光層只剩邊緣光。
動到標籤錨點／深度邏輯後，加拍一段**連續繞行**（節點掃到畫面四邊）
的 contact sheet，逐幀檢查無咬字、無標籤消失、跨節點遮擋仍在
（獵捕證據存 `qa-block-hunt/`：同路徑 base／refl／labeldepth／
bodydepth／fixed 五組對照）。
