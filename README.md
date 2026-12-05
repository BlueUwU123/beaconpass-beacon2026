# 燈塔通 BeaconPass <sub><sub>由舜風車團隊開發</sub></sub>

**ME ID 實名活動票券 · 動態 QR 防代簽簽到 · 出席即領 MEC**，全部跑在 ME Network（ME Hub，CosmWasm）上。

MetaEarth Hackathon 2026 · BEACON 台灣站參賽作品，賽道「消費產品與支付」。本專案所有內容都是本次新增。

- **線上體驗**：https://blueuwu123.github.io/beaconpass-beacon2026/ （免安裝，電腦與手機都能開）
- **網路**：ME Hub 測試網 `mechain_400-1`
- **合約**：[`me18yn206ypuxay79gjqv6msvd9t2y49w4fz8q7fyenx5aggj0ua37qxe68vv`](https://www.explorer-testnet.me/zh-TW/accountDetails/me18yn206ypuxay79gjqv6msvd9t2y49w4fz8q7fyenx5aggj0ua37qxe68vv)（v0.3，Code 16）
- **前端**：網頁（Vite + TypeScript），以瀏覽器測試錢包使用；ME Pass JSBridge 已依官方文件串接
- **測試**：26 組合約整合測試（`cargo test`）、16 組前端單元測試（`npm test`）

**▶ [快速體驗（免安裝）](#快速體驗約-3-分鐘)・[介面導覽](#介面導覽)・[常見問題](#常見問題)・[鏈上證據](#鏈上證據me-hub-測試網)・[已知限制](#已知限制)**

### 60 秒查證

不用安裝、不用錢包、不用領幣：

| 想確認的事 | 打開這個 |
|---|---|
| 簽到的同一筆交易就發出 MEC | [簽到交易 `112A818DD8…`](https://www.explorer-testnet.me/zh-TW/transactions/112A818DD87B2CE71C4854419B3CE22B0CA2E9A4419E892774884C9A3ED21A95)（事件 `action=check_in`、`reward=1000000`，即 0.01 MEC） |
| 這筆簽到的出席證明 | [出席證明頁](https://blueuwu123.github.io/beaconpass-beacon2026/#/proof/10/me17valmqvpy36ly3rz35cd58d7gl2xrk45nlpl22) |
| ME ID 門檻是合約擋的，不是網頁擋的 | [被拒絕的交易 `8A305E12F2…`](https://www.explorer-testnet.me/zh-TW/transactions/8A305E12F284B9FDC49752B8CF0645C48B99F58AE7B1F6731249F0E6E0A45346)（日誌：`ME ID verification required: KYC level 2+ (yours: 0)`） |
| 鏈上跑的就是 repo 裡的這個 wasm | 下方「[鏈上證據](#鏈上證據me-hub-測試網)」最後的一行指令，比對 `artifacts/beacon_pass.wasm` 與鏈上 Code 16 的雜湊 |

---

## 要解決的問題

| 問題 | 燈塔通的做法 |
|---|---|
| 表單簽到連結一轉傳，人不在現場也能簽 | 門口螢幕每 30 秒換一個由門口金鑰簽章的 QR，合約驗證簽章與時間窗，約 90–120 秒就失效，事後轉傳的連結與截圖都無效。嚴格模式再把門檻拉高：手機必須在現場與門口區網直連，並用錢包即時簽章證明地址；要代簽就得有人在現場、且錢包主人同時配合簽章 |
| 「出席送獎勵」被分身帳號刷走 | 主辦可設定報名門檻「ME ID KYC 等級」，合約在**鏈上**查詢 ME ID；設了門檻的活動，每張票都對應一個實名地址 |
| 收費活動要自己處理金流與退款 | 票款由合約託管：開始前可退款、活動取消可退款，結束後主辦才能結算 |
| 主辦說要發獎勵卻沒發 | 獎勵池建立活動時就存進合約託管，簽到的同一筆交易由合約直接發 MEC；池子用完後簽到照常、獎勵為 0（見已知限制） |
| 贊助商拿不到可信的出席數據 | 數據面板顯示鏈上簽到數、出席率、時間分布，並分開標示「自助」（參加者自己用錢包簽到）與「工作人員」（主辦的裝置代簽），可匯出 CSV |

**目標使用者**：校園社團、讀書會、技術 Meetup、Web3 社群等活動的主辦方；持有 ME ID 的 ME Pass 用戶；想知道真實到場人數的贊助商。

## 核心功能

- **建立活動**：名額、票價（MEC）、每人出席獎勵、獎勵池、報名資格（ME ID KYC 等級）、一般或嚴格模式。
- **報名付款**：一個地址一張票，票款進合約託管。
- **門口動態 QR 簽到**：門口裝置以 secp256k1 金鑰每 30 秒簽一個碼，參加者掃碼後送出 `check_in`，合約驗證簽章、時間窗、票券與 ME ID。
- **嚴格模式（現場直連＋地址證明）**：手機與門口用雙向 QR 交握建立 WebRTC 區網直連並量測延遲；門口再出一個一次性挑戰值，手機用錢包私鑰簽章，證明地址屬於這支手機。都通過後，門口才簽發「綁定該地址」的簽到碼（`check_in_linked`）。共用 QR 在嚴格模式活動會被合約拒絕。
- **工作人員簽到**：主辦的門口裝置掃參加者票上的 QR 代為簽到（`staff_check_in`），給沒有網路或手續費的參加者使用。票券 QR 由參加者錢包簽章、每 30 秒更新，門口驗簽後才送出，無法只憑別人的公開地址偽造；這是門口裝置上的檢查，合約層仍信任主辦（見已知限制）。
- **出席獎勵與徽章**：簽到成功的同一筆交易發放 MEC，並寫入不可轉讓的出席徽章。
- **系列活動集點**：出席同系列 N 場後可領一次加碼。
- **取消與退款**：主辦取消活動時剩餘獎勵池退回主辦，票款留在合約讓持票人自行領回；前端會提示「可領回 X MEC」。
- **主辦數據面板**：報名數、鏈上簽到數（分自助與工作人員代簽，從鏈上交易事件 `wasm.method` 讀出）、出席率、簽到時間分布、名單與 CSV 匯出。

## ME Network 使用方式

| ME 元件 | 用在哪裡 |
|---|---|
| **ME Hub（CosmWasm）** | 報名、付款、退款、簽到、發獎勵、加碼、取消、結算、系列集點全部是合約交易 |
| **ME ID（x/did）** | 合約透過 Stargate 查詢 ME Hub 白名單上的 `/metaearth.did.Query/Did`，確認 DID 為啟用狀態且 KYC 等級達標。報名與簽到時各查一次，前端無法繞過 |
| **MEC** | 活動票款、出席獎勵、贊助商加碼，全部以 MEC（`umec`，8 位小數）在合約內流轉 |
| **ME Pass** | 小程式以 JSBridge `getUserInfo` 取得地址、`sendAuthSign` 簽署 `MsgExecuteContract`；在一般瀏覽器則使用僅限測試網的測試錢包 |

### 鏈上證據（ME Hub 測試網）

> 想在新分頁開連結：請按 **Ctrl＋點擊**（Mac 為 **⌘＋點擊**）或滑鼠中鍵。GitHub 會移除 README 裡「開新分頁」的設定，無法替每個連結預設。

| 功能 | 交易 |
|---|---|
| 上傳第一版合約程式碼（Code 12） | [`473DEFD410…`](https://www.explorer-testnet.me/zh-TW/transactions/473DEFD41029A875C0793B46A8D385E647687A43D02C30008AD102DECE4CD328) |
| 初始化合約 | [`15709227AC…`](https://www.explorer-testnet.me/zh-TW/transactions/15709227AC413FF20FF6EBFD8D23CAAC3533BEC36DDDF4528CB657A854FC9150) |
| 上傳 v0.3（Code 16，加入嚴格模式） | [`D63F76452D…`](https://www.explorer-testnet.me/zh-TW/transactions/D63F76452D42624FAFC1F2618C0B8D0EC656A3083929A34CBCF33B0ED070316C) |
| 原地升級（migrate），既有資料保留 | [`BDF9C622C7…`](https://www.explorer-testnet.me/zh-TW/transactions/BDF9C622C7644B9BC7CE82DC417A85C79C62F0E6747D6ABA703DEA769789C3A5) |
| 建立活動並存入獎勵池 | [`17BDBD7806…`](https://www.explorer-testnet.me/zh-TW/transactions/17BDBD78061147B528E10D645EFA56A1A96075594AC1624BB263866C599FA773) |
| 建立付費活動（票款託管） | [`1C09D7339A…`](https://www.explorer-testnet.me/zh-TW/transactions/1C09D7339A332C63AE773FD4B5AAE69A824A7C02764F092BF525001E931EDDA9) |
| 建立 ME ID 限定活動（KYC 2 級） | [`96D7D955CE…`](https://www.explorer-testnet.me/zh-TW/transactions/96D7D955CEB759CC5F293CEDBA51C1C62ADBCC1B7685FAE834B4DA9806CBB6D4) |
| 沒有 ME ID 的錢包報名活動 #8（限 KYC 2）→ **合約查 x/did 後拒絕**（KYC 0，刻意示範的失敗交易） | [`8A305E12F2…`](https://www.explorer-testnet.me/zh-TW/transactions/8A305E12F284B9FDC49752B8CF0645C48B99F58AE7B1F6731249F0E6E0A45346) |
| 有 ME ID（KYC 2）的手機錢包報名 → 成功 | [`6E9C28FEE6…`](https://www.explorer-testnet.me/zh-TW/transactions/6E9C28FEE6F0FF669420AC30DFC19F67546533F03D78572EECB3B62ECC9047CF) |
| 同一支手機掃門口動態 QR 簽到，同筆交易領 0.01 MEC | [`112A818DD8…`](https://www.explorer-testnet.me/zh-TW/transactions/112A818DD87B2CE71C4854419B3CE22B0CA2E9A4419E892774884C9A3ED21A95) |
| 真機動態 QR 簽到並寫入徽章 | [`9E6D24BBE6…`](https://www.explorer-testnet.me/zh-TW/transactions/9E6D24BBE6430FB951C2586640E89B3680E346F39A4D952149DC87C4A75286A0) |
| 嚴格模式（真機）：手機與門口筆電同網路直連，門口簽發綁定本人地址的簽到碼，合約驗證後簽到並發 0.01 MEC（`check_in_linked`） | [`326307541F…`](https://www.explorer-testnet.me/zh-TW/transactions/326307541F42334FCABFA270C7B4B81B55E7F5D96E526FC3C8BB60B5CE7BCA4D) |
| 建立系列活動（出席 2 場加碼） | [`DF002C4589…`](https://www.explorer-testnet.me/zh-TW/transactions/DF002C45898300B2884CD0617D5739A2A070F392A66FFD826DB58E3E3CEEBC5E) |

以上為各功能的代表性交易，其他操作歡迎照「快速體驗」直接驗證。

`artifacts/beacon_pass.wasm` 的 SHA-256 為 `5892c5c7f0612e486fa8d2edc651794d8c803f5531eff00aefef067f44932db3`，與鏈上 Code 16 的 `data_hash` 相同（節點以大寫十六進位顯示，忽略大小寫比對即可），可用下列指令比對：

```bash
# 鏈上 Code 16 的雜湊
curl -s https://beta-hub-1317.explorer-testnet.me/cosmwasm/wasm/v1/code/16 | grep -o '"data_hash":"[^"]*"'
# repo 裡的 wasm（Windows PowerShell：(Get-FileHash artifacts\beacon_pass.wasm).Hash）
sha256sum artifacts/beacon_pass.wasm
```

---

## 快速體驗（約 3 分鐘）

**電腦和手機都打開：https://blueuwu123.github.io/beaconpass-beacon2026/**

不用安裝、不用登入。網頁直接讀寫上面已部署在測試網的合約，瀏覽器會自動建立一個**僅限測試網**的測試錢包。首頁的「第一次使用？」卡片會一步步帶你走完（同下方「[完整走一次](#完整走一次電腦當主辦手機當參加者約-5-分鐘)」）。只有一台電腦也可以，見「[常見問題](#常見問題)」。

> 手機全程用**同一個瀏覽器**（例如都用 Chrome），掃 QR 請用網頁上的「掃碼簽到」，不要用手機內建相機：錢包存在瀏覽器裡，相機可能把連結開到別的瀏覽器，變成一個沒有 MEC 的新錢包。

| 看什麼 | 網址後面加上 |
|---|---|
| 活動列表、系列活動 | `#/` |
| 數據面板（團隊示範錢包產生：6 人報名、5 人鏈上簽到） | `#/dash/2` |
| 系列活動集點 | `#/series/1` |
| ME ID 限定活動（KYC 2 級）：沒有測試網 ME ID 的錢包會被擋下 | `#/event/28` |
| 我的錢包、ME ID 狀態、出席徽章 | `#/me` |

### 介面導覽

- **首頁**（開啟網址後的第一頁；其他頁按左上角「‹」回來）：進行中與已結束的活動、系列活動；上方「掃碼簽到」「＋ 建立活動」。
- **活動頁**（點任一活動）：時間、票價、名額、報名資格、出席獎勵；「免費報名」或「支付 X MEC 報名」；「分享活動」「產生海報」。主辦方會多看到「主辦方工具」：門口 QR、數據面板、結算、取消活動。
- **門口頁**（活動頁 →「顯示門口簽到 QR」）：每 30 秒換一次的動態簽到 QR；「掃描參加者 QR（工作人員簽到）」，沒有相機時可展開「手動輸入票券碼」貼上參加者複製的票券碼；測試網另有「用這台裝置模擬參加者」。嚴格模式會同時開鏡頭，讀參加者手機上的回應碼。
- **掃碼簽到**（首頁或活動頁 →「掃碼簽到」）：開相機掃門口 QR 簽到（確認簽名後收到 MEC），也能掃活動海報打開活動頁。
- **數據面板**（主辦方工具 →「數據面板」）：報名數、鏈上簽到數、出席率、簽到時間分布、名單、匯出 CSV。
- **出席證明**（「我的」→ 點任一枚出席徽章，或簽到成功頁 →「出示出席證明」）：一個不需要錢包就能開啟的網址，即時讀鏈顯示簽到時間、簽到方式、獎勵與交易連結。
- **我的**（右上角「我的」）：錢包地址、ME ID 等級、MEC 餘額、出席徽章、我主辦的活動、切換錢包、開啟水龍頭。

每個會上鏈的操作都會先跳出「確認簽名」視窗，列出這筆交易做什麼與手續費（約 0.0004 MEC）。瀏覽器會自動建立一個**僅限測試網**的測試錢包，存在這個網址的瀏覽器資料裡，不需要註冊或登入。

### 完整走一次（電腦當主辦、手機當參加者，約 5 分鐘）

網頁首頁也有同樣的「第一次使用？」步驟卡，含複製地址與開啟水龍頭的按鈕。

1. **領測試 MEC**：電腦和手機各自到「我的」→「開啟水龍頭領 MEC（僅測試專案保留）」，在水龍頭頁選 Hub、貼上「我的」頁面上的地址，再填 Email 並輸入寄到信箱的驗證碼（每地址每天 2 MEC）。
2. **建立活動（電腦）**：首頁「＋ 建立活動」→ 填名稱，其餘用預設值（每人獎勵 0.01 MEC、獎勵池 0.5 MEC（從你的錢包存入，夠發給全部 50 個名額；結算或取消後剩下的退回）、報名資格不限、開始前 1 小時內就能簽到）→「建立活動」→ 確認簽名。
3. **報名（手機）**：電腦在活動頁按「產生海報」，手機用網頁上的「掃碼簽到」掃海報上的 QR 打開活動頁 →「免費報名」→ 確認簽名。
4. **開門口（電腦）**：活動頁「顯示門口簽到 QR」。
5. **簽到（手機）**：「掃碼簽到」→ 對準電腦螢幕上的 QR → 確認簽名 → 顯示「簽到成功」並收到 0.01 MEC，「我的」多一枚出席徽章。

走完後到電腦
走完後到電腦的活動頁「數據面板」，就能看到這筆簽到；每筆交易都能在[區塊瀏覽器](https://www.explorer-testnet.me/zh-TW)用地址查到。

想再試：
- **截圖過期**：截圖門口 QR，等 2 分鐘後用另一支手機掃截圖，會被拒絕（QR 已過期）。
- **嚴格模式**：建立活動時勾「嚴格模式」。手機要和電腦在同一個網路，門口會先要求手機用錢包簽章證明地址，再把回應碼對準電腦鏡頭（電腦需要鏡頭）。
- **ME ID 門檻**：打開 `#/event/28`（限 KYC 2 級），沒有測試網 ME ID 的錢包會被擋下；合約層的拒絕紀錄（另一場同樣限 KYC 2 級的活動 #8）見上方鏈上證據。測試網 ME ID 可在水龍頭頁的「測試網 ME ID」分頁申請。

### 常見問題

- **只有一台電腦能試嗎？** 可以。報名直接在活動頁按，簽到時在門口頁展開「手邊沒有手機？用這台裝置模擬參加者」，會在新分頁打開「掃到 QR」的結果並完成簽到（僅測試網）。
- **都上線了，為什麼還要自己去水龍頭領 MEC？** 網站是純前端、沒有後端伺服器；如果在網頁裡放一把有錢的私鑰幫大家付手續費，任何人都能把它拿走。測試 MEC 只能從官方水龍頭領，每個地址每天 2 MEC，領取時要通過 Email 驗證碼與滑塊驗證。水龍頭暫時領不到時，首頁「先看結果」的連結（數據面板、出席證明、鏈上交易）不需要錢包也能查看。
- **為什麼不直接在 ME Pass 裡開？** 小程式上架需要官方審核。ME Pass JSBridge（`getUserInfo`、`sendAuthSign`）已串接在 `app/src/bridge.ts`，在 ME Pass 內開啟會自動改用 ME Pass 錢包，但還沒在 App 內實測。
- **為什麼在測試網、不上主網？** 官方確認測試網即可參賽；上主網需要真的 MEC。前端已有主網設定（`VITE_NETWORK=mainnet`，主網只允許 ME Pass 錢包簽名），合約需另外部署到主網，並需要一個 HTTPS 的主網端點。
- **錢包存在瀏覽器，換裝置或換瀏覽器就不見了？** 這是測試錢包的設計：存在「這個網址＋這個瀏覽器」裡。到「我的」可以顯示助記詞，在其他裝置貼上匯入就能換回同一個錢包。
- **網址為什麼是 github.io？** 網頁是這個 repo 的 `app/`，建置後發布到 GitHub Pages。「我的」頁最下方會顯示建置自哪一個提交，可以和程式碼版本對照。

<details>
<summary><b>本機執行（選用：想自己跑原始碼時才需要）</b></summary>

想自己跑原始碼時才需要。需要 **Node.js 22.18 以上**（裝目前的 LTS 版即可），不用修改任何設定檔；網頁由你的電腦提供，電腦與手機連**同一個**網路（例如手機熱點）就能一起使用。

還沒有 Node.js 的話先安裝（裝完要**關掉終端機再重新開**），可用 `node -v` 確認版本：

```powershell
# Windows 10／11
winget install OpenJS.NodeJS.LTS
```

```bash
# macOS（需要 Homebrew）
brew install node
```

Linux 或不想用指令：到 https://nodejs.org 下載 LTS 版安裝（或[點我到下載頁](https://nodejs.org/zh-tw/download)）。

1. 下載這個 repo：`git clone`，或 GitHub 的 **Code → Download ZIP** 後解壓縮。
2. 在專案資料夾開啟終端機（任選一種）：
   - **Windows 11**：用檔案總管打開專案資料夾，在資料夾空白處按右鍵 →「在終端機中開啟」。
   - **Windows 10**：按住 Shift 在資料夾空白處按右鍵 →「在這裡開啟 PowerShell 視窗」。
   - **任何系統**：在終端機輸入 `cd` 和一個空格，把專案資料夾拖進視窗（會自動填入路徑，例如 `cd D:\Downloads\beaconpass-main`），再按 Enter。
3. 依序執行：

```bash
npm ci
```

```bash
npm run lab
```

4. 終端機最後會印出 **「電腦和手機都打開這個網址：https://…:5443/」**，電腦和手機都開這一個網址。瀏覽器會提示連線不安全：手機相機只能在 HTTPS 使用，所以 `npm run lab` 在你的電腦上自動產生一張自簽憑證，連線只在你的電腦與區網內。Chrome／Edge 選「進階 → 繼續前往」，iPhone Safari 選「顯示詳細資訊 → 瀏覽此網站」。
5. 之後的操作和線上版相同；活動海報、門口簽到 QR、嚴格模式都在這個網址上使用。
6. 體驗完在執行 `npm run lab` 的終端機按 **Ctrl＋C** 結束（Mac 也是 Ctrl＋C）。

**本機執行時手機打不開網址**

- **網路會隔離裝置**：學校或公共 Wi-Fi 常禁止裝置互連，請改用手機熱點，電腦連上該熱點。
- **macOS 防火牆**：第一次執行時若跳出「是否允許 node 接受連入的網路連線」，請按「允許」。
- **Windows 防火牆**：第一次執行 `npm run lab` 時，Windows 會詢問是否允許 Node.js 存取網路，請勾選「私人網路」並允許。如果當時關掉了，或網路被設定成「公用」，照下面兩步：
  1. 把這個 Wi-Fi 改成私人網路：Windows 設定 → 網路和網際網路 → Wi-Fi → 點這個網路 → 網路設定檔類型選「私人網路」。
  2. 以**系統管理員身分**開 PowerShell，只開放 5443 port：

```powershell
New-NetFirewallRule -DisplayName "BeaconPass lab" -Direction Inbound -Protocol TCP -LocalPort 5443 -Action Allow -Profile Private
```

測試完可以移除這條規則：

```powershell
Remove-NetFirewallRule -DisplayName "BeaconPass lab"
```

</details>

## 依賴

| 用途 | 需要 | 備註 |
|---|---|---|
| 體驗 | 線上版只要瀏覽器；本機執行需要 **Node.js 22.18+**（附 npm；`npm test` 直接載入 TypeScript 原始碼），Windows 10 以上、macOS 或 Linux | 其餘套件（Vite、TypeScript、CosmJS、qrcode、jsQR）由 `npm ci` 依 `package-lock.json` 安裝 |
| 開啟網頁 | Chrome 或 Edge＋網路 | 掃碼與門口模式需要相機 |
| 編譯與測試合約（選用） | **Rust 1.80.0**＋`wasm32-unknown-unknown` | 版本固定在 `contracts/beacon-pass/rust-toolchain.toml`；ME 文件要求 1.75–1.80 |
| 驗證 wasm（選用） | `cosmwasm-check` 1.5 | `cargo install cosmwasm-check --version "~1.5" --locked` |
| 部署與腳本（選用） | 測試網 MEC | 官方水龍頭每地址每天 2 MEC |

## 設定

快速體驗**不需要任何設定**。只有部署自己的合約或執行腳本時，才把 `.env.example` 複製成 `.env`：

| 變數 | 說明 | 預設 |
|---|---|---|
| `VITE_NETWORK` | `testnet` 或 `mainnet` | `testnet` |
| `VITE_CONTRACT` | 前端要連的合約；留空使用已部署的測試網合約 | 空白 |
| `DEPLOYER_MNEMONIC` | 僅限測試網的部署錢包，由 `npm run keygen` 產生；只有腳本會讀 | 空白 |

網路參數在 `app/src/config.ts` 與 `scripts/net.mjs`。ME Hub 的兩個特性：**MEC 是 8 位小數**；每筆交易**最低手續費 10000 umec**，所以 gasPrice 設為 `0.1umec`。

## 指令

| 指令 | 用途 |
|---|---|
| `npm run lab` | 區網 HTTPS 前端（port 5443），電腦與手機都能用；本機執行用這個 |
| `npm run dev` | 開發用，只開在這台電腦（127.0.0.1:5173），手機連不到 |
| `npm run build` | 型別檢查並輸出靜態檔到 `dist/`，可部署到 HTTPS 主機或打包成 ME Pass 小程式。線上版以這個指令建置後發布到 GitHub Pages |
| `npm run keygen` | 產生僅限測試網的部署金鑰到 `.env` |
| `npm run deploy` | 上傳並初始化合約，結果寫入 `.env` 與 `docs/deployment.json` |
| `npm run migrate` | 上傳 `artifacts/beacon_pass.wasm` 並原地升級合約（地址與資料不變） |
| `npm run smoke` | 鏈上跑一次：建立活動 → 報名 → 簽章簽到 → 領獎勵 → 查徽章 |
| `npm run seed-demo` | 建立 Demo 資料：3 場活動、6 位參加者、5 筆簽到、1 個系列（約 2 測試 MEC） |
| `npm run new-event -- "名稱" 6 [strict] [kyc1\|kyc2]` | 建立立即開始的活動（6 小時），可選嚴格模式與 ME ID 門檻，並印出門口金鑰 |
| `npm run check-kyc` | 只讀：確認合約能在鏈上讀到 ME ID 等級 |

### 合約測試與編譯

```bash
cd contracts/beacon-pass
cargo test
cargo build --release --lib --target wasm32-unknown-unknown
```

> Windows 若遇到路徑過長的 `LNK1104`，請設定較短的 `CARGO_TARGET_DIR`（例如 `C:\tgt`）。

## 架構

```
參加者手機（ME Pass／瀏覽器）          門口裝置（主辦）
  報名・掃碼・出示票 QR    ⇄ QR／WebRTC ⇄  動態 QR・嚴格模式・工作人員掃碼
            │                                     │
            └──────── MsgExecuteContract ─────────┘
                              │
                 BeaconPass 合約（ME Hub, CosmWasm）
                 ├─ 票款託管、獎勵池、徽章、系列
                 ├─ secp256k1 簽章與時間窗驗證
                 └─ Stargate → /metaearth.did.Query/Did（ME ID KYC）
```

```
contracts/beacon-pass/   Rust CosmWasm 合約（src）與整合測試（tests）
artifacts/               已部署的 beacon_pass.wasm（Code 16）
app/                     前端（Vite + TypeScript）
  src/main.ts            畫面與路由：活動、建立、門口、掃碼、數據面板、系列、我的
  src/chain.ts           合約與 ME ID 查詢、ME Pass 錢包、測試錢包
  src/bridge.ts          ME Pass JSBridge（getUserInfo / sendAuthSign / openLink）
  src/door.ts            門口金鑰、30 秒動態簽到碼、嚴格模式簽章、地址證明（挑戰值與票券 QR 簽章）
  src/rtc.ts             嚴格模式：雙向 QR 交握建立 WebRTC 區網直連、量測延遲
  src/scanner.ts         相機掃碼（jsQR）
  src/poster.ts          活動海報
scripts/                 部署、升級、Demo 資料與檢查腳本
docs/deployment.json     Code ID、合約地址、部署與升級交易
```

## 合約介面

| Execute | 說明 |
|---|---|
| `create_event { title, venue, starts_at, ends_at, capacity, ticket_price, checkin_pubkey, reward_per_attendee, min_kyc_level?, require_link? }` | 附帶的 umec 成為獎勵池；`min_kyc_level` 1–5 時報名者須達到該 ME ID KYC 等級；`require_link: true` 為嚴格模式 |
| `buy_ticket { event_id }` | 附上剛好 `ticket_price`，票款託管 |
| `refund_ticket { event_id }` | 開始前且未簽到，或活動已取消 |
| `check_in { event_id, window, signature }` | 門口動態碼：`signature` = secp256k1 compact(sha256(`beaconpass:{contract}:{event_id}:{window}`))，`window = floor(unix/30)` |
| `check_in_linked { event_id, window, signature }` | 綁定地址的簽到碼：sha256(`beaconpass-link:{contract}:{event_id}:{window}:{attendee}`) |
| `staff_check_in { event_id, attendee }` | 僅主辦 |
| `top_up_rewards { event_id }` | 任何人加碼獎勵池 |
| `cancel_event { event_id }`、`settle { event_id }` | 僅主辦 |
| `create_series { title, threshold, bonus, closes_at, event_ids? }` | 系列集點，附帶 umec 為加碼池 |
| `add_to_series { series_id, event_id }` | 僅主辦，只能加自己的活動 |
| `claim_series_bonus { series_id }` | 出席達門檻後領一次 |
| `close_series { series_id }` | 截止後主辦領回剩餘 |

| Query | 回傳 |
|---|---|
| `config {}` | admin、denom |
| `event { event_id }`、`events { start_after, limit }` | 活動 |
| `ticket { event_id, attendee }` | 票券與簽到狀態 |
| `badges { owner, start_after, limit }` | 出席徽章 |
| `attendees { event_id, start_after, limit }` | 報名者與簽到狀態 |
| `series { series_id }`、`series_list { start_after, limit }`、`series_progress { series_id, address }` | 系列與個人進度 |
| `kyc_level { address }` | 合約從 x/did 讀到的 KYC 等級（0 表示沒有有效 ME ID） |
| `checkin_payload { event_id, window }`、`linked_payload { event_id, window, attendee }` | 門口要簽的字串 |

## 身分與權限驗證

BeaconPass 沒有自己的後端伺服器、也沒有帳號密碼資料庫：**「後端」就是鏈上合約**。一般網頁「登入＋後端檢查權限」的每一個環節，在這裡都由錢包簽章與合約完成，而且無法被前端或任何伺服器繞過。

| 一般網頁的做法 | BeaconPass 的做法 |
|---|---|
| 帳號密碼登入 | 錢包私鑰簽章：每一筆交易都由使用者的錢包簽名（ME Pass 內由 App 跳出確認），合約以 `info.sender` 認定是誰 |
| Session／Cookie | 不需要：每個操作都是一筆獨立簽名的交易，沒有可被偷走或重放的登入狀態 |
| 後端檢查「你是不是本人」 | 實名：合約透過 Stargate 查 ME Hub x/did，確認地址綁定的 ME ID 為啟用狀態且 KYC 等級達標（報名、簽到各查一次） |
| 後端檢查「你有沒有權限」 | 合約內的權限規則：只有該活動的主辦能 `cancel_event`、`settle`、`staff_check_in`、`add_to_series`、`close_series`；退款與簽到只能由持票人自己送出；合約升級（migrate）只有鏈上登記的合約 admin（部署錢包）能做 |
| 防止表單重送、偽造請求 | 簽到碼由門口金鑰簽章，綁定合約、活動與 30 秒時間窗；嚴格模式另外綁定參加者地址，換一個錢包就無效，且門口簽發前會要求手機用該地址的私鑰簽章證明身分 |
| 前端表單驗證 | 前端會先查 ME ID 等級，測試錢包還會先模擬交易，提早告訴使用者「為什麼不行」並避免浪費手續費；但**最終判斷一律在合約**，改前端程式也繞不過 |

## 安全設計

- **ME ID 門檻在鏈上驗證**：報名與簽到時合約各查一次 x/did，停用的 DID 不計；前端無法繞過。
- **資金只在合約內流轉**：票款與獎勵池由合約託管；主辦要在活動結束後 `settle` 才能領取。取消活動時剩餘獎勵池退回主辦，票款留給持票人退款（已簽到的付費票也能退）。
- **簽到碼不能重用或久存**：碼綁定合約地址、活動與 30 秒時間窗，合約只接受約 90–120 秒內的碼，每張票只能簽到一次。嚴格模式的碼另外綁定參加者地址，而且門口只簽給能用私鑰證明該地址的手機。
- **工作人員簽到的票券 QR 有簽章**：由參加者錢包對「合約、活動、30 秒時間窗、地址」簽章，門口驗證簽章與時效後才送出 `staff_check_in`。
- **門口金鑰不上鏈**：鏈上只存公鑰；私鑰留在門口裝置，可匯出給其他工作人員裝置。
- **測試錢包只在測試網**：主網只允許在 ME Pass 內簽名。測試錢包送出交易前會先模擬並顯示確認畫面；顯示或複製助記詞前需再次確認；匯入助記詞或私鑰前會查 ME 主網，主網上有紀錄的真錢包會被拒絕（線上版連不到主網，改為明確警告並要求使用者再確認一次）。
- **前端輸入一律 HTML escape**，合約對所有參數做長度與範圍檢查（見 `tests/integration.rs`）。

## 已知限制

以下是目前版本的設計取捨，列出來讓評審與使用者清楚信任邊界：

- **主辦方是被信任的角色**：`staff_check_in` 只檢查呼叫者是主辦，主辦可以替自己準備的小帳號簽到。數據面板與 CSV 會標出哪些是工作人員代簽，贊助商若要以出席數據付費，應只採計自助簽到。
- **贊助加碼歸入活動獎勵池**：`top_up_rewards` 不記錄出資人，活動取消或結算時剩餘獎勵池退回主辦，而不是退回贊助商。
- **獎勵池可能不足**：建立活動時不強制「獎勵池 ≥ 名額 × 每人獎勵」；池子用完後仍可簽到與取得徽章，但獎勵為 0。
- **付費活動開始後不能退款**：只有開始前或活動被取消時能退票款，沒有爭議處理機制。
- **合約可升級**：部署錢包是鏈上的合約 admin，可以 migrate 成新版本，理論上能動用託管資金；正式上線應改由多簽或治理帳戶持有 admin。
- **一般模式擋不住「即時」轉傳**：簽到碼在有效時間內被即時傳給遠端的人仍可使用。嚴格模式要求現場有一支手機直連門口，並由錢包主人即時簽章；若錢包主人在遠端與現場同夥串通、即時簽回挑戰值，仍可代簽（同一支手機也能替多個這樣配合的地址連線）。
- **嚴格模式與工作人員簽到的地址證明需要能簽署訊息的錢包**：測試錢包可以；ME Pass 的 JSBridge 目前只提供交易簽名，在 ME Pass 內請使用一般模式（嚴格模式活動在 ME Pass 報名前會先警告）。地址推導採標準 Cosmos 格式，與測試錢包一致，尚未用真實 ME Pass 帳號驗證。
- **嚴格模式的延遲門檻**：門口以 10 次往返的中位數判斷是否在現場，門檻 30 ms；擁擠或省電中的 Wi-Fi 可能誤判，建議用手機熱點或乾淨的區網。
- **前端的自動化測試只涵蓋純函式**（16 組）：畫面流程以手動與鏈上實測驗證；合約有 26 組整合測試。
- **活動取消後的出席紀錄**：已簽到的人在活動取消後仍可退回票款，出席徽章與系列集點保留，不會收回。
- **示範資料**：活動 2、3、4 與系列 1 由團隊示範錢包產生（`npm run seed-demo`），頁面上標示「示範資料」，不代表真實活動的出席。
