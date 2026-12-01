/* Shared backup-merge and Drive-sync helpers for 記帳儲蓄.
 * Works in the browser (window.LedgerSync) and in Node tests (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LedgerSync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TX_TYPES = ['expense', 'income', 'transfer'];
  var PLACEHOLDER_RE = /^YOUR_GOOGLE_/;

  function isTxType(value) {
    return TX_TYPES.indexOf(value) !== -1;
  }

  function normalizeType(value) {
    return isTxType(value) ? value : 'expense';
  }

  function isIsoDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
  }

  function normalizeTime(value) {
    var s = String(value || '').trim();
    var m = s.match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return '';
    var hh = Number(m[1]);
    var mm = Number(m[2]);
    if (!isFinite(hh) || !isFinite(mm) || hh > 23 || mm > 59) return '';
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  function extractTimeFromNote(note) {
    var m = String(note || '').match(/[（(](\d{1,2}):(\d{2})[）)]/);
    if (!m) return '';
    return normalizeTime(m[1] + ':' + m[2]);
  }

  function findById(list, id) {
    if (!list) return undefined;
    var sid = String(id);
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === sid) return list[i];
    }
    return undefined;
  }

  function isValidBackup(obj) {
    return !!(obj && typeof obj === 'object' && Array.isArray(obj.transactions) && Array.isArray(obj.goals));
  }

  function isValidIncomingTx(tx) {
    if (!tx || typeof tx !== 'object') return false;
    if (tx.id === undefined || tx.id === null || String(tx.id) === '') return false;
    var amount = Number(tx.amount);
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
    var target = Number(goal.target);
    if (!isFinite(target) || target <= 0) return false;
    return true;
  }

  function isValidIncomingBill(bill) {
    if (!bill || typeof bill !== 'object') return false;
    if (bill.id === undefined || bill.id === null || String(bill.id) === '') return false;
    if (!bill.name || !String(bill.name).trim()) return false;
    var dueDay = Number(bill.dueDay);
    var hasDay = isFinite(dueDay) && dueDay >= 1 && dueDay <= 31;
    if (!hasDay && !isIsoDate(bill.nextDue)) return false;
    if (bill.type && !isTxType(bill.type)) return false;
    return true;
  }

  function sanitizeTx(tx, fallbackId) {
    var out = {
      id: (tx.id === undefined || tx.id === null || String(tx.id) === '') ? fallbackId : tx.id,
      type: normalizeType(tx.type),
      amount: Number(tx.amount),
      category: String(tx.category || '').trim(),
      note: String(tx.note || '').trim(),
      date: String(tx.date || '')
    };
    var time = normalizeTime(tx.time) || extractTimeFromNote(out.note);
    if (time) out.time = time;
    var method = String(tx.method || '').trim();
    if (method) out.method = method;
    if (tx.source) out.source = String(tx.source);
    return out;
  }

  function netSavingsFrom(transactions, startDate) {
    var income = 0;
    var expense = 0;
    var list = transactions || [];
    for (var i = 0; i < list.length; i++) {
      var tx = list[i];
      if (startDate && String(tx.date || '') < startDate) continue;
      var amt = Number(tx.amount) || 0;
      if (tx.type === 'income') income += amt;
      else if (tx.type === 'expense') expense += amt;
    }
    return income - expense;
  }

  function sanitizeGoal(goal, transactions) {
    var current = Number(goal.current);
    var out = {
      id: goal.id,
      name: String(goal.name || '').trim(),
      target: Number(goal.target),
      current: isFinite(current) && current >= 0 ? current : 0
    };
    if (goal.autoLink) {
      out.autoLink = true;
      if (isIsoDate(goal.autoStartDate)) out.autoStartDate = String(goal.autoStartDate);
      if (out.autoStartDate) out.current = netSavingsFrom(transactions, out.autoStartDate);
    }
    if (goal.source) out.source = String(goal.source);
    return out;
  }

  function sanitizeBill(bill) {
    if (!bill || typeof bill !== 'object') return null;
    var name = String(bill.name || '').trim();
    if (!name) return null;
    var dueDayRaw = Number(bill.dueDay);
    var dueDay = (isFinite(dueDayRaw) && dueDayRaw >= 1 && dueDayRaw <= 31) ? Math.round(dueDayRaw) : null;
    var nextDue = isIsoDate(bill.nextDue) ? String(bill.nextDue) : '';
    if (!dueDay && !nextDue) return null;
    var amountRaw = bill.amount;
    var amount = (amountRaw === null || amountRaw === undefined || String(amountRaw).trim() === '')
      ? null
      : Number(amountRaw);
    var out = {
      id: (bill.id === undefined || bill.id === null || String(bill.id) === '') ? undefined : bill.id,
      name: name,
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

  function emptyBudgets() {
    return { overall: null, categories: {} };
  }

  function cloneBudgets(budgets) {
    if (!budgets || typeof budgets !== 'object') return emptyBudgets();
    var overall = budgets.overall;
    var nextOverall = (overall === null || overall === undefined || overall === '')
      ? null
      : Number(overall);
    if (nextOverall !== null && !isFinite(nextOverall)) nextOverall = null;
    var cats = {};
    if (budgets.categories && typeof budgets.categories === 'object') {
      Object.keys(budgets.categories).forEach(function (key) {
        var val = Number(budgets.categories[key]);
        if (isFinite(val)) cats[key] = val;
      });
    }
    return { overall: nextOverall, categories: cats };
  }

  function isBudgetsEmpty(budgets) {
    if (!budgets || typeof budgets !== 'object') return true;
    var overall = budgets.overall;
    var hasOverall = overall !== null && overall !== undefined && overall !== '' && isFinite(Number(overall));
    if (hasOverall) return false;
    var cats = budgets.categories || {};
    return !Object.keys(cats).some(function (key) {
      return isFinite(Number(cats[key]));
    });
  }

  /** Local budgets win, unless local is empty and incoming has some. */
  function mergeBudgetsIfLocalEmpty(localBudgets, incomingBudgets) {
    var local = cloneBudgets(localBudgets);
    if (!isBudgetsEmpty(local)) return { budgets: local, adopted: false };
    if (!isBudgetsEmpty(incomingBudgets)) {
      return { budgets: cloneBudgets(incomingBudgets), adopted: true };
    }
    return { budgets: local, adopted: false };
  }

  /**
   * Import-merge rules: add records whose id is missing locally; never delete
   * local-only records; never overwrite an existing local transaction/goal/bill.
   * Budgets are left unchanged unless adoptBudgetsIfLocalEmpty is true.
   */
  function mergeLedger(localData, incoming, options) {
    var opts = options || {};
    var local = localData && typeof localData === 'object' ? localData : {};
    var txs = Array.isArray(local.transactions) ? local.transactions.slice() : [];
    var goals = Array.isArray(local.goals) ? local.goals.slice() : [];
    var bills = Array.isArray(local.recurringBills) ? local.recurringBills.slice() : [];
    var budgetResult = { budgets: cloneBudgets(local.budgets), adopted: false };
    var added = 0;

    var incomingTxs = Array.isArray(incoming && incoming.transactions) ? incoming.transactions : [];
    incomingTxs.forEach(function (tx) {
      if (!isValidIncomingTx(tx)) return;
      if (findById(txs, tx.id)) return;
      txs.push(sanitizeTx(tx));
      added += 1;
    });

    var incomingGoals = Array.isArray(incoming && incoming.goals) ? incoming.goals : [];
    incomingGoals.forEach(function (goal) {
      if (!isValidIncomingGoal(goal)) return;
      if (findById(goals, goal.id)) return;
      goals.push(sanitizeGoal(goal, txs));
      added += 1;
    });

    var incomingBills = Array.isArray(incoming && incoming.recurringBills) ? incoming.recurringBills : [];
    incomingBills.forEach(function (bill) {
      if (!isValidIncomingBill(bill)) return;
      if (findById(bills, bill.id)) return;
      var row = sanitizeBill(bill);
      if (!row) return;
      if (!row.id) row.id = bill.id;
      bills.push(row);
      added += 1;
    });

    if (opts.adoptBudgetsIfLocalEmpty) {
      budgetResult = mergeBudgetsIfLocalEmpty(local.budgets, incoming && incoming.budgets);
    }

    return {
      data: {
        transactions: txs,
        goals: goals,
        budgets: budgetResult.budgets,
        recurringBills: bills
      },
      added: added,
      budgetsAdopted: !!budgetResult.adopted
    };
  }

  function buildBackupPayload(data) {
    var src = data && typeof data === 'object' ? data : {};
    return {
      transactions: Array.isArray(src.transactions) ? src.transactions : [],
      goals: Array.isArray(src.goals) ? src.goals : [],
      budgets: cloneBudgets(src.budgets),
      recurringBills: Array.isArray(src.recurringBills) ? src.recurringBills : []
    };
  }

  function isPlaceholderValue(value) {
    return !value || PLACEHOLDER_RE.test(String(value).trim());
  }

  function isDriveConfigured(config) {
    return !!(config && !isPlaceholderValue(config.clientId));
  }

  function isDrivePickerConfigured(config) {
    return isDriveConfigured(config) &&
      !isPlaceholderValue(config.appId) &&
      !isPlaceholderValue(config.apiKey);
  }

  /**
   * Two-way sync with a Drive-like adapter: download, merge into local, upload
   * the union back to the same file. Does not change sharing.
   */
  async function syncLedgerWithAdapter(localData, adapter, options) {
    var opts = options || {};
    var adopt = opts.adoptBudgetsIfLocalEmpty !== false;
    var local = localData && typeof localData === 'object' ? localData : { transactions: [], goals: [] };
    var remote;
    try {
      remote = await adapter.download();
    } catch (err) {
      var downCode = err && err.code;
      return {
        ok: false,
        error: downCode || 'network',
        stage: 'download',
        message: err && err.message,
        data: local,
        added: 0,
        uploaded: false,
        budgetsAdopted: false
      };
    }
    if (remote === null || remote === undefined || remote === '') {
      remote = { transactions: [], goals: [] };
    }
    if (typeof remote === 'string') {
      try {
        remote = JSON.parse(remote);
      } catch (err) {
        return {
          ok: false,
          error: 'invalid',
          stage: 'download',
          data: local,
          added: 0,
          uploaded: false,
          budgetsAdopted: false
        };
      }
    }
    if (!isValidBackup(remote)) {
      return {
        ok: false,
        error: 'invalid',
        stage: 'download',
        data: local,
        added: 0,
        uploaded: false,
        budgetsAdopted: false
      };
    }
    var merged = mergeLedger(local, remote, { adoptBudgetsIfLocalEmpty: adopt });
    var payload = buildBackupPayload(merged.data);
    try {
      await adapter.upload(payload);
    } catch (err) {
      var upCode = err && err.code;
      return {
        ok: false,
        error: upCode || 'network',
        stage: 'upload',
        message: err && err.message,
        data: merged.data,
        added: merged.added,
        uploaded: false,
        budgetsAdopted: merged.budgetsAdopted,
        payload: payload
      };
    }
    return {
      ok: true,
      added: merged.added,
      data: merged.data,
      uploaded: true,
      budgetsAdopted: merged.budgetsAdopted,
      payload: payload
    };
  }

  return {
    TX_TYPES: TX_TYPES,
    isTxType: isTxType,
    normalizeType: normalizeType,
    isIsoDate: isIsoDate,
    normalizeTime: normalizeTime,
    extractTimeFromNote: extractTimeFromNote,
    findById: findById,
    isValidBackup: isValidBackup,
    isValidIncomingTx: isValidIncomingTx,
    isValidIncomingGoal: isValidIncomingGoal,
    isValidIncomingBill: isValidIncomingBill,
    sanitizeTx: sanitizeTx,
    sanitizeGoal: sanitizeGoal,
    sanitizeBill: sanitizeBill,
    isBudgetsEmpty: isBudgetsEmpty,
    mergeBudgetsIfLocalEmpty: mergeBudgetsIfLocalEmpty,
    mergeLedger: mergeLedger,
    buildBackupPayload: buildBackupPayload,
    isPlaceholderValue: isPlaceholderValue,
    isDriveConfigured: isDriveConfigured,
    isDrivePickerConfigured: isDrivePickerConfigured,
    syncLedgerWithAdapter: syncLedgerWithAdapter
  };
});
