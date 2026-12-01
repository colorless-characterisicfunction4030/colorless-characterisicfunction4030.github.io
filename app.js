const STORAGE_KEY = 'financeApp_v1';

const EXPENSE_CATS = ['飲食', '交通', '購物', '娛樂', '帳單', '醫療', '其他'];
const INCOME_CATS = ['薪金', '兼職', '其他收入'];
const TRANSFER_CATS = ['現金（櫃員機攞現）', '八達通', '還卡', '戶口轉帳'];
const ALL_CATS = [...EXPENSE_CATS, ...INCOME_CATS, ...TRANSFER_CATS];
const TX_TYPES = ['expense', 'income', 'transfer'];
const PAYMENT_METHODS = ['滙豐', 'Mox', '恒生卡', 'PayMe', '八達通', '現金', '其他'];
const METHOD_NONE = '';

let data = emptyData();
let editingTxId = null;
let editingGoalId = null;
let editingBillId = null;
let lastOverKeys = new Set();
let notifyReady = false;

function emptyData() {
  return {
    transactions: [],
    goals: [],
    budgets: { overall: null, categories: {} },
    recurringBills: []
  };
}

function normalizeTime(value) {
  const s = String(value || '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!isFinite(hh) || !isFinite(mm) || hh > 23 || mm > 59) return '';
  return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

/** Pull a clock time out of notes like "外賣（18:59）" or "午餐(18:59)" without changing the note. */
function extractTimeFromNote(note) {
  const m = String(note || '').match(/[（(](\d{1,2}):(\d{2})[）)]/);
  if (!m) return '';
  return normalizeTime(m[1] + ':' + m[2]);
}

function normalizeStoredTx(tx) {
  if (!tx || typeof tx !== 'object') return null;
  const out = { ...tx };
  const time = normalizeTime(out.time) || extractTimeFromNote(out.note);
  if (time) out.time = time;
  else delete out.time;
  if (typeof out.method === 'string') out.method = out.method.trim();
  if (!out.method) delete out.method;
  return out;
}

function normalizeStoredGoal(goal) {
  if (!goal || typeof goal !== 'object') return null;
  const out = { ...goal };
  out.autoLink = !!out.autoLink;
  if (out.autoLink && isIsoDate(out.autoStartDate)) {
    out.autoStartDate = String(out.autoStartDate);
  } else if (!out.autoLink) {
    delete out.autoStartDate;
  }
  return out;
}

function normalizeStoredBill(bill) {
  if (!bill || typeof bill !== 'object') return null;
  const name = String(bill.name || '').trim();
  if (!name) return null;
  const dueDayRaw = Number(bill.dueDay);
  const dueDay = (isFinite(dueDayRaw) && dueDayRaw >= 1 && dueDayRaw <= 31) ? Math.round(dueDayRaw) : null;
  const nextDue = isIsoDate(bill.nextDue) ? String(bill.nextDue) : '';
  if (!dueDay && !nextDue) return null;
  const amountRaw = bill.amount;
  const amount = (amountRaw === null || amountRaw === undefined || String(amountRaw).trim() === '')
    ? null
    : Number(amountRaw);
  const out = {
    id: (bill.id === undefined || bill.id === null || String(bill.id) === '') ? newId() : bill.id,
    name,
    amount: (amount !== null && isFinite(amount) && amount >= 0) ? amount : null,
    type: normalizeType(bill.type || 'expense'),
    category: String(bill.category || '').trim() || '帳單',
    note: String(bill.note || '').trim(),
    method: String(bill.method || '').trim()
  };
  if (dueDay) out.dueDay = dueDay;
  if (nextDue) out.nextDue = nextDue;
  return out;
}

function normalizeData(raw) {
  const next = emptyData();
  if (!raw || typeof raw !== 'object') return next;
  if (Array.isArray(raw.transactions)) {
    next.transactions = raw.transactions.map(normalizeStoredTx).filter(Boolean);
  }
  if (Array.isArray(raw.goals)) {
    next.goals = raw.goals.map(normalizeStoredGoal).filter(Boolean);
  }
  if (raw.budgets && typeof raw.budgets === 'object') {
    const overall = raw.budgets.overall;
    next.budgets.overall = (overall === null || overall === undefined || overall === '')
      ? null
      : Number(overall);
    if (next.budgets.overall !== null && !isFinite(next.budgets.overall)) next.budgets.overall = null;
    if (raw.budgets.categories && typeof raw.budgets.categories === 'object') {
      const cats = {};
      Object.keys(raw.budgets.categories).forEach((key) => {
        const val = Number(raw.budgets.categories[key]);
        if (isFinite(val)) cats[key] = val;
      });
      next.budgets.categories = cats;
    }
  }
  if (Array.isArray(raw.recurringBills)) {
    next.recurringBills = raw.recurringBills.map(normalizeStoredBill).filter(Boolean);
  }
  return next;
}

function loadData() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      data = normalizeData(parsed);
      // Persist gently migrated times (from notes) so they stick, without changing notes.
      if (JSON.stringify(parsed) !== JSON.stringify(data)) persist();
    } catch (err) {
      data = emptyData();
    }
  } else {
    data = emptyData();
  }
  renderAll();
}

function persist() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function saveData() {
  persist();
  renderAll();
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function formatMoney(amount) {
  const n = Number(amount);
  const safe = isFinite(n) ? n : 0;
  const abs = Math.abs(safe).toLocaleString('en-HK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return '$' + abs;
}

function isTxType(value) {
  return TX_TYPES.includes(value);
}

function normalizeType(value) {
  return isTxType(value) ? value : 'expense';
}

function typeLabel(type) {
  if (type === 'income') return '收入';
  if (type === 'transfer') return '轉帳';
  return '支出';
}

function typeClass(type) {
  if (type === 'income') return 'income';
  if (type === 'transfer') return 'transfer';
  return 'expense';
}

function categoriesForType(type) {
  if (type === 'income') return INCOME_CATS;
  if (type === 'transfer') return TRANSFER_CATS;
  return EXPENSE_CATS;
}

function signedMoney(amount, type) {
  if (type === 'expense' || (type === 'auto' && amount < 0)) return '-' + formatMoney(amount);
  if (type === 'income' || (type === 'auto' && amount > 0)) return '+' + formatMoney(amount);
  return formatMoney(amount);
}

function updateTxTypeHint(type) {
  const hint = document.getElementById('txTypeHint');
  if (!hint) return;
  hint.hidden = normalizeType(type) !== 'transfer';
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return dateStr;
  const [y, m, d] = parts;
  return `${y}年${Number(m)}月${Number(d)}日`;
}

function formatDateTime(dateStr, timeStr) {
  const datePart = formatDate(dateStr);
  const time = normalizeTime(timeStr);
  return time ? `${datePart} ${time}` : datePart;
}

function monthKeyFromDateStr(dateStr) {
  return String(dateStr || '').slice(0, 7);
}

function currentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthKey(key) {
  const [y, m] = String(key).split('-');
  if (!y || !m) return key;
  return `${y}年${Number(m)}月`;
}

function toDateInput(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const date = new Date(y, m - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function newId() {
  return Date.now() + '-' + Math.random().toString(36).slice(2, 7);
}

function findById(list, id) {
  return list.find((item) => String(item.id) === String(id));
}

function parseAmount(value) {
  if (value === null || value === undefined || String(value).trim() === '') return NaN;
  const n = Number(value);
  return isFinite(n) ? n : NaN;
}

function showToast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2200);
}

function selectedMonthKey() {
  const el = document.getElementById('filterMonth');
  const v = el && el.value;
  return v || currentMonthKey();
}

function totalsMonthKey() {
  const key = selectedMonthKey();
  return key === 'all' ? 'all' : key;
}

function budgetMonthKey() {
  const key = selectedMonthKey();
  return key === 'all' ? currentMonthKey() : key;
}

function trendEndMonthKey() {
  const key = selectedMonthKey();
  return key === 'all' ? currentMonthKey() : key;
}

function syncMonthSelects(value) {
  ['viewMonth', 'chartMonth', 'filterMonth'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if ([...el.options].some((o) => o.value === value)) el.value = value;
  });
}

function onMonthSelectChange(ev) {
  syncMonthSelects(ev.target.value);
  renderSummary();
  renderBudgetPanel();
  renderCharts();
  renderTransactions();
}

function insertMonthOption(select, key) {
  if (!select || [...select.options].some((o) => o.value === key)) return;
  const opt = document.createElement('option');
  opt.value = key;
  opt.textContent = formatMonthKey(key);
  const after = [...select.options].find((o) => o.value !== 'all' && o.value < key);
  select.insertBefore(opt, after || null);
}

function stepViewMonth(delta) {
  const cur = selectedMonthKey();
  const from = cur === 'all' ? currentMonthKey() : cur;
  const next = shiftMonth(from, delta);
  ['viewMonth', 'filterMonth', 'chartMonth'].forEach((id) => {
    insertMonthOption(document.getElementById(id), next);
  });
  syncMonthSelects(next);
  renderSummary();
  renderBudgetPanel();
  renderCharts();
  renderTransactions();
}

/**
 * Sort key for a transaction: date + time.
 * Missing time is treated as 00:00 (start of that day), so in a newest-first
 * list it appears after timed records on the same date.
 */
function txSortStamp(tx) {
  const date = String(tx && tx.date || '');
  const time = normalizeTime(tx && tx.time) || '00:00';
  return date + 'T' + time;
}

function compareTxNewestFirst(a, b) {
  const dd = txSortStamp(b).localeCompare(txSortStamp(a));
  if (dd) return dd;
  return String(b.id).localeCompare(String(a.id), undefined, { numeric: true });
}

function renderAll() {
  ensureFilterOptions();
  renderTransactions();
  renderGoals();
  renderBills();
  renderBillsBanner();
  renderSummary();
  renderBudgetPanel();
  renderCharts();
  renderBudgetForm();
}

function monthTotals(monthKey) {
  let expense = 0;
  let income = 0;
  const byCategory = {};
  data.transactions.forEach((tx) => {
    if (monthKey !== 'all' && monthKeyFromDateStr(tx.date) !== monthKey) return;
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'expense') {
      expense += amt;
      byCategory[tx.category] = (byCategory[tx.category] || 0) + amt;
    } else if (tx.type === 'income') {
      income += amt;
    }
  });
  return { expense, income, net: income - expense, byCategory };
}

