// 管理後台。登入後後端會發一組臨時通行碼，只存在這個分頁，關掉分頁就失效；PIN 不會被儲存。
'use strict';

const TOKEN_KEY = 'clock_admin_token';
let token = null;
try { token = sessionStorage.getItem(TOKEN_KEY); } catch { /* 忽略 */ }
let info = null; // 員工、設定、網路等總覽資料
let currentTab = 'alerts';
let renderId = 0;

function setToken(value) {
  token = value;
  try { if (value) sessionStorage.setItem(TOKEN_KEY, value); else sessionStorage.removeItem(TOKEN_KEY); } catch { /* 忽略 */ }
}

// ---------- 小工具 ----------
let toastTimer;
function toast(message, ok = true) {
  const t = $('#toast');
  t.className = `notice ${ok ? 'good' : 'bad'}`;
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ok ? 3000 : 6000);
}

function showLogin(message) {
  setToken(null);
  info = null;
  $('#app').hidden = true;
  $('#view').replaceChildren();
  $('#login').hidden = false;
  $('#loginError').hidden = !message;
  $('#loginError').textContent = message || '';
  $('#adminPin').value = '';
  $('#adminPin').focus();
}

const call = (name, args = {}) => rpc(`clock_admin_${name}`, { p_token: token, ...args });

// 執行一個動作：處理錯誤、登入過期，並避免連點
async function run(button, action) {
  if (button) button.disabled = true;
  try {
    await action();
  } catch (e) {
    if (e.relogin) showLogin(e.message); else toast(e.message, false);
  } finally {
    if (button) button.disabled = false;
  }
}
const btn = (label, action, cls) => el('button', { type: 'button', class: cls, onclick: (e) => run(e.currentTarget, action) }, label);

// 彈出視窗：取消回傳 null，確定回傳各欄位的值
function ask(title, { message, fields = [], confirm = '確定', danger = false }) {
  const dialog = $('#dialog');
  return new Promise((resolve) => {
    const inputs = fields.map((f) => el('input', { class: f.pin ? 'pin' : undefined, inputmode: f.pin ? 'numeric' : undefined, maxlength: f.max || 40, value: f.value || '', autocomplete: 'off' }));
    let answer = null;
    dialog.replaceChildren(el('form', { onsubmit: (e) => { e.preventDefault(); answer = inputs.map((i) => i.value); dialog.close(); } },
      el('h2', {}, title), message ? el('p', {}, message) : null,
      fields.map((f, i) => el('label', { class: 'field' }, f.label, inputs[i])),
      el('div', { class: 'dialogButtons' },
        el('button', { type: 'button', onclick: () => dialog.close() }, '取消'),
        el('button', { class: danger ? 'danger' : 'primary' }, confirm))));
    dialog.addEventListener('close', () => { dialog.replaceChildren(); resolve(answer); }, { once: true });
    dialog.showModal();
  });
}

function table(headers, rows, empty) {
  if (!rows.length) return el('p', { class: 'muted' }, empty);
  return el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, headers.map((h) => el('th', {}, h)))),
    el('tbody', {}, rows.map((cells) => el('tr', {}, cells.map((c) => (c instanceof HTMLTableCellElement ? c : el('td', {}, c ?? ''))))))));
}

const SOURCE = { self: '員工打卡', admin: '管理者補登' };

