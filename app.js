// 打卡頁
'use strict';

const code = $('#code'), pin = $('#pin'), note = $('#note'), result = $('#result');
let busy = false;
let networkAllowed = false;
let refreshSeq = 0;
let lastHome = null;

// ---------- 時鐘（只是顯示用，真正的打卡時間由後端決定） ----------
const timeFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const dateFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
function tick() {
  const now = new Date();
  $('#time').textContent = timeFormat.format(now);
  $('#date').textContent = dateFormat.format(now);
}
tick();
setInterval(tick, 1000);

function setPunchEnabled() {
  const enabled = networkAllowed && !busy;
  document.querySelectorAll('.actions button').forEach((b) => { b.disabled = !enabled; });
  code.disabled = busy;
  pin.disabled = busy;
  note.disabled = busy;
}

function currentStatusByName(feed) {
  const latest = new Map();
  const rows = [...feed].sort((a, b) => String(a.time).localeCompare(String(b.time)));
  for (const row of rows) latest.set(row.name, row.type);
  const counts = { in: 0, break_out: 0, out: 0 };
  for (const type of latest.values()) {
    if (type === 'in' || type === 'break_back') counts.in += 1;
    else if (type === 'break_out') counts.break_out += 1;
    else if (type === 'out') counts.out += 1;
  }
  return counts;
}

function renderFeed(home) {
  const feed = Array.isArray(home.feed) ? home.feed : [];
  $('#feed').replaceChildren(...feed.map((r) => el('li', {},
    el('time', {}, r.time),
    el('span', {}, r.name),
    el('span', { class: `tag ${r.type}` }, TYPE_LABEL[r.type] || r.type))));
  $('#feedEmpty').hidden = feed.length > 0;
  $('#feedEmpty').textContent = home.allowed ? '今天還沒有人打卡' : '連上公司網路後才看得到';
  const summary = $('#feedSummary');
  if (!home.allowed || !feed.length) {
    summary.hidden = true;
    summary.replaceChildren();
    return;
  }
  const counts = currentStatusByName(feed);
  summary.hidden = false;
  summary.replaceChildren(
    el('span', {}, `上班中 ${counts.in}`),
    el('span', {}, `外出中 ${counts.break_out}`),
    el('span', {}, `已下班 ${counts.out}`),
    el('span', {}, `今日筆數 ${feed.length}`),
  );
}

// ---------- 公司網路狀態與今天動態 ----------
async function refresh() {
  const box = $('#network');
  const retry = $('#retryNetwork');
  const seq = ++refreshSeq;
  if (!navigator.onLine) {
    networkAllowed = false;
    setPunchEnabled();
    box.className = 'notice bad';
    box.textContent = '目前沒有網路連線，無法打卡';
    retry.hidden = false;
    $('#feedEmpty').textContent = '暫時讀不到資料';
    return;
  }
  try {
    const home = await rpcRead('clock_home');
    if (seq !== refreshSeq) return;
    lastHome = home;
    networkAllowed = Boolean(home.allowed);
    box.className = `notice ${home.allowed ? 'good' : 'bad'}`;
    box.textContent = home.allowed ? `已連上「${home.site}」的網路，可以打卡` : '目前不在公司網路，無法打卡。請改連公司 Wi-Fi 或使用公司電腦。';
    retry.hidden = Boolean(home.allowed);
    renderFeed(home);
    setPunchEnabled();
  } catch (e) {
    if (seq !== refreshSeq) return;
    networkAllowed = false;
    setPunchEnabled();
    box.className = 'notice bad';
    box.textContent = e.message;
    retry.hidden = false;
    $('#feedEmpty').textContent = '暫時讀不到資料';
  }
}
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('online', refresh);
window.addEventListener('offline', refresh);
$('#retryNetwork').addEventListener('click', refresh);
$('#refreshFeed').addEventListener('click', refresh);

// ---------- 打卡 ----------
function showResult(ok, ...content) {
  result.className = `notice result ${ok ? 'good' : 'bad'}`;
  result.replaceChildren(...content);
  result.hidden = false;
}

async function punch(type) {
  if (busy) return;
  if (!networkAllowed) {
    showResult(false, lastHome && lastHome.allowed === false ? '目前不在公司網路，無法打卡' : '尚未確認公司網路，請稍候或按「重新檢查網路」');
    return;
  }
  if (!code.value.trim()) { showResult(false, '請輸入員工代號'); code.focus(); return; }
  if (!pin.value) { showResult(false, '請輸入 PIN'); pin.focus(); return; }
  busy = true;
  setPunchEnabled();
  $('#busy').hidden = false;
  result.hidden = true;
  try {
    const r = await rpc('clock_punch', { p_code: code.value.trim(), p_pin: pin.value, p_type: type, p_note: note.value.trim() });
    pin.value = '';
    if (!r || !r.ok) {
      showResult(false, (r && r.error) || '打卡失敗，請再試一次');
      pin.focus();
    } else {
      const lines = [
        el('strong', {}, `${r.name}　${TYPE_LABEL[r.type] || r.type}打卡成功`),
        el('div', { class: 'meta' }, `時間 ${r.time}${r.site ? `　據點 ${r.site}` : ''}`),
      ];
      if (r.type === 'out') {
        lines.push(el('div', { class: 'meta' }, `今日工時 ${minutesText(r.work_minutes)}（已扣除外出 ${minutesText(r.break_minutes)}）`));
      }
      showResult(true, ...lines);
      code.value = '';
      note.value = '';
      code.focus();
      refresh();
    }
  } catch (e) {
    showResult(false, `${e.message}。若畫面沒有成功訊息，請先看右側今日動態，確認沒有重複打卡後再試。`);
  } finally {
    busy = false;
    $('#busy').hidden = true;
    setPunchEnabled();
  }
}
document.querySelectorAll('.actions button').forEach((b) => b.addEventListener('click', () => punch(b.dataset.type)));
$('#form').addEventListener('submit', (e) => e.preventDefault());
[code, pin, note].forEach((input) => input.addEventListener('keydown', (e) => {
  // isComposing：注音／拼音選字時按的 Enter 不算
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  if (!e.repeat) punch('auto');
}));

