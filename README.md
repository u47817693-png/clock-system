# 上下班打卡

公司內部用的上下班打卡頁與管理後台。前端放在 GitHub Pages，資料與規則由 Supabase RPC 處理。

- 打卡頁：<https://u47817693-png.github.io/clock-system/>
- 後台：<https://u47817693-png.github.io/clock-system/admin.html>

## 架構

- 靜態前端：`index.html`、`admin.html`、`app.js`、`admin.js`、`common.js`、`style.css`
- 後端：Supabase `https://gifheagagrfxcbriicwo.supabase.co`
- 公開 RPC：`clock_home`、`clock_punch`、`clock_admin_*`
- 瀏覽器只放 publishable key。管理者 PIN、員工 PIN 都不會寫進程式或長期儲存。

請勿更改 RPC 名稱、參數或打卡類型（`in` / `out` / `break_out` / `break_back` / `auto`），否則舊資料與現有後端會對不上。

## 本機預覽

```bash
python3 -m http.server 8080
```

然後打開 `http://127.0.0.1:8080/`。Service Worker 在 localhost 可以註冊；真正打卡仍會呼叫正式後端，而且必須從已登記的公司網路出去。

## 部署

合併到 `main` 後，GitHub Pages 會自動更新。若畫面還是舊的，請強制重新整理，或關掉已安裝的桌面捷徑再開一次。

一般畫面更新不必重做後端。若要啟用「補打卡申請」，請在 Supabase SQL Editor 執行 `supabase_clock_correction_requests.sql`。這份 SQL 只新增資料表與 RPC，不會改既有打卡資料。

## English

Static punch-clock UI for GitHub Pages. The backend stays on the existing Supabase RPCs. Do not rename punch types or RPC arguments. After merging to `main`, GitHub Pages redeploys automatically. No Apps Script or database migration is required for this frontend change.