function csvText(rows) {
  const cell = (value) => {
    let s = String(value ?? '');
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 避免 Excel 把備註當公式執行
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`; // \uFEFF = BOM，Excel 才不會亂碼
}
function downloadCsv(name, rows) {
  const url = URL.createObjectURL(new Blob([csvText(rows)], { type: 'text/csv;charset=utf-8' }));
  const a = el('a', { href: url, download: `${name}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 日期計算一律用後端給的台北日期
function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function rangeBar(onQuery, extra = []) {
  const today = info.today;
  const from = el('input', { type: 'date', value: today, max: today });
  const to = el('input', { type: 'date', value: today, max: today });
  const preset = (label, start) => btn(label, () => { from.value = start; to.value = today; return onQuery(); });
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const bar = el('div', { class: 'bar' }, el('label', {}, '從', from), el('label', {}, '到', to), extra,
    btn('查詢', () => onQuery(), 'primary'), preset('今天', today), preset('本週', shiftDate(today, -weekday)), preset('本月', `${today.slice(0, 8)}01`));
  return { bar, from, to, name: () => `${from.value}_${to.value}` };
}

function employeeSelect(first) {
  return el('select', {}, el('option', { value: '' }, first),
    info.employees.map((e) => el('option', { value: e.id }, `${e.code} ${e.name}${e.active ? '' : '（停用）'}`)));
}

// ---------- 據點：每個據點有自己的網路、員工和上下班規則 ----------
const SITE_KEY = 'clock_site';
const reload = async () => {
  info = await call('overview', { p_site: store.get(SITE_KEY, null) });
  store.set(SITE_KEY, info.site); // 記住的據點如果已被刪除，後端會改給第一個
};
const siteCall = (name, args = {}) => call(name, { ...args, p_site: info.site });
const siteName = (id = info.site) => (info.sites.find((s) => s.id === id) || {}).name || '';
const fileName = (name) => `${siteName().replace(/[\\/:*?"<>|]/g, '_')}_${name}`;

function siteBar() {
  const select = el('select', { onchange: () => run(select, () => { store.set(SITE_KEY, Number(select.value)); return openTab(currentTab); }) },
    info.sites.map((s) => el('option', { value: s.id }, s.name)));
  select.value = info.site;
  return el('div', { class: 'bar' }, el('label', {}, '目前管理的據點', select));
}

// ---------- 各分頁 ----------
const TABS = {
  alerts: ['異常提醒', async (view) => {
    const out = el('div');
    let rows = [];
    const query = async () => {
      rows = await siteCall('alerts', { p_from: range.from.value || null, p_to: range.to.value || null });
      out.replaceChildren(table(['日期', '代號', '姓名', '異常', '說明'],
        rows.map((r) => [r.date, r.code, r.name, el('span', { class: 'tag bad' }, r.kind), r.detail]), '這段期間沒有異常'));
    };
    const range = rangeBar(query);
    range.bar.append(btn('匯出 CSV', () => downloadCsv(fileName(`異常提醒_${range.name()}`),
      [['日期', '員工代號', '姓名', '異常', '說明'], ...rows.map((r) => [r.date, r.code, r.name, r.kind, r.detail])])));
    view.append(el('section', { class: 'card panel' }, el('h2', {}, '異常提醒'), range.bar, out));
    await query();
  }],

  records: ['打卡紀錄', async (view) => {
    const out = el('div');
    const who = employeeSelect('全部員工');
    let rows = [];
    const query = async () => {
      rows = await siteCall('records', { p_from: range.from.value || null, p_to: range.to.value || null, p_employee: who.value ? Number(who.value) : null });
      out.replaceChildren(table(['日期', '時間', '代號', '姓名', '類型', '備註', '來源', '打卡 IP', ''],
        rows.map((r) => [r.date, r.time, r.code, r.name, el('span', { class: 'tag' }, TYPE_LABEL[r.type]), el('td', { class: 'wrapText' }, r.note),
          r.source === 'admin' ? el('span', { class: 'tag good' }, SOURCE.admin) : SOURCE.self, r.ip,
          r.source === 'admin' ? btn('撤銷', async () => {
            if (!await ask('撤銷補登', { message: `要撤銷 ${r.name} ${r.date} ${r.time} 的${TYPE_LABEL[r.type]}補登嗎？`, confirm: '撤銷', danger: true })) return;
            await call('record_void', { p_id: r.id });
            toast('已撤銷');
            await query();
          }, 'small danger') : '']), '這段期間沒有紀錄'));
    };
    const range = rangeBar(query, [el('label', {}, '員工', who)]);
    range.bar.append(btn('匯出 CSV', async () => {
      await query();
      downloadCsv(fileName(`打卡紀錄_${range.name()}`), [['員工代號', '姓名', '類型', '日期', '時間', '備註', '來源'],
        ...rows.map((r) => [r.code, r.name, TYPE_LABEL[r.type], r.date, r.time, r.note, SOURCE[r.source]])]);
    }));

    const addWho = employeeSelect('請選擇');
    const type = el('select', {}, Object.entries(TYPE_LABEL).map(([k, v]) => el('option', { value: k }, v)));
    const date = el('input', { type: 'date', value: info.today, max: info.today });
    const time = el('input', { type: 'time', value: info.settings.work_start });
    const memo = el('input', { maxlength: 200 });
    view.append(
      el('section', { class: 'card panel' }, el('h2', {}, '打卡紀錄'), range.bar, out),
      el('section', { class: 'card panel' }, el('h2', {}, '手動補打卡'),
        el('div', { class: 'bar' }, el('label', {}, '員工', addWho), el('label', {}, '類型', type), el('label', {}, '日期', date), el('label', {}, '時間', time), el('label', {}, '備註', memo),
          btn('補登', async () => {
            if (!addWho.value) throw new Error('請選擇員工');
            await call('record_add', { p_employee: Number(addWho.value), p_type: type.value, p_date: date.value || null, p_time: time.value || null, p_note: memo.value });
            toast('已補登');
            memo.value = '';
            await query();
          }, 'primary')),
        el('p', { class: 'muted' }, '補登會標記為「管理者補登」，而且可以撤銷。員工自己打的卡不能刪改，以便日後稽核。')));
    await query();
  }],

  month: ['月報', async (view) => {
    const out = el('div');
    const month = el('input', { type: 'month', value: info.today.slice(0, 7), max: info.today.slice(0, 7) });
    let rows = [];
    const query = async () => {
      if (!month.value) throw new Error('請選擇月份');
      rows = await siteCall('month', { p_month: `${month.value}-01` });
      out.replaceChildren(table(['代號', '姓名', '出勤天數', '工時', '遲到次數', '早退次數', '缺卡天數'],
        rows.map((r) => [r.code, r.name, String(r.days), minutesText(r.minutes), String(r.late), String(r.early), String(r.incomplete)]), '沒有員工資料'));
    };
    view.append(el('section', { class: 'card panel' }, el('h2', {}, '月報'),
      el('div', { class: 'bar' }, el('label', {}, '月份', month), btn('查詢', query, 'primary'),
        btn('匯出 CSV', async () => {
          await query();
          downloadCsv(fileName(`月報_${month.value}`), [['員工代號', '姓名', '出勤天數', '工時（小時）', '遲到次數', '早退次數', '缺卡天數'],
            ...rows.map((r) => [r.code, r.name, r.days, (r.minutes / 60).toFixed(2), r.late, r.early, r.incomplete])]);
        })),
      out, el('p', { class: 'muted' }, '缺卡的日子（沒有上班卡或下班卡）算不出工時，補登後會自動算進去。')));
    await query();
  }],

  employees: ['員工名單', async (view) => {
    const code = el('input', { maxlength: 20 });
    const name = el('input', { maxlength: 40 });
    const pin = el('input', { class: 'pin', inputmode: 'numeric', maxlength: 8, autocomplete: 'off' });
    const refresh = () => openTab('employees');
    const update = (e, changes) => call('employee_update', { p_id: e.id, p_name: e.name, p_active: e.active, ...changes });
    view.append(
      el('section', { class: 'card panel' }, el('h2', {}, '新增員工'),
        el('div', { class: 'bar' }, el('label', {}, '員工代號', code), el('label', {}, '姓名', name), el('label', {}, 'PIN（4 到 8 位數字）', pin),
          btn('新增', async () => {
            await siteCall('employee_add', { p_code: code.value, p_name: name.value, p_pin: pin.value });
            toast('已新增員工');
            await refresh();
          }, 'primary'))),
      el('section', { class: 'card panel' }, el('h2', {}, '員工名單'),
        table(['代號', '姓名', '狀態', ''], info.employees.map((e) => [e.code, e.name,
          e.active ? el('span', { class: `tag ${e.locked ? 'bad' : 'good'}` }, e.locked ? 'PIN 鎖定中' : '啟用中') : el('span', { class: 'tag' }, '已停用'),
          el('div', { class: 'rowButtons' },
            btn('改名', async () => {
              const a = await ask('修改姓名', { fields: [{ label: '姓名', value: e.name }] });
              if (a) { await update(e, { p_name: a[0] }); toast('已修改'); await refresh(); }
            }, 'small'),
            btn('重設 PIN', async () => {
              const a = await ask(`重設 ${e.name} 的 PIN`, { fields: [{ label: '新的 PIN（4 到 8 位數字）', pin: true, max: 8 }] });
              if (a) { await call('employee_reset_pin', { p_id: e.id, p_pin: a[0] }); toast('PIN 已重設，鎖定也已解除'); await refresh(); }
            }, 'small'),
            btn(e.active ? '停用' : '啟用', async () => {
              if (e.active && !await ask('停用員工', { message: `停用後 ${e.name} 就不能打卡，過去的紀錄會保留。`, confirm: '停用', danger: true })) return;
              await update(e, { p_active: !e.active });
              await refresh();
            }, `small${e.active ? ' danger' : ''}`))]), '還沒有員工，請先在上面新增')));
  }],

  network: ['公司網路', async (view) => {
    const label = el('input', { maxlength: 40, placeholder: '例如：辦公室 Wi-Fi' });
    view.append(el('section', { class: 'card panel' }, el('h2', {}, `「${siteName()}」的公司網路`),
      el('p', {}, '後端看到的目前 IP：', el('strong', {}, info.ip || '讀不到'), ' ',
        el('span', { class: `tag ${info.ip_site === info.site ? 'good' : 'bad'}` }, info.ip_site === info.site ? '已加入這個據點' : info.ip_site ? `屬於「${siteName(info.ip_site)}」` : '還沒加入')),
      el('div', { class: 'bar' }, el('label', {}, '名稱（選填）', label),
        btn('把目前網路設為公司網路', async () => {
          if (!await ask('設為公司網路', { message: `要把 ${info.ip} 加入「${siteName()}」嗎？請確認你現在用的是「${siteName()}」的網路，不是手機行動網路或家裡的網路。`, confirm: '加入' })) return;
          const r = await siteCall('network_add', { p_label: label.value });
          toast(r.added ? `已加入 ${r.net}` : `${r.net} 已經加入過了`);
          await openTab('network');
        }, 'primary')),
      table(['IP', '名稱', '加入時間', ''], info.networks.map((n) => [n.net, n.label, n.created,
        el('div', { class: 'rowButtons' }, n.current ? el('span', { class: 'tag good' }, '目前使用中') : null,
          btn('刪除', async () => {
            if (!await ask('刪除公司網路', { message: `刪除 ${n.net} 後，從這個網路就不能打卡了。`, confirm: '刪除', danger: true })) return;
            await call('network_delete', { p_id: n.id });
            await openTab('network');
          }, 'small danger'))]), '還沒有加入網路，這個據點目前不能打卡'),
      el('p', { class: 'muted' }, 'IPv6 會以整個網段（/64）加入，因為同一間公司的每台電腦 IPv6 都不同。如果公司的 IP 會變動，某天突然全部不能打卡時，回到這裡重新按一次即可。')));
  }],

  sites: ['據點管理', async (view) => {
    const name = el('input', { maxlength: 30, placeholder: '例如：台中分店' });
    const enter = (id, tab) => { store.set(SITE_KEY, id); return openTab(tab); };
    view.append(
      el('section', { class: 'card panel' }, el('h2', {}, '新增據點'),
        el('div', { class: 'bar' }, el('label', {}, '據點名稱', name),
          btn('新增', async () => {
            const id = await call('site_add', { p_name: name.value });
            toast('已新增據點，請設定上下班時間');
            await enter(id, 'settings');
          }, 'primary')),
        el('p', { class: 'muted' }, '新增後要做三件事：到「設定」改上下班時間、到「員工名單」新增員工，再用那個據點的電腦登入後台，到「公司網路」加入網路。')),
      el('section', { class: 'card panel' }, el('h2', {}, '所有據點'),
        table(['名稱', '網路', '員工', '上下班時間', ''], info.sites.map((s) => [s.name,
          s.networks ? `${s.networks} 個` : el('span', { class: 'tag bad' }, '未設定'), `${s.employees} 人`, `${s.work_start}–${s.work_end}`,
          el('div', { class: 'rowButtons' },
            btn('管理', () => enter(s.id, 'employees'), 'small'),
            btn('改名', async () => {
              const a = await ask('修改據點名稱', { fields: [{ label: '名稱', value: s.name, max: 30 }] });
              if (a) { await call('site_rename', { p_site: s.id, p_name: a[0] }); toast('已修改'); await openTab('sites'); }
            }, 'small'),
            info.sites.length > 1 && !s.employees ? btn('刪除', async () => {
              if (!await ask('刪除據點', { message: `要刪除「${s.name}」和它的公司網路設定嗎？刪除後無法復原。`, confirm: '刪除', danger: true })) return;
              await call('site_delete', { p_site: s.id });
              toast('已刪除');
              await openTab('sites');
            }, 'small danger') : null)]), ''),
        el('p', { class: 'muted' }, '員工打卡時，系統會依照他連的網路自動判斷據點，所以一個網路只能屬於一個據點，員工也只能在自己的據點打卡。有員工資料的據點不能刪除。')));
  }],

  settings: ['設定', async (view) => {
    const s = info.settings;
    const start = el('input', { type: 'time', value: s.work_start });
    const end = el('input', { type: 'time', value: s.work_end });
    const grace = el('input', { type: 'number', min: 0, max: 240, value: s.grace_minutes });
    const out = el('input', { type: 'number', min: 1, max: 720, value: s.max_out_minutes });
    const days = ['一', '二', '三', '四', '五', '六', '日'].map((label, i) => {
      const box = el('input', { type: 'checkbox', checked: s.workdays.includes(i + 1) });
      return { box, node: el('label', {}, box, `週${label}`) };
    });
    const pins = [0, 1, 2].map(() => el('input', { class: 'pin', inputmode: 'numeric', maxlength: 12, autocomplete: 'off' }));
    view.append(
      el('section', { class: 'card panel' }, el('h2', {}, `「${siteName()}」的上下班規則`),
        el('div', { class: 'bar' }, el('label', {}, '上班時間', start), el('label', {}, '下班時間', end),
          el('label', {}, '遲到寬限（分鐘）', grace), el('label', {}, '外出上限（分鐘）', out)),
        el('div', { class: 'muted' }, '上班日（其他日子不算遲到、早退或缺勤）'), el('div', { class: 'days' }, days.map((d) => d.node)),
        el('p', {}, btn('儲存設定', async () => {
          await siteCall('settings_save', { p_start: start.value || null, p_end: end.value || null,
            p_grace: grace.value === '' ? null : Number(grace.value), p_max_out: out.value === '' ? null : Number(out.value),
            p_workdays: days.flatMap((d, i) => (d.box.checked ? [i + 1] : [])) });
          toast('設定已儲存');
          await openTab('settings');
        }, 'primary')),
        el('p', { class: 'muted' }, '改設定後，過去的遲到、早退也會用新規則重新計算；需要保留舊結果請先匯出月報。')),
      el('section', { class: 'card panel' }, el('h2', {}, '修改管理者 PIN（所有據點共用）'),
        el('div', { class: 'bar' }, el('label', {}, '目前的 PIN', pins[0]), el('label', {}, '新的 PIN（6 到 12 位）', pins[1]), el('label', {}, '再輸入一次', pins[2]),
          btn('修改', async () => {
            if (pins[1].value !== pins[2].value) throw new Error('兩次輸入的新 PIN 不一樣');
            const r = await call('change_pin', { p_old: pins[0].value, p_new: pins[1].value });
            if (!r.ok) throw new Error(r.error);
            pins.forEach((p) => { p.value = ''; });
            toast('管理者 PIN 已修改');
          }, 'primary'))));
  }],
};

async function openTab(id) {
  const mine = ++renderId;
  currentTab = id;
  await reload();
  if (mine !== renderId) return; // 使用者已經切到別的分頁
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#tabs').replaceChildren(
    ...Object.entries(TABS).map(([key, [label]]) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(key === currentTab), onclick: (e) => run(e.currentTarget, () => openTab(key)) }, label)),
    btn('登出', async () => { await call('logout'); showLogin(); }));
  const page = el('div');
  $('#view').replaceChildren(...(id === 'sites' ? [page] : [siteBar(), page]));
  await TABS[id][1](page);
}

$('#login').addEventListener('submit', (e) => {
  e.preventDefault();
  const button = e.currentTarget.querySelector('button');
  run(button, async () => {
    const r = await rpc('clock_admin_login', { p_pin: $('#adminPin').value });
    $('#adminPin').value = '';
    if (!r.ok) { $('#loginError').textContent = r.error; $('#loginError').hidden = false; return; }
    setToken(r.token);
    await openTab('alerts');
  });
});

if (token) run(null, () => openTab('alerts')); else showLogin();
