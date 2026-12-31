// 打卡頁
'use strict';

const code = $('#code'), pin = $('#pin'), note = $('#note'), result = $('#result');
let busy = false;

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

// ---------- 公司網路狀態與今天動態 ----------
async function refresh() {
  const box = $('#network');
  try {
    const home = await rpc('clock_home');
    box.className = `notice ${home.allowed ? 'good' : 'bad'}`;
    box.textContent = home.allowed ? `已連上「${home.site}」的網路，可以打卡` : '目前不在公司網路，無法打卡';
    $('#feed').replaceChildren(...home.feed.map((r) => el('li', {},
      el('time', {}, r.time), el('span', {}, r.name), el('span', { class: 'tag' }, TYPE_LABEL[r.type]))));
    $('#feedEmpty').hidden = home.feed.length > 0;
    $('#feedEmpty').textContent = home.allowed ? '今天還沒有人打卡' : '連上公司網路後才看得到';
  } catch (e) {
    box.className = 'notice bad';
    box.textContent = e.message;
    $('#feedEmpty').textContent = '暫時讀不到資料';
  }
}
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

// ---------- 打卡 ----------
function showResult(ok, ...content) {
  result.className = `notice ${ok ? 'good' : 'bad'}`;
  result.replaceChildren(...content);
  result.hidden = false;
}

async function punch(type) {
  if (busy) return;
  if (!code.value.trim()) { showResult(false, '請輸入員工代號'); code.focus(); return; }
  if (!pin.value) { showResult(false, '請輸入 PIN'); pin.focus(); return; }
  busy = true;
  document.querySelectorAll('.actions button').forEach((b) => { b.disabled = true; });
  try {
    const r = await rpc('clock_punch', { p_code: code.value, p_pin: pin.value, p_type: type, p_note: note.value });
    pin.value = '';
    if (!r.ok) {
      showResult(false, r.error);
      pin.focus();
    } else {
      const lines = [el('strong', {}, `${r.name}　${TYPE_LABEL[r.type]}打卡成功　${r.time}`)];
      if (r.type === 'out') {
        lines.push(el('div', {}, `今日工時 ${minutesText(r.work_minutes)}（已扣除外出 ${minutesText(r.break_minutes)}）`));
      }
      showResult(true, ...lines);
      code.value = '';
      note.value = '';
      code.focus();
      refresh();
    }
  } catch (e) {
    showResult(false, e.message);
  } finally {
    busy = false;
    document.querySelectorAll('.actions button').forEach((b) => { b.disabled = false; });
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

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

installButton.addEventListener('click', async () => {
  // 剛打開頁面時，瀏覽器可能還在準備安裝功能，先等一下
  installButton.disabled = true;
  for (let i = 0; i < 15 && !installPrompt && 'onbeforeinstallprompt' in window; i += 1) await wait(200);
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

function useCode(value) { code.value = value; pin.focus(); }
function useNote(value) {
  const parts = note.value.split('、').filter(Boolean);
  if (!parts.includes(value)) note.value = [...parts, value].join('、').slice(0, 200);
  note.focus();
}

function addButton(label, maxLength, onAdd) {
  const input = el('input', { maxlength: maxLength, 'aria-label': label, placeholder: label, style: undefined });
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

document.addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  const noteIndex = ['KeyQ', 'KeyW'].indexOf(e.code);
  const value = digit ? [FIXED_CODE, ...codes][digit[1] - 1] : notes[noteIndex];
  if (!value) return;
  e.preventDefault();
  if (digit) useCode(value); else useNote(value);
});