function netSavingsSince(startDate) {
  let income = 0;
  let expense = 0;
  data.transactions.forEach((tx) => {
    if (startDate && String(tx.date || '') < startDate) return;
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'income') income += amt;
    else if (tx.type === 'expense') expense += amt;
  });
  return income - expense;
}

function goalCurrentAmount(goal) {
  if (goal && goal.autoLink) return netSavingsSince(goal.autoStartDate || '');
  return Number(goal && goal.current) || 0;
}

function renderSummary() {
  const key = totalsMonthKey();
  const { expense, income, net } = monthTotals(key);
  const monthLabel = (key === 'all')
    ? '全部'
    : (key === currentMonthKey() ? '本月' : formatMonthKey(key));
  document.getElementById('monthExpenseLabel').textContent = monthLabel + '支出';
  document.getElementById('monthIncomeLabel').textContent = monthLabel + '收入';
  document.getElementById('monthExpense').textContent = formatMoney(expense);
  document.getElementById('monthIncome').textContent = formatMoney(income);
  const netEl = document.getElementById('monthNet');
  netEl.textContent = (net >= 0 ? '+' : '-') + formatMoney(net);
  netEl.className = 'value ' + (net >= 0 ? 'positive' : 'negative');
}

function budgetProgressHtml(name, spent, budget) {
  if (budget === null || budget === undefined || !isFinite(budget)) return '';
  const pctRaw = budget > 0 ? (spent / budget) * 100 : (spent > 0 ? 100 : 0);
  const pctBar = Math.min(100, pctRaw);
  const over = spent > budget;
  const warn = !over && pctRaw >= 80;
  let status;
  let statusClass = '';
  if (over) {
    status = `已超支 ${formatMoney(spent - budget)}（${Math.round(pctRaw)}%）`;
    statusClass = 'over';
  } else {
    status = `剩餘 ${formatMoney(budget - spent)}（已用 ${Math.round(pctRaw)}%）`;
  }
  const fillClass = over ? 'over' : (warn ? 'warn' : '');
  return `
    <div class="budget-row">
      <div class="budget-meta">
        <span class="name">${escapeHtml(name)}</span>
        <span class="status ${statusClass}">${formatMoney(spent)} / ${formatMoney(budget)} · ${status}</span>
      </div>
      <div class="progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pctBar)}" aria-label="${escapeHtml(name)}">
        <div class="progress-fill ${fillClass}" style="width:${pctBar}%"></div>
      </div>
    </div>`;
}

function collectOverspend(monthKey) {
  const { expense, byCategory } = monthTotals(monthKey);
  const issues = [];
  const overall = data.budgets.overall;
  const monthText = monthKey === currentMonthKey() ? '本月' : formatMonthKey(monthKey);
  if (overall !== null && isFinite(overall) && expense > overall) {
    issues.push({
      key: 'overall:' + monthKey,
      text: `${monthText}支出已超過總預算，超出 ${formatMoney(expense - overall)}（預算 ${formatMoney(overall)}，已用 ${formatMoney(expense)}）。`
    });
  }
  Object.keys(data.budgets.categories || {}).forEach((cat) => {
    const budget = Number(data.budgets.categories[cat]);
    if (!isFinite(budget)) return;
    const spent = byCategory[cat] || 0;
    if (spent > budget) {
      issues.push({
        key: 'cat:' + monthKey + ':' + cat,
        text: `${monthText}${cat}已超過預算，超出 ${formatMoney(spent - budget)}（預算 ${formatMoney(budget)}，已用 ${formatMoney(spent)}）。`
      });
    }
  });
  return issues;
}

function maybeNotify(issues) {
  const fresh = issues.filter((item) => !lastOverKeys.has(item.key));
  lastOverKeys = new Set(issues.map((item) => item.key));
  if (!notifyReady) {
    notifyReady = true;
    return;
  }
  if (!fresh.length) return;
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('記帳儲蓄', {
        body: fresh[0].text,
        icon: 'icons/icon-192.png'
      });
    }
  } catch (err) {
    // Notification API is optional and must fail gracefully.
  }
}

function renderBudgetPanel() {
  const monthKey = budgetMonthKey();
  const { expense, byCategory } = monthTotals(monthKey);
  const issues = collectOverspend(monthKey);
  const banner = document.getElementById('budgetBanner');
  if (issues.length) {
    banner.innerHTML = '<strong>預算提醒</strong><br>' + issues.map((i) => escapeHtml(i.text)).join('<br>');
    banner.hidden = false;
  } else {
    banner.hidden = true;
    banner.textContent = '';
  }
  maybeNotify(issues);

  const overall = data.budgets.overall;
  const catBudgets = data.budgets.categories || {};
  const catKeys = Object.keys(catBudgets).filter((k) => isFinite(Number(catBudgets[k])));
  const panel = document.getElementById('budgetPanel');
  if ((overall === null || !isFinite(overall)) && catKeys.length === 0) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }
  const monthText = monthKey === currentMonthKey() ? '本月' : formatMonthKey(monthKey);
  let html = '';
  if (overall !== null && isFinite(overall)) {
    html += budgetProgressHtml(monthText + '總預算', expense, overall);
  }
  catKeys.forEach((cat) => {
    html += budgetProgressHtml(cat, byCategory[cat] || 0, Number(catBudgets[cat]));
  });
  panel.innerHTML = html;
  panel.hidden = !html;
}

function monthSelectOptionsHtml(keys) {
  const months = Array.from(keys).sort().reverse();
  return '<option value="all">全部月份</option>' +
    months.map((key) => `<option value="${key}">${formatMonthKey(key)}</option>`).join('');
}

function collectMonthKeys() {
  const keys = new Set();
  let cursor = currentMonthKey();
  for (let i = 0; i < 18; i++) {
    keys.add(cursor);
    cursor = shiftMonth(cursor, -1);
  }
  data.transactions.forEach((tx) => {
    const key = monthKeyFromDateStr(tx.date);
    if (key) keys.add(key);
  });
  return keys;
}

