# 課堂三合一 iPad PWA

此資料夾是獨立的 PWA 版本；原有 app 檔案保持不變。主入口：

```text
html/index_20261126.html
```

## 啟動本機同步伺服器

在 Mac 終端機執行：

```bash
cd "/Users/panpan/Library/CloudStorage/GoogleDrive-cpfong@stfa-yyc.edu.hk/我的雲端硬碟/ClassroomAppData/ipad-pwa"
python3 server.py
```

伺服器會把課堂資料寫入 Drive 資料夾內的 `classroom-app-data.json`，題目圖片和筆跡則寫入旁邊的 `classroom-question-images` 資料夾。首次啟動時，終端機會顯示登入密碼。
登入名稱是 `teacher`；密碼也會保存在此資料夾的隱藏檔 `.pwa-password`，可用 `cat .pwa-password` 查看。不要分享這個密碼檔。
HEIC／HEIF 題目圖片會由 Mac 伺服器自動轉成 JPEG；既有圖片會在裝置重新同步時轉換。iPad 本機且設為不同步的圖片會暫時送到伺服器轉檔，再存回 iPad 本機，不會因此啟用同步。請勿移除 macOS 內建的 `sips` 工具。

1. 在 Mac 使用原本存有資料的瀏覽器開啟 `http://localhost:8002/html/index_20261126.html`，以便首次匯入該瀏覽器的 localStorage。
2. 在 iPad 連上同一個 Wi‑Fi，Safari 開啟 `http://<Mac-Wi-Fi-IP>:8002/html/index_20261126.html`，登入名稱是 `teacher`，密碼使用伺服器終端機顯示的密碼。
3. iPad 和 MacBook Air 都要開啟同一個伺服器網址（使用執行伺服器那部 Mac 的 Wi-Fi IP），並確保兩部裝置連上同一個 Wi-Fi。伺服器和 Google Drive for Desktop 必須保持運行／同步；重新開機後要再次執行 `python3 server.py`。

這個區域網絡 HTTP 方式可同步 JSON，但不支援 PWA Service Worker 離線快取。若要從主畫面離線使用，需另行部署到受保護的 HTTPS 網站。

### 離線使用與稍後同步

- 功課、抽籤及其他已儲存的 App 資料會先寫入當前裝置；離線修改會保留在該裝置，恢復連線後自動嘗試同步，右上角會顯示同步狀態。
- iPad 要在沒有網絡時重新開啟 App，必須使用 HTTPS 網址（例如下方 GitHub Pages 部署），先在有網絡時開啟一次並等待載入完成，再加入主畫面。透過 `http://<Mac-Wi-Fi-IP>:8002` 使用時，瀏覽器不會啟用離線 App 快取。
- 離線時另一部裝置看不到本機未同步的修改；重新連線並同步後，再於另一部裝置開啟即可取得更新。若兩部裝置同時離線修改相同資料，系統會合併不同欄位；同一欄位有衝突時以較新的修改為準。
- 請勿在尚有「待同步」提示時清除 Safari 網站資料或解除安裝 App，否則該裝置尚未同步的本機記錄可能被刪除。

## GitHub Pages + Supabase（Mac 不必保持開啟）

GitHub Pages 用來發布 App 前端；Supabase 用來保存課堂／功課資料及私人題目圖片。此專案包含 Supabase SQL schema、登入畫面、雲端同步和一次性遷移程式。

### 一次性設定

1. 在 Supabase 建立專案，在 **SQL Editor** 執行 `supabase/schema.sql`。
2. 在 Supabase Authentication 設定中關閉公開註冊，建立並確認獲授權教師帳戶。然後在 **SQL Editor** 將教師電郵加入白名單（替換電郵）：

   ```sql
   insert into public.classroom_members (user_id)
   select id from auth.users where email = 'teacher@example.com'
   on conflict (user_id) do nothing;
   ```

   這個 App 只提供登入，不提供自行註冊；只有白名單中的帳戶能讀寫資料。
3. 把 Supabase 專案 URL 和 anon／publishable key 填入 `js/supabase-config.js`。這個公開 client key 可放在前端；**絕不可使用或發布 service-role key**。資料安全依賴 SQL 中的 RLS 政策及關閉公開註冊。
4. 把程式推送到 GitHub 的 `main` branch，然後在 repository **Settings → Pages** 選擇 **GitHub Actions**。`.github/workflows/deploy-pages.yml` 會發布 App。網站網址通常是 `https://<帳戶>.github.io/<repository>/html/index_20261126.html`。
5. 確認部署完成後，從 Mac 遷移原有資料。預設讀取本專案上一層的 `classroom-app-data.json` 和 `classroom-question-images` 資料夾：

   ```bash
   python3 scripts/migrate_to_supabase.py \
     --project-url "https://<project-ref>.supabase.co" \
     --anon-key "<anon-or-publishable-key>"
   ```

   程式會提示輸入教師帳戶電郵及密碼，不會要求 service-role key。若原始資料位置不同，使用 `--state-file` 和 `--images-dir` 指定。遷移只應在新的空 Supabase 專案執行；已初始化資料時會停止，避免覆寫。
6. 在 iPad 和 Mac 開啟 GitHub Pages 網址並使用同一個教師帳戶登入。資料及圖片會從 Supabase 載入，不需要 Mac 伺服器或同一 Wi‑Fi。

### 私隱提醒

- GitHub Pages 網站本身可能是公開的，即使來源 repository 設為私人。因此部署 workflow 會用空白 `students.js`，並排除名單、座位及功課 JSON 匯出檔；學生資料只應放在 Supabase。
- 請保持 Supabase 公開註冊關閉，不要發布 service-role key。RLS 只允許 `classroom_members` 白名單中的帳戶讀寫資料。
- GitHub Pages 只發布程式碼；之後的學生資料修改不會提交到 GitHub，而會儲存在 Supabase。
- 已設定為「不同步」的裝置本機圖片不會遷移；只會複製原先已同步到 Drive 資料夾的圖片。

## 資料與隱私

- 本機伺服器模式會把 Mac 與 iPad 資料寫入 Drive JSON；GitHub Pages 模式則透過 Supabase 共用資料。
- 題目圖片會按級別及班別群組（例如 `S1-AB`、`S1-CDE`）同步；筆跡和移除操作也會同步，已開啟的頁面約每 15 秒檢查一次更新。若兩部裝置同時修改同一張圖片，最後同步的修改會覆蓋較早的修改。
- 若兩部裝置同時修改資料，雲端會拒絕較舊版本覆蓋，並提示重新載入。
- App 會在本機及同步資料中保存學生姓名，供介面和報表顯示；GitHub Pages workflow 會以空名單取代 `students.js`，並排除名單及資料 JSON。
- 清除目前檔案不會刪除 Git 舊提交中的資料；公開 repository 曾存過學生資料時，仍需另外處理 Git 歷史。