// ---------- 安裝到桌面 ----------
const installButton = $('#install');
let installPrompt = null; // Edge、Chrome 允許安裝時會提供
installButton.hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
window.addEventListener('appinstalled', () => { installPrompt = null; installButton.hidden = true; });

function installSteps() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return '請用 Safari 打開這一頁，按「分享」按鈕，再選「加入主畫面」。';
  if (/Android/.test(ua)) return '請用 Chrome 打開這一頁，按右上角「⋮」，再選「加到主畫面」。';
  if (/Edg\//.test(ua)) return '請按右上角「⋯」，在「更多工具」或「應用程式」裡選「將此網站安裝為應用程式」，並勾選建立桌面捷徑。';
  return '請用 Edge 或 Chrome 打開這一頁，從右上角選單選「安裝」或「建立捷徑」。';
}

installButton.addEventListener('click', async () => {
  // 剛打開頁面時，瀏覽器可能還在準備安裝功能，先等一下
  installButton.disabled = true;
  for (let i = 0; i < 15 && !installPrompt && 'onbeforeinstallprompt' in window; i += 1) await sleep(200);
  installButton.disabled = false;
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null; // 每次只能用一次，瀏覽器之後會再提供新的
    await prompt.prompt();
    return;
  }
  $('#installSteps').textContent = installSteps();
  // Windows 上的其他瀏覽器：直接改用 Edge 開啟這一頁
  $('#openEdge').hidden = !/Windows/.test(navigator.userAgent) || /Edg\//.test(navigator.userAgent);
  $('#installHelp').showModal();
});
$('#openEdge').addEventListener('click', () => { location.href = `microsoft-edge:${location.href.split('#')[0]}`; });

// ---------- 快捷按鈕 ----------
const FIXED_CODE = 'A001';
let codes = store.get('clock_codes', []);
let notes = store.get('clock_notes', ['加班', '請假']);
if (!Array.isArray(codes)) codes = [];
if (!Array.isArray(notes)) notes = ['加班', '請假'];

function useCode(value) { code.value = value; pin.focus(); }
function useNote(value) {
  const parts = note.value.split('、').filter(Boolean);
  if (!parts.includes(value)) note.value = [...parts, value].join('、').slice(0, 200);
  note.focus();
}

function addButton(label, maxLength, onAdd) {
  const input = el('input', { maxlength: maxLength, 'aria-label': label, placeholder: label });
  const button = el('button', { type: 'button', class: 'small' }, `＋ ${label}`);
  const finish = (save) => {
    if (!input.isConnected) return;
    const value = input.value.trim();
    input.value = '';
    input.replaceWith(button);
    if (save && value) onAdd(value);
  };
  button.addEventListener('click', () => { button.replaceWith(input); input.focus(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  return button;
}

function chip(value, key, onUse, onRemove) {
  return el('span', { class: 'chip' },
    el('button', { type: 'button', onclick: () => onUse(value) }, value, key ? el('kbd', {}, key) : null),
    onRemove ? el('button', { type: 'button', 'aria-label': `刪除 ${value}`, onclick: onRemove }, '×') : null);
}

function renderChips() {
  store.set('clock_codes', codes);
  store.set('clock_notes', notes);
  $('#codeChips').replaceChildren(
    chip(FIXED_CODE, 'Alt+1', useCode),
    ...codes.map((c, i) => chip(c, i < 8 ? `Alt+${i + 2}` : '', useCode, () => { codes = codes.filter((x) => x !== c); renderChips(); })),
    addButton('新增代號', 20, (v) => {
      v = v.toUpperCase();
      if (v !== FIXED_CODE && !codes.includes(v)) codes.push(v);
      renderChips();
    }));
  $('#noteChips').replaceChildren(
    ...notes.map((n, i) => chip(n, ['Alt+Q', 'Alt+W'][i], useNote, () => { notes = notes.filter((x) => x !== n); renderChips(); })),
    addButton('新增備註', 30, (v) => { if (!notes.includes(v)) notes.push(v); renderChips(); }));
}
renderChips();
setPunchEnabled();

document.addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  const noteIndex = ['KeyQ', 'KeyW'].indexOf(e.code);
  const value = digit ? [FIXED_CODE, ...codes][digit[1] - 1] : notes[noteIndex];
  if (!value) return;
  e.preventDefault();
  if (digit) useCode(value); else useNote(value);
});