function ensureFilterOptions() {
  const monthIds = ['filterMonth', 'viewMonth', 'chartMonth'];
  const prev = {};
  monthIds.forEach((id) => {
    const el = document.getElementById(id);
    prev[id] = el ? el.value : '';
  });
  const preferred = prev.filterMonth || prev.viewMonth || prev.chartMonth || currentMonthKey();
  const keys = collectMonthKeys();
  if (/^\d{4}-\d{2}$/.test(preferred)) keys.add(preferred);
  const html = monthSelectOptionsHtml(keys);
  monthIds.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = html;
  });
  const chosen = (preferred && (preferred === 'all' || keys.has(preferred))) ? preferred : currentMonthKey();
  syncMonthSelects(chosen);

  const catSel = document.getElementById('filterCategory');
  const prevCat = catSel.value;
  const cats = new Set(ALL_CATS);
  data.transactions.forEach((tx) => { if (tx.category) cats.add(tx.category); });
  catSel.innerHTML = '<option value="all">全部分類</option>' +
    Array.from(cats).map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (prevCat && [...catSel.options].some((o) => o.value === prevCat)) {
    catSel.value = prevCat;
  } else {
    catSel.value = 'all';
  }

  const methodSel = document.getElementById('filterMethod');
  if (methodSel) {
    const prevMethod = methodSel.value;
    const methods = new Set(PAYMENT_METHODS);
    data.transactions.forEach((tx) => { if (tx.method) methods.add(tx.method); });
    methodSel.innerHTML = '<option value="all">全部付款方式</option>' +
      '<option value="none">未填付款方式</option>' +
      Array.from(methods).map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    if (prevMethod && [...methodSel.options].some((o) => o.value === prevMethod)) {
      methodSel.value = prevMethod;
    } else {
      methodSel.value = 'all';
    }
  }
}

function getFilteredTransactions() {
  const q = (document.getElementById('txSearch').value || '').trim().toLowerCase();
  const month = document.getElementById('filterMonth').value || 'all';
  const type = document.getElementById('filterType').value || 'all';
  const cat = document.getElementById('filterCategory').value || 'all';
  const methodSel = document.getElementById('filterMethod');
  const method = (methodSel && methodSel.value) || 'all';
  return data.transactions.filter((tx) => {
    if (month !== 'all' && monthKeyFromDateStr(tx.date) !== month) return false;
    if (type !== 'all' && tx.type !== type) return false;
    if (cat !== 'all' && tx.category !== cat) return false;
    if (method === 'none') {
      if (tx.method) return false;
    } else if (method !== 'all' && tx.method !== method) {
      return false;
    }
    if (q) {
      const note = String(tx.note || '').toLowerCase();
      const category = String(tx.category || '').toLowerCase();
      const pay = String(tx.method || '').toLowerCase();
      if (!note.includes(q) && !category.includes(q) && !pay.includes(q)) return false;
    }
    return true;
  }).sort(compareTxNewestFirst);
}

function renderTransactions() {
  const list = document.getElementById('txList');
  const recent = getFilteredTransactions();
  const countEl = document.getElementById('txCount');
  countEl.textContent = recent.length ? `（${recent.length} 筆）` : '';
  if (recent.length === 0) {
    list.innerHTML = '<div class="empty">暫無交易紀錄</div>';
    return;
  }
  list.innerHTML = recent.map((tx) => {
    const methodBit = tx.method ? ` · <span class="method-tag">${escapeHtml(tx.method)}</span>` : '';
    return `
    <button type="button" class="tx-item" data-id="${escapeHtml(tx.id)}" aria-label="編輯交易：${escapeHtml(tx.category)}">
      <div class="tx-info">
        <div class="cat">${escapeHtml(tx.category)}${tx.source === 'assistant' ? '<span class="source-tag">助手</span>' : ''}</div>
        <div class="note">${escapeHtml(tx.note || '無備註')}${methodBit} · ${escapeHtml(formatDateTime(tx.date, tx.time))}</div>
      </div>
      <div class="amount ${typeClass(tx.type)}">${signedMoney(tx.amount, tx.type)} <span class="note" style="font-weight:normal;font-size:0.75rem">${typeLabel(tx.type)}</span></div>
    </button>`;
  }).join('');
  list.querySelectorAll('.tx-item').forEach((el) => {
    el.addEventListener('click', () => openEditTransaction(el.dataset.id));
  });
}

