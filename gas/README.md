# 同步後端（Google Apps Script，免費）

多裝置同步需要一個中繼站。這裡只暫存 App 加密後的密文，6 小時沒人使用就消失，不寫入試算表或雲端硬碟。

建議與「竹縣大傷後送小幫手」分開建立，同一場事故兩套同時使用時才不會互相拖慢。

## 建立（約 5 分鐘，用電腦操作）

1. 開 <https://script.google.com>，按「新專案」，命名「Rehab 同步」。
2. 左側「專案設定」，勾選「在編輯器中顯示 appsscript.json」。
3. 回「編輯器」，把本資料夾的 `Code.gs`、`appsscript.json` 內容分別貼上覆蓋，存檔。
4. 上方函式選 `test`，按「執行」，依畫面完成授權。執行記錄出現 `"state":{"ok":1}` 即正常。
5. 右上「部署」→「新增部署作業」→ 類型選「網頁應用程式」：執行身分「我」，存取權「任何人」→「部署」。
6. 複製網址（`https://script.google.com/macros/s/…/exec`）。
7. 在 App 的「更多 → 多裝置同步」貼上網址並儲存。其他裝置掃 QR code 加入時會自動帶入，不必再設定。

要讓所有人預設使用這個後端：在 GitHub 專案的 Settings → Secrets and variables → Actions → Variables，新增 `SYNC_URL`，值為上面的網址，再到 Actions 重新執行「測試與發布」。

## 更新程式

貼上新的 `Code.gs` 後，「部署」→「管理部署作業」→ 編輯 → 版本選「新版本」，網址不變。
