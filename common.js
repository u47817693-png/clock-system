// 兩個頁面共用的程式。這裡只能放「公開」的 publishable key，絕對不要放任何密碼或管理者 PIN。
'use strict';

const SUPABASE_URL = 'https://gifheagagrfxcbriicwo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_uhpsCs52-enQrkdICYWq-w_o5370z1b';
const RPC_TIMEOUT_MS = 12000;

const TYPE_LABEL = { in: '上班', out: '下班', break_out: '外出', break_back: '返回' };

// ---------- 瀏覽器儲存（被停用時也不會壞掉） ----------
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 忽略 */ } },
};

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

function friendlyNetworkError(err) {
  if (!navigator.onLine) return '目前沒有網路連線，請確認 Wi-Fi 或網路線後再試';
  if (err && err.name === 'AbortError') return '伺服器回應太久，請稍後再試';
  return '連不上伺服器，請檢查網路後再試';
}

// ---------- 呼叫後端 ----------
async function rpc(name, args = {}, { timeout = RPC_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (err) {
    throw new Error(friendlyNetworkError(err));
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* 不是 JSON */ }
  if (!res.ok) {
    const known = data && data.code === 'P0001';
    const missing = res.status === 404 || (data && data.code === 'PGRST202');
    const err = new Error(known ? data.message : missing ? '這項功能尚未啟用' : `伺服器發生錯誤（${res.status}），請稍後再試`);
    err.relogin = Boolean(known && data.hint === 'relogin');
    err.missing = Boolean(missing);
    err.code = data && data.code;
    throw err;
  }
  return data;
}

function isMissingRpc(err) {
  return Boolean(err && err.missing);
}

// 只給讀取用：失敗時自動再試，避免畫面卡在暫時性斷線
async function rpcRead(name, args = {}, tries = 3) {
  let last;
  for (let i = 0; i < tries; i += 1) {
    try {
      return await rpc(name, args);
    } catch (err) {
      last = err;
      if (err.relogin || err.missing || i === tries - 1) throw err;
      await sleep(400 * (i + 1));
    }
  }
  throw last;
}

// ---------- 建立畫面元素（一律用純文字，避免惡意內容被當成程式執行） ----------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k === 'value') node.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') node[k] = Boolean(v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const $ = (selector) => document.querySelector(selector);

function minutesText(total) {
  const m = Math.max(0, Math.floor(Number(total) || 0));
  return `${Math.floor(m / 60)} 小時 ${m % 60} 分`;
}

function parseClockSeconds(value) {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

function weekdayFromDate(date) {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7 + 1; // 1=一 … 7=日
}

// ---------- 配色與深色模式 ----------
const PALETTES = [['blue', '霧藍'], ['peach', '蜜桃粉'], ['matcha', '抹茶綠'], ['milktea', '奶茶米'], ['lavender', '薰衣草']];
const MODES = [['auto', '跟隨系統'], ['light', '淺色'], ['dark', '深色']];
const systemDark = matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
  const mode = store.get('clock_mode', 'auto');
  const palette = store.get('clock_palette', 'blue');
  const root = document.documentElement;
  root.dataset.palette = PALETTES.some(([id]) => id === palette) ? palette : 'blue';
  root.dataset.mode = mode === 'dark' || (mode !== 'light' && systemDark.matches) ? 'dark' : 'light';
  document.querySelectorAll('.dot').forEach((d) => d.setAttribute('aria-pressed', String(d.dataset.palette === root.dataset.palette)));
  const btn = $('#modeButton');
  if (btn) btn.textContent = (MODES.find(([id]) => id === mode) || MODES[0])[1];
  const theme = document.querySelector('meta[name="theme-color"]');
  if (theme) theme.setAttribute('content', root.dataset.mode === 'dark' ? '#1c2430' : '#3d6f8f');
}
applyTheme();
systemDark.addEventListener('change', applyTheme);

function registerWorker() {
  if (!('serviceWorker' in navigator)) return;
  const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!secure) return;
  navigator.serviceWorker.register('./sw.js').catch(() => { /* 安裝失敗不影響打卡 */ });
}

document.addEventListener('DOMContentLoaded', () => {
  const box = $('#themePicker');
  if (box) {
    for (const [id, label] of PALETTES) {
      box.append(el('button', {
        type: 'button', class: 'dot', 'data-palette': id, title: label, 'aria-label': `配色：${label}`,
        onclick: () => { store.set('clock_palette', id); applyTheme(); },
      }));
    }
    box.append(el('button', {
      type: 'button', id: 'modeButton', class: 'mode', title: '切換淺色或深色',
      onclick: () => {
        const i = MODES.findIndex(([id]) => id === store.get('clock_mode', 'auto'));
        store.set('clock_mode', MODES[(i + 1) % MODES.length][0]);
        applyTheme();
      },
    }));
    applyTheme();
  }
  registerWorker();
});