function renderGoals() {
  const list = document.getElementById('goalList');
  if (data.goals.length === 0) {
    list.innerHTML = '<div class="empty">暫無儲蓄目標</div>';
    return;
  }
  list.innerHTML = data.goals.map((g) => {
    const target = Number(g.target) || 0;
    const current = goalCurrentAmount(g);
    const pct = target > 0 ? Math.min(100, (Math.max(0, current) / target) * 100) : 0;
    const reached = target > 0 && current >= target;
    const autoNote = g.autoLink
      ? `<div style="font-size:0.8rem;opacity:0.7;margin-top:4px">自動計算：由 ${escapeHtml(g.autoStartDate ? formatDate(g.autoStartDate) : '最初')} 起嘅淨儲蓄</div>`
      : '';
    return `
      <button type="button" class="goal-item" data-id="${escapeHtml(g.id)}" aria-label="編輯目標：${escapeHtml(g.name)}">
        <div style="flex:1">
          <div>${escapeHtml(g.name)}${g.autoLink ? '<span class="goal-auto-tag">自動</span>' : ''}${reached ? ' · 已達標' : ''}</div>
          <div style="font-size:0.85rem;opacity:0.7">${current < 0 ? "-" : ""}${formatMoney(current)} / ${formatMoney(target)}</div>
          ${autoNote}
          <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
      </button>
    `;
  }).join('');
  list.querySelectorAll('.goal-item').forEach((el) => {
    el.addEventListener('click', () => openEditGoal(el.dataset.id));
  });
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function dateFromYmdParts(year, month, day) {
  const last = daysInMonth(year, month);
  const d = Math.min(day, last);
  return `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function addMonthsToIso(iso, months) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const date = new Date(y, m - 1 + months, 1);
  return dateFromYmdParts(date.getFullYear(), date.getMonth() + 1, d);
}

function nextDueFromDay(dueDay, fromDate) {
  const from = fromDate instanceof Date ? fromDate : new Date();
  const y = from.getFullYear();
  const m = from.getMonth() + 1;
  const candidate = dateFromYmdParts(y, m, dueDay);
  if (candidate >= toDateInput(from)) return candidate;
  return addMonthsToIso(dateFromYmdParts(y, m, dueDay), 1);
}

function billDueDate(bill, fromDate) {
  if (isIsoDate(bill.nextDue)) return bill.nextDue;
  if (bill.dueDay >= 1 && bill.dueDay <= 31) return nextDueFromDay(bill.dueDay, fromDate);
  return '';
}

function advanceBillDue(bill, afterIso) {
  const after = afterIso || billDueDate(bill) || toDateInput(new Date());
  const [y, m, d] = String(after).split('-').map(Number);
  const nextDay = new Date(y, m - 1, d + 1);
  if (bill.dueDay >= 1 && bill.dueDay <= 31) {
    bill.nextDue = nextDueFromDay(bill.dueDay, nextDay);
  } else if (isIsoDate(bill.nextDue)) {
    bill.nextDue = addMonthsToIso(bill.nextDue, 1);
    if (bill.nextDue <= after) bill.nextDue = addMonthsToIso(after, 1);
  }
}

function dueUrgency(dueIso, todayIso) {
  if (!dueIso) return null;
  const due = new Date(dueIso + 'T00:00:00');
  const today = new Date(todayIso + 'T00:00:00');
  const diff = Math.round((due - today) / 86400000);
  if (diff < 0) return { diff, rank: 0, label: `已過期 ${Math.abs(diff)} 日`, cls: 'bill-overdue' };
  if (diff === 0) return { diff, rank: 1, label: '今日到期', cls: 'bill-due-today' };
  if (diff === 1) return { diff, rank: 2, label: '明天到期', cls: '' };
  if (diff <= 7) return { diff, rank: 3, label: `${diff} 日後到期（${formatDate(dueIso)}）`, cls: '' };
  return { diff, rank: 4, label: `${formatDate(dueIso)} 到期`, cls: '' };
}

function upcomingBills() {
  const today = toDateInput(new Date());
  return (data.recurringBills || [])
    .map((bill) => {
      const due = billDueDate(bill);
      const urg = dueUrgency(due, today);
      return { bill, due, urg };
    })
    .filter((row) => row.urg && row.urg.diff <= 7)
    .sort((a, b) => a.urg.diff - b.urg.diff || String(a.bill.name).localeCompare(String(b.bill.name), 'zh-HK'));
}

function renderBillsBanner() {
  const el = document.getElementById('billsBanner');
  if (!el) return;
  const due = upcomingBills();
  if (!due.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = '<strong>定期帳單提醒</strong>' + due.map((row) => {
    const amt = row.bill.amount !== null && row.bill.amount !== undefined
      ? ' · ' + formatMoney(row.bill.amount)
      : ' · 金額待填';
    return `<button type="button" class="bill-alert" data-id="${escapeHtml(row.bill.id)}">
      <span><span class="${row.urg.cls}">${escapeHtml(row.bill.name)}</span> · ${escapeHtml(row.urg.label)}${amt}</span>
      <span class="bill-action">記一筆</span>
    </button>`;
  }).join('');
  el.querySelectorAll('.bill-alert').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      openConfirmBill(btn.dataset.id);
    });
  });
}

function renderBills() {
  const list = document.getElementById('billList');
  if (!list) return;
  const today = toDateInput(new Date());
  const bills = [...(data.recurringBills || [])].sort((a, b) => {
    const da = billDueDate(a) || '9999-99-99';
    const db = billDueDate(b) || '9999-99-99';
    return da.localeCompare(db) || String(a.name).localeCompare(String(b.name), 'zh-HK');
  });
  if (!bills.length) {
    list.innerHTML = '<div class="empty">未有定期帳單。可以加保險、管理費、健身月費或信用卡還款日，到期會喺主頁提醒，唔會自動入帳。</div>';
    return;
  }
  list.innerHTML = bills.map((bill) => {
    const due = billDueDate(bill);
    const urg = dueUrgency(due, today);
    const amt = bill.amount !== null && bill.amount !== undefined ? formatMoney(bill.amount) : '金額不固定';
    const dueText = urg ? urg.label : (due ? formatDate(due) : '未設到期日');
    const cls = urg && urg.diff <= 7 ? urg.cls : '';
    return `<button type="button" class="bill-item" data-id="${escapeHtml(bill.id)}" aria-label="編輯帳單：${escapeHtml(bill.name)}">
      <div>
        <div>${escapeHtml(bill.name)}</div>
        <div class="bill-meta">${escapeHtml(typeLabel(bill.type))} · ${escapeHtml(bill.category)}${bill.method ? ' · ' + escapeHtml(bill.method) : ''} · ${escapeHtml(amt)}</div>
        <div class="bill-meta ${cls}">${escapeHtml(dueText)}</div>
      </div>
    </button>`;
  }).join('');
  list.querySelectorAll('.bill-item').forEach((el) => {
    el.addEventListener('click', () => openEditBill(el.dataset.id));
  });
}

function renderCharts() {
  renderCategoryChart();
  renderTrendChart();
}

function renderCategoryChart() {
  const el = document.getElementById('catChart');
  const key = totalsMonthKey();
  const title = document.getElementById('catChartTitle');
  if (title) {
    title.textContent = (key === 'all')
      ? '全部支出分類'
      : ((key === currentMonthKey() ? '本月' : formatMonthKey(key)) + '支出分類');
  }
  const { byCategory } = monthTotals(key);
  const rows = Object.keys(byCategory)
    .map((cat) => ({ cat, amount: byCategory[cat] }))
    .filter((row) => row.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  if (!rows.length) {
    el.innerHTML = '<div class="empty">' + (key === 'all' ? '未有支出紀錄' : '呢個月未有支出紀錄') + '</div>';
    return;
  }
  const max = rows[0].amount;
  const total = rows.reduce((s, r) => s + r.amount, 0);
  el.innerHTML = rows.map((row) => {
    const width = max > 0 ? (row.amount / max) * 100 : 0;
    const share = total > 0 ? Math.round((row.amount / total) * 100) : 0;
    return `
      <div class="bar-row">
        <div class="bar-label">${escapeHtml(row.cat)}</div>
        <div class="bar-track" aria-hidden="true"><div class="bar-fill" style="width:${width}%"></div></div>
        <div class="bar-amt">${formatMoney(row.amount)}（${share}%）</div>
      </div>`;
  }).join('');
}

function renderTrendChart() {
  const el = document.getElementById('trendChart');
  const title = document.getElementById('trendChartTitle');
  const end = trendEndMonthKey();
  if (title) {
    title.textContent = end === currentMonthKey()
      ? '近六個月收支'
      : `截至${formatMonthKey(end)}嘅近六個月收支`;
  }
  const months = [];
  let cursor = end;
  for (let i = 0; i < 6; i++) {
    months.unshift(cursor);
    cursor = shiftMonth(cursor, -1);
  }
  const series = months.map((key) => {
    const t = monthTotals(key);
    return { key, income: t.income, expense: t.expense };
  });
  const max = Math.max(0, ...series.flatMap((s) => [s.income, s.expense]));
  const nowY = Number(String(end).slice(0, 4));
  const barH = (val) => {
    if (max <= 0) return 2;
    return Math.max(2, Math.round((val / max) * 150));
  };
  const label = (key) => {
    const [y, m] = key.split('-').map(Number);
    return y !== nowY ? `${String(y).slice(2)}年${m}月` : `${m}月`;
  };
  el.innerHTML = `
    <div class="trend-wrap">
      <div class="trend-scale">最高 ${formatMoney(max)}（綠色柱為收入，紅色柱為支出）</div>
      <div class="trend">
        ${series.map((s) => `
          <div class="trend-col">
            <div class="trend-bars">
              <div class="trend-bar income" style="height:${barH(s.income)}px" title="收入 ${formatMoney(s.income)}"></div>
              <div class="trend-bar expense" style="height:${barH(s.expense)}px" title="支出 ${formatMoney(s.expense)}"></div>
            </div>
            <div class="trend-label">${label(s.key)}</div>
          </div>
        `).join('')}
      </div>
      <div class="legend">
        <span><i class="swatch income"></i>收入</span>
        <span><i class="swatch expense"></i>支出</span>
      </div>
    </div>`;
}

function renderBudgetForm() {
  const overall = document.getElementById('budgetOverall');
  if (!overall) return;
  if (document.activeElement && document.getElementById('more').contains(document.activeElement)
      && document.activeElement.tagName === 'INPUT') {
    return;
  }
  overall.value = (data.budgets.overall === null || data.budgets.overall === undefined)
    ? ''
    : data.budgets.overall;
  const box = document.getElementById('budgetCategoryFields');
  box.innerHTML = EXPENSE_CATS.map((cat) => {
    const val = data.budgets.categories[cat];
    const value = (val === undefined || val === null) ? '' : val;
    return `
      <div class="form-group">
        <label for="budget-cat-${escapeHtml(cat)}">${escapeHtml(cat)}</label>
        <input type="number" id="budget-cat-${escapeHtml(cat)}" data-cat="${escapeHtml(cat)}" placeholder="留空即唔設" step="0.01" min="0" inputmode="decimal" value="${value}">
      </div>`;
  }).join('');
}

function saveBudget() {
  const overallRaw = document.getElementById('budgetOverall').value;
  if (String(overallRaw).trim() === '') {
    data.budgets.overall = null;
  } else {
    const n = parseAmount(overallRaw);
    if (!isFinite(n) || n < 0) {
      alert('請輸入有效嘅總預算金額，或留空取消總預算');
      return;
    }
    data.budgets.overall = n;
  }
  const cats = {};
  document.querySelectorAll('#budgetCategoryFields input[data-cat]').forEach((input) => {
    const raw = input.value;
    if (String(raw).trim() === '') return;
    const n = parseAmount(raw);
    if (!isFinite(n) || n < 0) return;
    cats[input.dataset.cat] = n;
  });
  data.budgets.categories = cats;
  saveData();
  showToast('已儲存預算');
}

function populateSelect(select, list, selected, extraTop) {
  const items = extraTop ? [...extraTop, ...list] : [...list];
  const unique = [];
  items.forEach((item) => {
    if (!unique.includes(item)) unique.push(item);
  });
  const chosen = unique.includes(selected) ? selected : (unique[0] ?? '');
  select.innerHTML = unique.map((c) =>
    `<option value="${escapeHtml(c)}"${c === chosen ? ' selected' : ''}>${c === '' ? '未填' : escapeHtml(c)}</option>`
  ).join('');
}

function populateCategories(type, selected, keepUnknown = false) {
  const select = document.getElementById('txCategory');
  const base = categoriesForType(normalizeType(type));
  const list = (keepUnknown && selected && !base.includes(selected)) ? [selected, ...base] : [...base];
  const chosen = list.includes(selected) ? selected : list[0];
  select.innerHTML = list.map((c) =>
    `<option value="${escapeHtml(c)}"${c === chosen ? ' selected' : ''}>${escapeHtml(c)}</option>`
  ).join('');
}

function populateMethods(selectId, selected, keepUnknown = false) {
  const select = document.getElementById(selectId);
  if (!select) return;
  const base = [...PAYMENT_METHODS];
  const list = (keepUnknown && selected && selected !== METHOD_NONE && !base.includes(selected))
    ? [selected, ...base]
    : [...base];
  populateSelect(select, list, selected || METHOD_NONE, [METHOD_NONE]);
}

function populateBillCategories(type, selected, keepUnknown = false) {
  const select = document.getElementById('billCategory');
  const typ = normalizeType(type);
  const base = categoriesForType(typ);
  const fallback = typ === 'transfer' ? '還卡' : (typ === 'income' ? '其他收入' : '帳單');
  const list = (keepUnknown && selected && !base.includes(selected)) ? [selected, ...base] : [...base];
  const chosen = list.includes(selected) ? selected : (list.includes(fallback) ? fallback : list[0]);
  select.innerHTML = list.map((c) =>
    `<option value="${escapeHtml(c)}"${c === chosen ? ' selected' : ''}>${escapeHtml(c)}</option>`
  ).join('');
}

function switchTab(tab) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  const panel = document.getElementById(tab);
  if (panel) panel.classList.add('active');
  document.querySelectorAll('nav button[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
  });
  if (tab === 'more') {
    renderBudgetForm();
    renderBills();
  }
  window.scrollTo(0, 0);
}

function openAddModal() {
  editingTxId = null;
  document.getElementById('txModalTitle').textContent = '新增交易';
  document.getElementById('txDeleteBtn').hidden = true;
  document.getElementById('txType').value = 'expense';
  document.getElementById('txAmount').value = '';
  document.getElementById('txNote').value = '';
  document.getElementById('txDate').value = toDateInput(new Date());
  document.getElementById('txTime').value = '';
  populateCategories('expense');
  populateMethods('txMethod', METHOD_NONE);
  updateTxTypeHint('expense');
  document.getElementById('addModal').classList.add('show');
  setTimeout(() => document.getElementById('txAmount').focus(), 50);
}

function openEditTransaction(id) {
  const tx = findById(data.transactions, id);
  if (!tx) return;
  editingTxId = tx.id;
  document.getElementById('txModalTitle').textContent = '編輯交易';
  document.getElementById('txDeleteBtn').hidden = false;
  const typ = normalizeType(tx.type);
  document.getElementById('txType').value = typ;
  document.getElementById('txAmount').value = tx.amount;
  document.getElementById('txNote').value = tx.note || '';
  document.getElementById('txDate').value = tx.date || toDateInput(new Date());
  document.getElementById('txTime').value = normalizeTime(tx.time);
  populateCategories(typ, tx.category, true);
  populateMethods('txMethod', tx.method || METHOD_NONE, true);
  updateTxTypeHint(typ);
  document.getElementById('addModal').classList.add('show');
}

function syncGoalAutoUi() {
  const on = document.getElementById('goalAutoLink').checked;
  const startWrap = document.getElementById('goalAutoStartWrap');
  const hint = document.getElementById('goalAutoHint');
  const current = document.getElementById('goalCurrent');
  startWrap.hidden = !on;
  hint.hidden = !on;
  current.readOnly = on;
  current.style.opacity = on ? '0.7' : '';
  if (on) {
    if (!document.getElementById('goalAutoStart').value) {
      document.getElementById('goalAutoStart').value = toDateInput(new Date());
    }
    current.value = netSavingsSince(document.getElementById('goalAutoStart').value || '');
  }
}

function openGoalModal() {
  editingGoalId = null;
  document.getElementById('goalModalTitle').textContent = '新增儲蓄目標';
  document.getElementById('goalDeleteBtn').hidden = true;
  document.getElementById('goalName').value = '';
  document.getElementById('goalTarget').value = '';
  document.getElementById('goalCurrent').value = '0';
  document.getElementById('goalAutoLink').checked = false;
  document.getElementById('goalAutoStart').value = toDateInput(new Date());
  syncGoalAutoUi();
  document.getElementById('goalModal').classList.add('show');
  setTimeout(() => document.getElementById('goalName').focus(), 50);
}

function openEditGoal(id) {
  const goal = findById(data.goals, id);
  if (!goal) return;
  editingGoalId = goal.id;
  document.getElementById('goalModalTitle').textContent = '編輯儲蓄目標';
  document.getElementById('goalDeleteBtn').hidden = false;
  document.getElementById('goalName').value = goal.name;
  document.getElementById('goalTarget').value = goal.target;
  document.getElementById('goalAutoLink').checked = !!goal.autoLink;
  document.getElementById('goalAutoStart').value = goal.autoStartDate || toDateInput(new Date());
  document.getElementById('goalCurrent').value = goalCurrentAmount(goal);
  syncGoalAutoUi();
  document.getElementById('goalModal').classList.add('show');
}

function closeModal(id) {
  document.getElementById(id).classList.remove('show');
}

function saveTransaction() {
  const amount = parseAmount(document.getElementById('txAmount').value);
  if (!isFinite(amount) || amount <= 0) {
    alert('請輸入有效金額');
    return;
  }
  const date = document.getElementById('txDate').value;
  if (!date) {
    alert('請選擇日期');
    return;
  }
  const category = document.getElementById('txCategory').value;
  if (!category) {
    alert('請選擇分類');
    return;
  }
  const time = normalizeTime(document.getElementById('txTime').value);
  const method = (document.getElementById('txMethod').value || '').trim();
  const payload = {
    type: normalizeType(document.getElementById('txType').value),
    amount,
    category,
    note: document.getElementById('txNote').value.trim(),
    date
  };
  if (editingTxId !== null) {
    const tx = findById(data.transactions, editingTxId);
    if (!tx) return;
    Object.assign(tx, payload);
    if (time) tx.time = time;
    else delete tx.time;
    if (method) tx.method = method;
    else delete tx.method;
  } else {
    const row = { id: newId(), ...payload };
    if (time) row.time = time;
    if (method) row.method = method;
    data.transactions.push(row);
  }
  saveData();
  closeModal('addModal');
  document.getElementById('txAmount').value = '';
  document.getElementById('txNote').value = '';
  document.getElementById('txTime').value = '';
  if (editingTxId === null) switchTab('home');
  editingTxId = null;
  showToast('已儲存交易');
}

function deleteTransaction() {
  if (editingTxId === null) return;
  if (!confirm('確定刪除呢筆交易？刪除後唔可以還原。')) return;
  data.transactions = data.transactions.filter((tx) => String(tx.id) !== String(editingTxId));
  editingTxId = null;
  saveData();
  closeModal('addModal');
  showToast('已刪除交易');
}

function saveGoal() {
  const name = document.getElementById('goalName').value.trim();
  const target = parseAmount(document.getElementById('goalTarget').value);
  const autoLink = document.getElementById('goalAutoLink').checked;
  const autoStartDate = document.getElementById('goalAutoStart').value;
  if (!name || !isFinite(target) || target <= 0) {
    alert('請填寫目標名稱同有效目標金額');
    return;
  }
  if (autoLink && !isIsoDate(autoStartDate)) {
    alert('請選擇自動計算嘅開始日期');
    return;
  }
  let current;
  if (autoLink) {
    current = netSavingsSince(autoStartDate);
  } else {
    const currentRaw = document.getElementById('goalCurrent').value;
    current = String(currentRaw).trim() === '' ? 0 : parseAmount(currentRaw);
    if (!isFinite(current) || current < 0) {
      alert('請輸入有效嘅已儲金額（不可少於 0）');
      return;
    }
  }
  const payload = { name, target, current, autoLink };
  if (autoLink) payload.autoStartDate = autoStartDate;
  if (editingGoalId !== null) {
    const goal = findById(data.goals, editingGoalId);
    if (!goal) return;
    Object.assign(goal, payload);
    if (!autoLink) delete goal.autoStartDate;
  } else {
    const row = { id: newId(), ...payload };
    if (!autoLink) delete row.autoStartDate;
    data.goals.push(row);
  }
  saveData();
  closeModal('goalModal');
  document.getElementById('goalName').value = '';
  document.getElementById('goalTarget').value = '';
  document.getElementById('goalCurrent').value = '0';
  document.getElementById('goalAutoLink').checked = false;
  editingGoalId = null;
  switchTab('goals');
  showToast('已儲存目標');
}

function deleteGoal() {
  if (editingGoalId === null) return;
  if (!confirm('確定刪除呢個儲蓄目標？刪除後唔可以還原。')) return;
  data.goals = data.goals.filter((g) => String(g.id) !== String(editingGoalId));
  editingGoalId = null;
  saveData();
  closeModal('goalModal');
  showToast('已刪除目標');
}

function openBillModal() {
  editingBillId = null;
  document.getElementById('billModalTitle').textContent = '新增定期帳單';
  document.getElementById('billDeleteBtn').hidden = true;
  document.getElementById('billName').value = '';
  document.getElementById('billAmount').value = '';
  document.getElementById('billDueDay').value = '';
  document.getElementById('billNextDue').value = '';
  document.getElementById('billType').value = 'expense';
  document.getElementById('billNote').value = '';
  populateBillCategories('expense', '帳單');
  populateMethods('billMethod', METHOD_NONE);
  document.getElementById('billModal').classList.add('show');
  setTimeout(() => document.getElementById('billName').focus(), 50);
}

function openEditBill(id) {
  const bill = findById(data.recurringBills, id);
  if (!bill) return;
  editingBillId = bill.id;
  document.getElementById('billModalTitle').textContent = '編輯定期帳單';
  document.getElementById('billDeleteBtn').hidden = false;
  document.getElementById('billName').value = bill.name;
  document.getElementById('billAmount').value = (bill.amount === null || bill.amount === undefined) ? '' : bill.amount;
  document.getElementById('billDueDay').value = bill.dueDay || '';
  document.getElementById('billNextDue').value = bill.nextDue || billDueDate(bill) || '';
  const typ = normalizeType(bill.type || 'expense');
  document.getElementById('billType').value = typ;
  document.getElementById('billNote').value = bill.note || '';
  populateBillCategories(typ, bill.category, true);
  populateMethods('billMethod', bill.method || METHOD_NONE, true);
  document.getElementById('billModal').classList.add('show');
}

function saveBill() {
  const name = document.getElementById('billName').value.trim();
  if (!name) {
    alert('請填寫帳單名稱');
    return;
  }
  const dueDayRaw = document.getElementById('billDueDay').value;
  const dueDay = String(dueDayRaw).trim() === '' ? null : Number(dueDayRaw);
  const nextDue = document.getElementById('billNextDue').value;
  const hasDay = dueDay !== null && isFinite(dueDay) && dueDay >= 1 && dueDay <= 31;
  const hasNext = isIsoDate(nextDue);
  if (!hasDay && !hasNext) {
    alert('請填寫每月幾號，或者下次到期日');
    return;
  }
  if (dueDayRaw !== '' && !hasDay) {
    alert('每月幾號請填 1 至 31');
    return;
  }
  const amountRaw = document.getElementById('billAmount').value;
  let amount = null;
  if (String(amountRaw).trim() !== '') {
    amount = parseAmount(amountRaw);
    if (!isFinite(amount) || amount < 0) {
      alert('請輸入有效金額，或留空表示金額不固定');
      return;
    }
  }
  const typ = normalizeType(document.getElementById('billType').value);
  const category = document.getElementById('billCategory').value;
  if (!category) {
    alert('請選擇分類');
    return;
  }
  const payload = {
    name,
    amount,
    type: typ,
    category,
    note: document.getElementById('billNote').value.trim(),
    method: (document.getElementById('billMethod').value || '').trim()
  };
  if (hasDay) payload.dueDay = Math.round(dueDay);
  if (hasNext) payload.nextDue = nextDue;
  if (editingBillId !== null) {
    const bill = findById(data.recurringBills, editingBillId);
    if (!bill) return;
    delete bill.dueDay;
    delete bill.nextDue;
    Object.assign(bill, payload);
  } else {
    data.recurringBills.push({ id: newId(), ...payload });
  }
  saveData();
  closeModal('billModal');
  editingBillId = null;
  switchTab('more');
  showToast('已儲存定期帳單');
}

function deleteBill() {
  if (editingBillId === null) return;
  if (!confirm('確定刪除呢個定期帳單？刪除後唔可以還原。')) return;
  data.recurringBills = data.recurringBills.filter((b) => String(b.id) !== String(editingBillId));
  editingBillId = null;
  saveData();
  closeModal('billModal');
  showToast('已刪除定期帳單');
}

let pendingBill = null;

function openConfirmBill(id) {
  const bill = findById(data.recurringBills, id);
  if (!bill) return;
  pendingBill = bill;
  const due = billDueDate(bill);
  document.getElementById('confirmBillIntro').textContent =
    `確認之後先會記一筆${typeLabel(bill.type)}，唔會自動入帳。入帳後會將下次到期日推後。`;
  const rows = [
    ['名稱', bill.name],
    ['類型', typeLabel(bill.type)],
    ['分類', bill.category || '—'],
    ['付款方式', bill.method || '未填'],
    ['備註', bill.note || '無'],
    ['到期日', due ? formatDate(due) : '未設']
  ];
  document.getElementById('confirmBillDetails').innerHTML = rows.map(([k, v]) =>
    `<div class="confirm-add-row"><span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span></div>`
  ).join('');
  document.getElementById('confirmBillAmount').value =
    (bill.amount !== null && bill.amount !== undefined) ? bill.amount : '';
  document.getElementById('confirmBillDate').value = toDateInput(new Date());
  document.getElementById('confirmBillTime').value = '';
  document.getElementById('confirmBillModal').classList.add('show');
}

function cancelConfirmBill() {
  pendingBill = null;
  closeModal('confirmBillModal');
}

function confirmBillRecord() {
  if (!pendingBill) return;
  const amount = parseAmount(document.getElementById('confirmBillAmount').value);
  if (!isFinite(amount) || amount <= 0) {
    alert('請輸入有效金額先入帳');
    return;
  }
  const date = document.getElementById('confirmBillDate').value;
  if (!isIsoDate(date)) {
    alert('請選擇入帳日期');
    return;
  }
  const time = normalizeTime(document.getElementById('confirmBillTime').value);
  const bill = findById(data.recurringBills, pendingBill.id) || pendingBill;
  const tx = {
    id: newId(),
    type: normalizeType(bill.type),
    amount,
    category: bill.category || '帳單',
    note: bill.note || bill.name,
    date
  };
  if (time) tx.time = time;
  if (bill.method) tx.method = bill.method;
  data.transactions.push(tx);
  advanceBillDue(bill, billDueDate(bill) || date);
  pendingBill = null;
  saveData();
  closeModal('confirmBillModal');
  switchTab('home');
  showToast('已入帳，下次到期日已更新');
}

function todayStamp() {
  return toDateInput(new Date());
}

function downloadFile(filename, mime, text) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function exportJson() {
  const payload = JSON.stringify(data, null, 2);
  downloadFile(`記帳儲蓄-備份-${todayStamp()}.json`, 'application/json', payload);
  showToast('已匯出 JSON 備份');
}

function csvCell(value) {
  const s = String(value ?? '');
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function exportCsv() {
  const header = ['日期', '時間', '類型', '分類', '付款方式', '金額', '備註'];
  const rows = [...data.transactions]
    .sort((a, b) => txSortStamp(a).localeCompare(txSortStamp(b)))
    .map((tx) => [
      tx.date,
      normalizeTime(tx.time),
      typeLabel(tx.type),
      tx.category,
      tx.method || '',
      Number(tx.amount).toFixed(2),
      tx.note || ''
    ].map(csvCell).join(','));
  const csv = '\uFEFF' + header.join(',') + '\n' + rows.join('\n');
  downloadFile(`記帳儲蓄-交易-${todayStamp()}.csv`, 'text/csv;charset=utf-8', csv);
  showToast('已匯出交易 CSV');
}

function isValidBackup(obj) {
  if (window.LedgerSync && typeof LedgerSync.isValidBackup === 'function') {
    return LedgerSync.isValidBackup(obj);
  }
  return obj && typeof obj === 'object' && Array.isArray(obj.transactions) && Array.isArray(obj.goals);
}

function isValidIncomingTx(tx) {
  if (!tx || typeof tx !== 'object') return false;
  if (tx.id === undefined || tx.id === null || String(tx.id) === '') return false;
  const amount = Number(tx.amount);
  if (!isFinite(amount) || amount <= 0) return false;
  if (!isTxType(tx.type)) return false;
  if (!tx.category || !String(tx.category).trim()) return false;
  if (!isIsoDate(tx.date)) return false;
  return true;
}

function isValidIncomingGoal(goal) {
  if (!goal || typeof goal !== 'object') return false;
  if (goal.id === undefined || goal.id === null || String(goal.id) === '') return false;
  if (!goal.name || !String(goal.name).trim()) return false;
  const target = Number(goal.target);
  if (!isFinite(target) || target <= 0) return false;
  return true;
}

function isValidIncomingBill(bill) {
  if (!bill || typeof bill !== 'object') return false;
  if (bill.id === undefined || bill.id === null || String(bill.id) === '') return false;
  if (!bill.name || !String(bill.name).trim()) return false;
  const dueDay = Number(bill.dueDay);
  const hasDay = isFinite(dueDay) && dueDay >= 1 && dueDay <= 31;
  if (!hasDay && !isIsoDate(bill.nextDue)) return false;
  if (bill.type && !isTxType(bill.type)) return false;
  return true;
}

function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function sanitizeTx(tx, fallbackId) {
  const out = {
    id: (tx.id === undefined || tx.id === null || String(tx.id) === '') ? fallbackId : tx.id,
    type: normalizeType(tx.type),
    amount: Number(tx.amount),
    category: String(tx.category || '').trim(),
    note: String(tx.note || '').trim(),
    date: String(tx.date || '')
  };
  const time = normalizeTime(tx.time) || extractTimeFromNote(out.note);
  if (time) out.time = time;
  const method = String(tx.method || '').trim();
  if (method) out.method = method;
  if (tx.source) out.source = String(tx.source);
  return out;
}

function sanitizeGoal(goal) {
  const current = Number(goal.current);
  const out = {
    id: goal.id,
    name: String(goal.name || '').trim(),
    target: Number(goal.target),
    current: isFinite(current) && current >= 0 ? current : 0
  };
  if (goal.autoLink) {
    out.autoLink = true;
    if (isIsoDate(goal.autoStartDate)) out.autoStartDate = String(goal.autoStartDate);
    if (out.autoStartDate) out.current = netSavingsSince(out.autoStartDate);
  }
  if (goal.source) out.source = String(goal.source);
  return out;
}

function sanitizeBill(bill) {
  return normalizeStoredBill(bill);
}

/** Add items whose ids are not already local. Never overwrite or delete local records. */
function mergeIncoming(incoming) {
  if (window.LedgerSync && typeof LedgerSync.mergeLedger === 'function') {
    const result = LedgerSync.mergeLedger(data, incoming, { adoptBudgetsIfLocalEmpty: false });
    data.transactions = result.data.transactions;
    data.goals = result.data.goals;
    data.recurringBills = result.data.recurringBills;
    return result.added;
  }
  const txs = Array.isArray(incoming && incoming.transactions) ? incoming.transactions : [];
  const goals = Array.isArray(incoming && incoming.goals) ? incoming.goals : [];
  const bills = Array.isArray(incoming && incoming.recurringBills) ? incoming.recurringBills : [];
  let added = 0;
  txs.forEach((tx) => {
    if (!isValidIncomingTx(tx)) return;
    if (findById(data.transactions, tx.id)) return;
    data.transactions.push(sanitizeTx(tx));
    added += 1;
  });
  goals.forEach((goal) => {
    if (!isValidIncomingGoal(goal)) return;
    if (findById(data.goals, goal.id)) return;
    data.goals.push(sanitizeGoal(goal));
    added += 1;
  });
  bills.forEach((bill) => {
    if (!isValidIncomingBill(bill)) return;
    if (findById(data.recurringBills, bill.id)) return;
    const row = sanitizeBill(bill);
    if (!row) return;
    if (!row.id) row.id = bill.id;
    data.recurringBills.push(row);
    added += 1;
  });
  return added;
}

function showSyncBanner(message, durationMs) {
  const el = document.getElementById('syncBanner');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(showSyncBanner._timer);
  showSyncBanner._timer = setTimeout(() => {
    el.hidden = true;
  }, durationMs || 5000);
}

const INBOX_POLL_MS = 45000;
let inboxTimer = null;
let inboxBusy = false;

async function pullInbox() {
  if (inboxBusy) return;
  inboxBusy = true;
  try {
    const res = await fetch('/inbox.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const payload = await res.json();
    if (!payload || typeof payload !== 'object') return;
    const added = mergeIncoming(payload);
    if (added > 0) {
      saveData();
      showSyncBanner('已從助手同步了 ' + added + ' 筆記錄');
    }
  } catch (err) {
    // Ignore network / 404 / parse errors so a missing inbox never blocks the app.
  } finally {
    inboxBusy = false;
  }
}

function startInboxSync() {
  pullInbox();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pullInbox();
  });
  window.addEventListener('focus', () => {
    if (document.visibilityState === 'visible') pullInbox();
  });
  if (inboxTimer) clearInterval(inboxTimer);
  inboxTimer = setInterval(() => {
    if (document.visibilityState === 'visible') pullInbox();
  }, INBOX_POLL_MS);
}

let pendingImportMode = 'replace';
let pendingAddTxs = [];

function canConfirmAdd(tx) {
  if (!tx || typeof tx !== 'object') return false;
  const amount = Number(tx.amount);
  if (!isFinite(amount) || amount <= 0) return false;
  if (!isTxType(tx.type)) return false;
  if (!tx.category || !String(tx.category).trim()) return false;
  if (!isIsoDate(tx.date)) return false;
  return true;
}

function clearAddHash() {
  if (!String(location.hash || '').startsWith('#add=')) return;
  history.replaceState(null, '', location.pathname + location.search);
}

function cancelConfirmAdd() {
  pendingAddTxs = [];
  closeModal('confirmAddModal');
  clearAddHash();
}

function hasExistingId(tx) {
  const rawId = tx && tx.id;
  const hasId = !(rawId === undefined || rawId === null || String(rawId) === '');
  return hasId && !!findById(data.transactions, rawId);
}

function confirmRowHtml(tx) {
  const bits = [
    (isTxType(tx && tx.type) ? typeLabel(tx.type) : '（無效類型）'),
    (isFinite(Number(tx && tx.amount)) && Number(tx.amount) > 0) ? formatMoney(tx.amount) : '（無效金額）',
    (tx && tx.category) ? String(tx.category) : '（未有分類）',
    (tx && tx.method) ? String(tx.method) : '',
    (tx && tx.note) ? String(tx.note) : '',
    isIsoDate(tx && tx.date) ? formatDateTime(tx.date, tx && tx.time) : '（無效日期）'
  ].filter(Boolean);
  return escapeHtml(bits.join(' · '));
}

function openConfirmAddSheet(txs) {
  const list = Array.isArray(txs) ? txs : [txs];
  pendingAddTxs = list;
  const title = document.getElementById('confirmAddTitle');
  const body = document.getElementById('confirmAddBody');
  const validNew = list.filter((tx) => canConfirmAdd(tx) && !hasExistingId(tx));
  const btn = document.getElementById('confirmAddBtn');

  if (list.length === 1) {
    const tx = list[0];
    if (title) title.textContent = '確認入帳';
    const rows = [
      ['類型', (tx && isTxType(tx.type)) ? typeLabel(tx.type) : '（無效）'],
      ['金額', (isFinite(Number(tx && tx.amount)) && Number(tx.amount) > 0) ? formatMoney(tx.amount) : '（無效）'],
      ['分類', (tx && tx.category) ? String(tx.category) : '（未有）'],
      ['付款方式', (tx && tx.method) ? String(tx.method) : '未填'],
      ['備註', (tx && tx.note) ? String(tx.note) : '無'],
      ['日期', isIsoDate(tx && tx.date) ? formatDateTime(tx.date, tx && tx.time) : '（無效）']
    ];
    body.className = 'confirm-add-details';
    body.innerHTML = rows.map(([k, v]) =>
      `<div class="confirm-add-row"><span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span></div>`
    ).join('');
    btn.disabled = !canConfirmAdd(tx);
  } else {
    if (title) title.textContent = `確認入帳（${list.length} 筆）`;
    body.className = 'confirm-add-details confirm-add-list';
    body.innerHTML = list.map((tx) => {
      let flag = '';
      if (!canConfirmAdd(tx)) flag = '<div class="invalid">資料不完整，會略過</div>';
      else if (hasExistingId(tx)) flag = '<div class="skip">已經入咗帳，會略過</div>';
      return `<div class="confirm-add-item"><div class="amt">${confirmRowHtml(tx)}</div>${flag}</div>`;
    }).join('');
    btn.disabled = validNew.length === 0;
  }
  document.getElementById('confirmAddModal').classList.add('show');
}

function confirmAddFromLink() {
  const list = pendingAddTxs || [];
  if (!list.length) return;

  if (list.length === 1) {
    const pendingAddTx = list[0];
    if (!canConfirmAdd(pendingAddTx)) return;
    if (hasExistingId(pendingAddTx)) {
      showToast('呢筆記錄已經入咗帳');
      cancelConfirmAdd();
      return;
    }
    const tx = sanitizeTx({
      ...pendingAddTx,
      source: pendingAddTx.source || 'assistant'
    }, newId());
    data.transactions.push(tx);
    saveData();
    pendingAddTxs = [];
    closeModal('confirmAddModal');
    clearAddHash();
    switchTab('home');
    showToast('已入帳');
    return;
  }

  let added = 0;
  let skipped = 0;
  let invalid = 0;
  list.forEach((raw) => {
    if (!canConfirmAdd(raw)) {
      invalid += 1;
      return;
    }
    if (hasExistingId(raw)) {
      skipped += 1;
      return;
    }
    const tx = sanitizeTx({
      ...raw,
      source: raw.source || 'assistant'
    }, newId());
    data.transactions.push(tx);
    added += 1;
  });
  if (added > 0) saveData();
  pendingAddTxs = [];
  closeModal('confirmAddModal');
  clearAddHash();
  switchTab('home');
  const parts = [];
  if (added) parts.push(`已入帳 ${added} 筆`);
  if (skipped) parts.push(`略過 ${skipped} 筆已存在`);
  if (invalid) parts.push(`略過 ${invalid} 筆無效`);
  showToast(parts.join('，') || '冇新記錄可以入帳');
}

function handleAddHash() {
  const hash = location.hash || '';
  if (!hash.startsWith('#add=')) return;
  const raw = hash.slice(5);
  if (!raw) {
    clearAddHash();
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(decodeURIComponent(raw));
  } catch (err) {
    clearAddHash();
    return;
  }
  if (Array.isArray(parsed)) {
    if (!parsed.length) {
      clearAddHash();
      return;
    }
    openConfirmAddSheet(parsed);
    return;
  }
  if (!parsed || typeof parsed !== 'object') {
    clearAddHash();
    return;
  }
  openConfirmAddSheet(parsed);
}

function importFromFile(file) {
  if (!file) return;
  const mode = pendingImportMode;
  const reader = new FileReader();
  reader.onload = () => {
    let parsed;
    try {
      parsed = JSON.parse(String(reader.result || ''));
    } catch (err) {
      alert('唔能夠讀取呢個備份檔，請確認係本 App 匯出嘅 JSON。');
      return;
    }
    if (!isValidBackup(parsed)) {
      alert('備份檔格式不正確。請使用本 App 匯出嘅 JSON（需包含 transactions 同 goals）。');
      return;
    }
    const txCount = parsed.transactions.length;
    const goalCount = parsed.goals.length;
    const billCount = Array.isArray(parsed.recurringBills) ? parsed.recurringBills.length : 0;
    const billBit = billCount ? `、${billCount} 個定期帳單` : '';
    if (mode === 'merge') {
      const ok = confirm(
        `即將合併備份入面未有嘅記錄（${txCount} 筆交易、${goalCount} 個目標${billBit}）。已有嘅記錄唔會改動。確定？`
      );
      if (!ok) return;
      const added = mergeIncoming(parsed);
      if (added > 0) saveData();
      showToast(added > 0 ? `已合併，新增了 ${added} 筆記錄` : '冇新記錄需要合併');
      return;
    }
    const ok = confirm(
      `即將匯入 ${txCount} 筆交易、${goalCount} 個目標${billBit}，並完全取代而家所有資料。此操作無法還原。確定要繼續？`
    );
    if (!ok) return;
    data = normalizeData(parsed);
    saveData();
    showToast('已匯入備份，現有資料已被取代');
  };
  reader.onerror = () => alert('讀取檔案失敗，請再試一次。');
  reader.readAsText(file);
}

function bindEvents() {
  document.getElementById('txType').addEventListener('change', (ev) => {
    populateCategories(ev.target.value);
    updateTxTypeHint(ev.target.value);
  });
  document.getElementById('saveTxBtn').addEventListener('click', saveTransaction);
  document.getElementById('txDeleteBtn').addEventListener('click', deleteTransaction);
  document.getElementById('saveGoalBtn').addEventListener('click', saveGoal);
  document.getElementById('goalDeleteBtn').addEventListener('click', deleteGoal);
  document.getElementById('goalAutoLink').addEventListener('change', syncGoalAutoUi);
  document.getElementById('goalAutoStart').addEventListener('change', () => {
    if (document.getElementById('goalAutoLink').checked) syncGoalAutoUi();
  });
  document.getElementById('saveBudgetBtn').addEventListener('click', saveBudget);
  document.getElementById('saveBillBtn').addEventListener('click', saveBill);
  document.getElementById('billDeleteBtn').addEventListener('click', deleteBill);
  document.getElementById('billType').addEventListener('change', (ev) => {
    populateBillCategories(ev.target.value);
  });
  document.getElementById('confirmBillBtn').addEventListener('click', confirmBillRecord);
  document.getElementById('cancelBillBtn').addEventListener('click', cancelConfirmBill);
  document.getElementById('exportJsonBtn').addEventListener('click', exportJson);
  document.getElementById('exportCsvBtn').addEventListener('click', exportCsv);
  document.getElementById('importMergeBtn').addEventListener('click', () => {
    pendingImportMode = 'merge';
    document.getElementById('importFile').click();
  });
  document.getElementById('importReplaceBtn').addEventListener('click', () => {
    pendingImportMode = 'replace';
    document.getElementById('importFile').click();
  });
  document.getElementById('importFile').addEventListener('change', (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    importFromFile(file);
  });
  document.getElementById('confirmAddBtn').addEventListener('click', confirmAddFromLink);
  document.getElementById('cancelAddBtn').addEventListener('click', cancelConfirmAdd);
  document.getElementById('syncBanner').addEventListener('click', () => {
    document.getElementById('syncBanner').hidden = true;
  });
  window.addEventListener('hashchange', handleAddHash);
  document.getElementById('viewMonth').addEventListener('change', onMonthSelectChange);
  document.getElementById('chartMonth').addEventListener('change', onMonthSelectChange);
  document.getElementById('homeMonthPrev').addEventListener('click', () => stepViewMonth(-1));
  document.getElementById('homeMonthNext').addEventListener('click', () => stepViewMonth(1));
  ['txSearch', 'filterMonth', 'filterType', 'filterCategory', 'filterMethod'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const evt = id === 'txSearch' ? 'input' : 'change';
    el.addEventListener(evt, (ev) => {
      if (id === 'filterMonth') onMonthSelectChange(ev);
      else renderTransactions();
    });
  });
  document.querySelectorAll('.modal').forEach((modal) => {
    modal.addEventListener('click', (ev) => {
      if (ev.target !== modal) return;
      if (modal.id === 'confirmAddModal') cancelConfirmAdd();
      else if (modal.id === 'confirmBillModal') cancelConfirmBill();
      else closeModal(modal.id);
    });
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

bindEvents();
populateCategories('expense');
populateMethods('txMethod', METHOD_NONE);
loadData();
registerServiceWorker();
startInboxSync();
if (window.LedgerDrive) {
  LedgerDrive.init({
    getData: () => data,
    applySyncedData: (next) => {
      data = next;
      saveData();
    },
    showToast,
    showSyncBanner
  });
  LedgerDrive.autoSync();
}
handleAddHash();
