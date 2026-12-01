# 本機預覽

已喺專案根目錄啟動靜態預覽伺服器：

```bash
cd /workspace/ledger-pwa
python3 -m http.server 4173 --bind 0.0.0.0
```

- 本機網址：http://127.0.0.1:4173/
- 監聽：`0.0.0.0:4173`（同一網絡亦可以用 http://<主機IP>:4173/ 開啟）

唔需要編譯。更新檔案後重新整理瀏覽器即可。如果服務工作線程快取咗舊檔，可喺開發者工具解除註冊 Service Worker，或硬性重新整理。

`inbox.json` 由 App 用 `cache: no-store` 拉取，服務工作線程亦唔會快取呢個檔。改完 `inbox.json` 之後，下次同步就會睇到新內容，唔使硬性重新整理。
