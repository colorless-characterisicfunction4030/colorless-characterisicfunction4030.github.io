const STORAGE_KEY = 'financeApp_v1';

const EXPENSE_CATS = ['飲食', '交通', '購物', '娛樂', '帳單', '醫療', '其他'];
const INCOME_CATS = ['薪金', '兼職', '其他收入'];
const TRANSFER_CATS = ['現金（櫃員機攞現）', '八達通', '還卡', '戶口轉帳'];
const ALL_CATS = [...EXPENSE_CATS, ...INCOME_CATS, ...TRANSFER_CATS];
const TX_TYPES = ['expense', 'income', 'transfer'];

let data = emptyData();
let editingTxId = null;
let editingGoalId = null;
let lastOverKeys = new Set();
let notifyReady = false;

function emptyData() {
  return {
    transactions: [],
    goals: [],
    budgets: { overall: null, categories: {} }
  };
}

function normalizeData(raw) {
  const next = emptyData();
  if (!raw || typeof raw !== 'object') return next;
  if (Array.isArray(raw.transactions)) next.transactions = raw.transactions;
  if (Array.isArray(raw.goals)) next.goals = raw.goals;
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
  return next;
}

function loadData() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      data = normalizeData(JSON.parse(saved));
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

function renderAll() {
  ensureFilterOptions();
  renderTransactions();
  renderGoals();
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
    if (monthKeyFromDateStr(tx.date) !== monthKey) return;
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

function renderSummary() {
  const { expense, income, net } = monthTotals(currentMonthKey());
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
  if (overall !== null && isFinite(overall) && expense > overall) {
    issues.push({
      key: 'overall:' + monthKey,
      text: `本月支出已超過總預算，超出 ${formatMoney(expense - overall)}（預算 ${formatMoney(overall)}，已用 ${formatMoney(expense)}）。`
    });
  }
  Object.keys(data.budgets.categories || {}).forEach((cat) => {
    const budget = Number(data.budgets.categories[cat]);
    if (!isFinite(budget)) return;
    const spent = byCategory[cat] || 0;
    if (spent > budget) {
      issues.push({
        key: 'cat:' + monthKey + ':' + cat,
        text: `${cat}已超過預算，超出 ${formatMoney(spent - budget)}（預算 ${formatMoney(budget)}，已用 ${formatMoney(spent)}）。`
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
  const monthKey = currentMonthKey();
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
  let html = '';
  if (overall !== null && isFinite(overall)) {
    html += budgetProgressHtml('本月總預算', expense, overall);
  }
  catKeys.forEach((cat) => {
    html += budgetProgressHtml(cat, byCategory[cat] || 0, Number(catBudgets[cat]));
  });
  panel.innerHTML = html;
  panel.hidden = !html;
}

function ensureFilterOptions() {
  const monthSel = document.getElementById('filterMonth');
  const catSel = document.getElementById('filterCategory');
  const prevMonth = monthSel.value;
  const prevCat = catSel.value;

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
  const months = Array.from(keys).sort().reverse();
  monthSel.innerHTML = '<option value="all">全部月份</option>' +
    months.map((key) => `<option value="${key}">${formatMonthKey(key)}</option>`).join('');
  if (prevMonth && [...monthSel.options].some((o) => o.value === prevMonth)) {
    monthSel.value = prevMonth;
  } else {
    monthSel.value = currentMonthKey();
  }

  const cats = new Set(ALL_CATS);
  data.transactions.forEach((tx) => { if (tx.category) cats.add(tx.category); });
  catSel.innerHTML = '<option value="all">全部分類</option>' +
    Array.from(cats).map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (prevCat && [...catSel.options].some((o) => o.value === prevCat)) {
    catSel.value = prevCat;
  } else {
    catSel.value = 'all';
  }
}

function getFilteredTransactions() {
  const q = (document.getElementById('txSearch').value || '').trim().toLowerCase();
  const month = document.getElementById('filterMonth').value || 'all';
  const type = document.getElementById('filterType').value || 'all';
  const cat = document.getElementById('filterCategory').value || 'all';
  return data.transactions.filter((tx) => {
    if (month !== 'all' && monthKeyFromDateStr(tx.date) !== month) return false;
    if (type !== 'all' && tx.type !== type) return false;
    if (cat !== 'all' && tx.category !== cat) return false;
    if (q) {
      const note = String(tx.note || '').toLowerCase();
      const category = String(tx.category || '').toLowerCase();
      if (!note.includes(q) && !category.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => {
    const dd = String(b.date || '').localeCompare(String(a.date || ''));
    if (dd) return dd;
    return String(b.id).localeCompare(String(a.id), undefined, { numeric: true });
  });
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
  list.innerHTML = recent.map((tx) => `
    <button type="button" class="tx-item" data-id="${escapeHtml(tx.id)}" aria-label="編輯交易：${escapeHtml(tx.category)}">
      <div class="tx-info">
        <div class="cat">${escapeHtml(tx.category)}${tx.source === 'assistant' ? '<span class="source-tag">助手</span>' : ''}</div>
        <div class="note">${escapeHtml(tx.note || '無備註')} · ${escapeHtml(formatDate(tx.date))}</div>
      </div>
      <div class="amount ${typeClass(tx.type)}">${signedMoney(tx.amount, tx.type)} <span class="note" style="font-weight:normal;font-size:0.75rem">${typeLabel(tx.type)}</span></div>
    </button>
  `).join('');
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
    const current = Number(g.current) || 0;
    const pct = target > 0 ? Math.min(100, (current / target) * 100) : 0;
    const reached = target > 0 && current >= target;
    return `
      <button type="button" class="goal-item" data-id="${escapeHtml(g.id)}" aria-label="編輯目標：${escapeHtml(g.name)}">
        <div style="flex:1">
          <div>${escapeHtml(g.name)}${reached ? ' · 已達標' : ''}</div>
          <div style="font-size:0.85rem;opacity:0.7">${formatMoney(current)} / ${formatMoney(target)}</div>
          <div class="progress-bar"><div class="progress-fill ${reached ? '' : ''}" style="width:${pct}%"></div></div>
        </div>
      </button>
    `;
  }).join('');
  list.querySelectorAll('.goal-item').forEach((el) => {
    el.addEventListener('click', () => openEditGoal(el.dataset.id));
  });
}

function renderCharts() {
  renderCategoryChart();
  renderTrendChart();
}

function renderCategoryChart() {
  const el = document.getElementById('catChart');
  const { byCategory } = monthTotals(currentMonthKey());
  const rows = Object.keys(byCategory)
    .map((cat) => ({ cat, amount: byCategory[cat] }))
    .filter((row) => row.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  if (!rows.length) {
    el.innerHTML = '<div class="empty">今個月未有支出紀錄</div>';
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
  const months = [];
  let cursor = currentMonthKey();
  for (let i = 0; i < 6; i++) {
    months.unshift(cursor);
    cursor = shiftMonth(cursor, -1);
  }
  const series = months.map((key) => {
    const t = monthTotals(key);
    return { key, income: t.income, expense: t.expense };
  });
  const max = Math.max(0, ...series.flatMap((s) => [s.income, s.expense]));
  const nowY = new Date().getFullYear();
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

function populateCategories(type, selected, keepUnknown = false) {
  const select = document.getElementById('txCategory');
  const base = categoriesForType(normalizeType(type));
  const list = (keepUnknown && selected && !base.includes(selected)) ? [selected, ...base] : [...base];
  const chosen = list.includes(selected) ? selected : list[0];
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
  if (tab === 'more') renderBudgetForm();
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
  populateCategories('expense');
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
  populateCategories(typ, tx.category, true);
  updateTxTypeHint(typ);
  document.getElementById('addModal').classList.add('show');
}

function openGoalModal() {
  editingGoalId = null;
  document.getElementById('goalModalTitle').textContent = '新增儲蓄目標';
  document.getElementById('goalDeleteBtn').hidden = true;
  document.getElementById('goalName').value = '';
  document.getElementById('goalTarget').value = '';
  document.getElementById('goalCurrent').value = '0';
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
  document.getElementById('goalCurrent').value = goal.current;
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
  } else {
    data.transactions.push({ id: newId(), ...payload });
  }
  saveData();
  closeModal('addModal');
  document.getElementById('txAmount').value = '';
  document.getElementById('txNote').value = '';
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
  const currentRaw = document.getElementById('goalCurrent').value;
  const current = String(currentRaw).trim() === '' ? 0 : parseAmount(currentRaw);
  if (!name || !isFinite(target) || target <= 0) {
    alert('請填寫目標名稱同有效目標金額');
    return;
  }
  if (!isFinite(current) || current < 0) {
    alert('請輸入有效嘅已儲金額（不可少於 0）');
    return;
  }
  if (editingGoalId !== null) {
    const goal = findById(data.goals, editingGoalId);
    if (!goal) return;
    goal.name = name;
    goal.target = target;
    goal.current = current;
  } else {
    data.goals.push({ id: newId(), name, target, current });
  }
  saveData();
  closeModal('goalModal');
  document.getElementById('goalName').value = '';
  document.getElementById('goalTarget').value = '';
  document.getElementById('goalCurrent').value = '0';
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
  const header = ['日期', '類型', '分類', '金額', '備註'];
  const rows = [...data.transactions]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((tx) => [
      tx.date,
      typeLabel(tx.type),
      tx.category,
      Number(tx.amount).toFixed(2),
      tx.note || ''
    ].map(csvCell).join(','));
  const csv = '\uFEFF' + header.join(',') + '\n' + rows.join('\n');
  downloadFile(`記帳儲蓄-交易-${todayStamp()}.csv`, 'text/csv;charset=utf-8', csv);
  showToast('已匯出交易 CSV');
}

function isValidBackup(obj) {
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
  if (goal.source) out.source = String(goal.source);
  return out;
}

/** Add items whose ids are not already local. Never overwrite or delete local records. */
function mergeIncoming(incoming) {
  const txs = Array.isArray(incoming && incoming.transactions) ? incoming.transactions : [];
  const goals = Array.isArray(incoming && incoming.goals) ? incoming.goals : [];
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
  return added;
}

function showSyncBanner(message) {
  const el = document.getElementById('syncBanner');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(showSyncBanner._timer);
  showSyncBanner._timer = setTimeout(() => {
    el.hidden = true;
  }, 5000);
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
let pendingAddTx = null;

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
  pendingAddTx = null;
  closeModal('confirmAddModal');
  clearAddHash();
}

function openConfirmAddSheet(tx) {
  pendingAddTx = tx;
  const body = document.getElementById('confirmAddBody');
  const rows = [
    ['類型', (tx && isTxType(tx.type)) ? typeLabel(tx.type) : '（無效）'],
    ['金額', (isFinite(Number(tx && tx.amount)) && Number(tx.amount) > 0) ? formatMoney(tx.amount) : '（無效）'],
    ['分類', (tx && tx.category) ? String(tx.category) : '（未有）'],
    ['備註', (tx && tx.note) ? String(tx.note) : '無'],
    ['日期', isIsoDate(tx && tx.date) ? formatDate(tx.date) : '（無效）']
  ];
  body.innerHTML = rows.map(([k, v]) =>
    `<div class="confirm-add-row"><span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span></div>`
  ).join('');
  const btn = document.getElementById('confirmAddBtn');
  btn.disabled = !canConfirmAdd(tx);
  document.getElementById('confirmAddModal').classList.add('show');
}

function confirmAddFromLink() {
  if (!pendingAddTx || !canConfirmAdd(pendingAddTx)) return;
  const rawId = pendingAddTx.id;
  const hasId = !(rawId === undefined || rawId === null || String(rawId) === '');
  if (hasId && findById(data.transactions, rawId)) {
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
  pendingAddTx = null;
  closeModal('confirmAddModal');
  clearAddHash();
  switchTab('home');
  showToast('已入帳');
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
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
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
    if (mode === 'merge') {
      const ok = confirm(
        `即將合併備份入面未有嘅記錄（${txCount} 筆交易、${goalCount} 個目標）。已有嘅記錄唔會改動。確定？`
      );
      if (!ok) return;
      const added = mergeIncoming(parsed);
      if (added > 0) saveData();
      showToast(added > 0 ? `已合併，新增了 ${added} 筆記錄` : '冇新記錄需要合併');
      return;
    }
    const ok = confirm(
      `即將匯入 ${txCount} 筆交易、${goalCount} 個目標，並完全取代而家所有資料。此操作無法還原。確定要繼續？`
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
  document.getElementById('saveBudgetBtn').addEventListener('click', saveBudget);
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
  ['txSearch', 'filterMonth', 'filterType', 'filterCategory'].forEach((id) => {
    const el = document.getElementById(id);
    const evt = id === 'txSearch' ? 'input' : 'change';
    el.addEventListener(evt, renderTransactions);
  });
  document.querySelectorAll('.modal').forEach((modal) => {
    modal.addEventListener('click', (ev) => {
      if (ev.target !== modal) return;
      if (modal.id === 'confirmAddModal') cancelConfirmAdd();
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
loadData();
registerServiceWorker();
startInboxSync();
handleAddHash();
