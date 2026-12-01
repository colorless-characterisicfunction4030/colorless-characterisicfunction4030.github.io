import puppeteer from 'puppeteer-core';
import fs from 'fs';
import path from 'path';
import assert from 'assert';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173';
const DOWNLOAD_DIR = '/tmp/ledger-smoke/downloads';
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
});


async function setInput(page, selector, value) {
  await page.waitForSelector(selector);
  await page.$eval(selector, (el, v) => {
    el.focus();
    el.value = '';
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function tap(page, selector) {
  await page.waitForSelector(selector);
  await page.$eval(selector, (el) => {
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    el.click();
  });
}

const errors = [];
function check(cond, msg) {
  if (!cond) {
    errors.push(msg);
    console.error('FAIL:', msg);
  } else {
    console.log('OK:', msg);
  }
}

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  const client = await page.createCDPSession();
  await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });

  page.on('dialog', async (dialog) => {
    await dialog.accept();
  });

  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
  const title = await page.title();
  check(title === '記帳儲蓄', `title is 記帳儲蓄 (got ${title})`);

  const lang = await page.evaluate(() => document.documentElement.lang);
  check(lang === 'zh-HK', `lang=zh-HK (got ${lang})`);

  // Manifest and SW files exist
  const manifest = await (await page.evaluate(async () => {
    const r = await fetch('manifest.json');
    return { status: r.status, json: await r.json() };
  }));
  check(manifest.status === 200, 'manifest.json 200');
  check(manifest.json.name === '記帳儲蓄', 'manifest name');
  check(manifest.json.theme_color === '#3e6d59', 'manifest theme-color');

  const swStatus = await page.evaluate(async () => (await fetch('sw.js')).status);
  check(swStatus === 200, 'sw.js 200');
  const swText = await page.evaluate(async () => await (await fetch('sw.js')).text());
  check(swText.includes("CACHE_NAME = 'ledger-pwa-v5'"), 'service worker cache is ledger-pwa-v5');
  check(swText.includes('isGoogleRequest'), 'service worker bypasses Google auth/API/picker requests');
  check(!swText.includes('accounts.google.com') || swText.includes('isGoogleRequest'), 'Google script URLs are not precached as app assets');
  const assetsBlock = swText.slice(swText.indexOf('const ASSETS'), swText.indexOf('function isInboxRequest'));
  check(!assetsBlock.includes('accounts.google.com') && !assetsBlock.includes('googleapis.com') && !assetsBlock.includes('apis.google.com'), 'ASSETS list does not include Google URLs');

  const extra = await page.evaluate(async () => {
    const files = ['drive-config.js', 'sync-helpers.js', 'drive-sync.js'];
    const out = {};
    for (const f of files) {
      const r = await fetch(f);
      out[f] = r.status;
    }
    return out;
  });
  check(extra['drive-config.js'] === 200 && extra['sync-helpers.js'] === 200 && extra['drive-sync.js'] === 200, `drive scripts 200 (got ${JSON.stringify(extra)})`);


  // Service worker registration (may take a moment)
  const swReady = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'no-api';
    const reg = await navigator.serviceWorker.ready;
    return !!(reg && (reg.active || reg.installing || reg.waiting));
  });
  check(swReady === true, `service worker ready (got ${swReady})`);

  // Empty states
  const emptyTx = await page.$eval('#txList', el => el.textContent);
  check(emptyTx.includes('暫無交易紀錄'), 'empty transaction state');

  await page.click('nav button[data-tab="more"]');
  await page.waitForSelector('#more.tab.active');
  const driveUi = await page.evaluate(() => {
    const connect = document.getElementById('driveConnectBtn');
    const sync = document.getElementById('driveSyncBtn');
    const disconnect = document.getElementById('driveDisconnectBtn');
    const status = document.getElementById('driveStatus');
    const hint = document.querySelector('#more .section-subhead');
    const moreText = document.getElementById('more').innerText;
    return {
      heading: hint && hint.textContent,
      connect: connect && connect.textContent.trim(),
      connectHidden: connect && connect.hidden,
      connectDisabled: connect && connect.disabled,
      syncHidden: sync && sync.hidden,
      disconnectHidden: disconnect && disconnect.hidden,
      status: status && status.textContent,
      mentionsPrivate: moreText.includes('只會存取你揀嘅嗰一個檔') && moreText.includes('唔會將帳本公開'),
      syncLabel: sync && sync.textContent.trim(),
      disconnectLabel: disconnect && disconnect.textContent.trim()
    };
  });
  check(driveUi.heading === 'Google Drive 私人帳本', `drive heading (got ${JSON.stringify(driveUi.heading)})`);
  check(driveUi.connect === '連接 Google Drive 私人帳本', `connect label (got ${driveUi.connect})`);
  check(driveUi.syncLabel === '立即同步' && driveUi.disconnectLabel === '解除連接', `sync/disconnect labels (got ${driveUi.syncLabel}/${driveUi.disconnectLabel})`);
  check(driveUi.mentionsPrivate, 'Drive UI explains private file access and no public sharing');
  check(driveUi.connectDisabled && !driveUi.connectHidden, `placeholder config disables connect (got ${JSON.stringify(driveUi)})`);
  check(driveUi.syncHidden && driveUi.disconnectHidden, 'sync/disconnect hidden when not connected');
  await page.click('nav button[data-tab="home"]');
  await page.waitForSelector('#home.tab.active');


  // --- Add expense ---
  await page.click('nav button:nth-of-type(2)'); // 記帳
  await page.waitForSelector('#addModal.show');
  const modalTitle = await page.$eval('#txModalTitle', el => el.textContent);
  check(modalTitle === '新增交易', 'add modal title');

  // Categories should be expense-only
  const expenseCats = await page.$$eval('#txCategory option', opts => opts.map(o => o.value));
  check(expenseCats.includes('飲食') && !expenseCats.includes('薪金'), `expense categories: ${expenseCats.join(',')}`);

  await page.select('#txType', 'income');
  const incomeCats = await page.$$eval('#txCategory option', opts => opts.map(o => o.value));
  check(incomeCats.includes('薪金') && !incomeCats.includes('飲食'), `income categories: ${incomeCats.join(',')}`);

  await page.select('#txType', 'expense');
  await page.select('#txCategory', '飲食');
  await setInput(page, '#txAmount', '88.5');
  await setInput(page, '#txNote', '茶餐廳午餐');
  // date is already today
  await tap(page, '#saveTxBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('茶餐廳午餐'));

  const homeExpense = await page.$eval('#monthExpense', el => el.textContent);
  check(homeExpense.includes('88.50'), `dashboard expense shows $88.50 (got ${homeExpense})`);
  const txText = await page.$eval('#txList', el => el.textContent);
  check(txText.includes('飲食') && txText.includes('茶餐廳午餐') && txText.includes('支出'), 'transaction appears on home list');

  // --- Edit transaction ---
  await page.click('.tx-item');
  await page.waitForSelector('#addModal.show');
  const editTitle = await page.$eval('#txModalTitle', el => el.textContent);
  check(editTitle === '編輯交易', 'edit modal title');
  await setInput(page, '#txAmount', '120');
  await tap(page, '#saveTxBtn');
  await page.waitForFunction(() => document.getElementById('addModal').classList.contains('show') === false);
  await page.waitForFunction(() => document.getElementById('monthExpense').textContent.includes('120.00'));
  const afterEdit = await page.$eval('#monthExpense', el => el.textContent);
  check(afterEdit.includes('120.00'), `edited amount $120.00 (got ${afterEdit})`);

  // --- Add income ---
  await page.click('nav button:nth-of-type(2)');
  await page.waitForSelector('#addModal.show');
  await page.select('#txType', 'income');
  await page.select('#txCategory', '薪金');
  await setInput(page, '#txAmount', '20000');
  await setInput(page, '#txNote', '十二月糧');
  await tap(page, '#saveTxBtn');
  await page.waitForFunction(() => document.getElementById('monthIncome').textContent.includes('20,000.00'));
  const incomeText = await page.$eval('#monthIncome', el => el.textContent);
  check(incomeText.includes('20,000.00'), `income $20,000.00 (got ${incomeText})`);
  const netBeforeTransfer = await page.$eval('#monthNet', el => el.textContent);

  // --- Add transfer (must not change income/expense/net/budgets) ---
  await page.click('nav button:nth-of-type(2)');
  await page.waitForSelector('#addModal.show');
  const typeOptions = await page.$$eval('#txType option', opts => opts.map(o => o.value));
  check(typeOptions.includes('transfer'), `tx type includes transfer (got ${typeOptions.join(',')})`);
  await page.select('#txType', 'transfer');
  const transferCats = await page.$$eval('#txCategory option', opts => opts.map(o => o.value));
  check(
    transferCats.includes('現金（櫃員機攞現）') && transferCats.includes('八達通') && transferCats.includes('還卡') && transferCats.includes('戶口轉帳')
      && !transferCats.includes('飲食') && !transferCats.includes('薪金'),
    `transfer categories: ${transferCats.join(',')}`
  );
  const hintHidden = await page.$eval('#txTypeHint', el => el.hidden);
  check(hintHidden === false, 'transfer hint visible when type is transfer');
  await page.select('#txCategory', '現金（櫃員機攞現）');
  await setInput(page, '#txAmount', '3000');
  await setInput(page, '#txNote', '櫃員機攞現');
  await tap(page, '#saveTxBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('櫃員機攞現'));

  const expenseAfterTf = await page.$eval('#monthExpense', el => el.textContent);
  const incomeAfterTf = await page.$eval('#monthIncome', el => el.textContent);
  const netAfterTf = await page.$eval('#monthNet', el => el.textContent);
  check(expenseAfterTf.includes('120.00'), `transfer does not change expense (got ${expenseAfterTf})`);
  check(incomeAfterTf.includes('20,000.00'), `transfer does not change income (got ${incomeAfterTf})`);
  check(netAfterTf === netBeforeTransfer, `transfer does not change net (before ${netBeforeTransfer}, after ${netAfterTf})`);
  const listAfterTf = await page.$eval('#txList', el => el.textContent);
  check(listAfterTf.includes('轉帳') && listAfterTf.includes('3,000.00') && listAfterTf.includes('現金（櫃員機攞現）'), `transfer appears in list (got ${listAfterTf.replace(/\s+/g, ' ')})`);
  const transferHasExpenseClass = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.tx-item')];
    const row = items.find((el) => el.textContent.includes('櫃員機攞現'));
    const amt = row && row.querySelector('.amount');
    return !!(amt && amt.classList.contains('transfer') && !amt.classList.contains('expense') && !amt.classList.contains('income'));
  });
  check(transferHasExpenseClass, 'transfer amount uses transfer class, not expense/income');

  // --- Budget ---
  await page.click('nav button[data-tab="more"]');
  await page.waitForSelector('#more.tab.active');
  await setInput(page, '#budgetOverall', '100'); // overall 100, already spent 120 -> overspend
  await setInput(page, '#budget-cat-飲食', '50');
  await tap(page, '#saveBudgetBtn');
  await page.waitForFunction(() => document.getElementById('toast')?.classList.contains('show'));

  await page.click('nav button[data-tab="home"]');
  await page.waitForSelector('#home.tab.active');
  const banner = await page.$eval('#budgetBanner', el => el.innerText);
  check(banner.includes('超過總預算') || banner.includes('已超過'), `overspend banner (got ${banner})`);
  const budgetPanel = await page.$eval('#budgetPanel', el => el.innerText);
  check(budgetPanel.includes('已超支') && budgetPanel.includes('飲食'), `budget panel overspend text (got ${budgetPanel})`);

  // --- Goal ---
  await page.click('nav button[data-tab="goals"]');
  await page.waitForSelector('#goals.tab.active');
  const emptyGoal = await page.$eval('#goalList', el => el.textContent);
  check(emptyGoal.includes('暫無儲蓄目標'), 'empty goals state');
  await page.click('#goals .btn');
  await page.waitForSelector('#goalModal.show');
  await setInput(page, '#goalName', '旅行基金');
  await setInput(page, '#goalTarget', '15000');
  await setInput(page, '#goalCurrent', '3000');
  await tap(page, '#saveGoalBtn');
  await page.waitForFunction(() => document.getElementById('goalList').textContent.includes('旅行基金'));
  const goalText = await page.$eval('#goalList', el => el.innerText);
  check(goalText.includes('旅行基金') && goalText.includes('3,000.00') && goalText.includes('15,000.00'), `goal listed (got ${goalText})`);

  // Edit goal
  await page.click('.goal-item');
  await page.waitForSelector('#goalModal.show');
  const goalEditTitle = await page.$eval('#goalModalTitle', el => el.textContent);
  check(goalEditTitle === '編輯儲蓄目標', 'edit goal title');
  await setInput(page, '#goalCurrent', '4200');
  await tap(page, '#saveGoalBtn');
  await page.waitForFunction(() => document.getElementById('goalList').textContent.includes('4,200.00'));

  // --- Charts ---
  await page.click('nav button[data-tab="charts"]');
  await page.waitForSelector('#charts.tab.active');
  const catChart = await page.$eval('#catChart', el => el.innerText);
  check(catChart.includes('飲食') && catChart.includes('120.00') && !catChart.includes('3,000.00') && !catChart.includes('現金'), `category chart ignores transfers (got ${catChart})`);
  const trendChart = await page.$eval('#trendChart', el => el.innerText);
  check(trendChart.includes('收入') && trendChart.includes('支出'), `trend chart legend (got ${trendChart})`);

  // --- Search / filter ---
  await page.click('nav button[data-tab="home"]');
  await page.waitForSelector('#home.tab.active');
  await page.type('#txSearch', '茶餐廳');
  await page.waitForFunction(() => {
    const t = document.getElementById('txList').textContent;
    return t.includes('茶餐廳午餐') && !t.includes('十二月糧');
  });
  await setInput(page, '#txSearch', '');
  await page.select('#filterType', 'income');
  await page.waitForFunction(() => {
    const t = document.getElementById('txList').textContent;
    return t.includes('十二月糧') && !t.includes('茶餐廳午餐');
  });
  await page.select('#filterType', 'transfer');
  await page.waitForFunction(() => {
    const t = document.getElementById('txList').textContent;
    return t.includes('櫃員機攞現') && !t.includes('茶餐廳午餐') && !t.includes('十二月糧');
  });
  const transferFilterOpts = await page.$$eval('#filterType option', opts => opts.map(o => o.value));
  check(transferFilterOpts.includes('transfer'), 'filter includes 轉帳');
  await page.select('#filterType', 'all');

  // --- Export JSON ---
  await page.click('nav button[data-tab="more"]');
  await page.waitForSelector('#more.tab.active');
  const exportShape = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    return {
      n: obj.transactions.length,
      hasTf: obj.transactions.some((tx) => tx.type === 'transfer' && tx.category === '現金（櫃員機攞現）' && Number(tx.amount) === 3000),
      goals: obj.goals.length,
      overall: obj.budgets && obj.budgets.overall
    };
  });
  check(exportShape.n === 3 && exportShape.hasTf && exportShape.goals === 1 && exportShape.overall === 100, `stored backup shape round-trips transfer (got ${JSON.stringify(exportShape)})`);
  for (const f of fs.readdirSync(DOWNLOAD_DIR)) {
    fs.unlinkSync(path.join(DOWNLOAD_DIR, f));
  }
  const beforeFiles = new Set(fs.readdirSync(DOWNLOAD_DIR));
  await tap(page, '#exportJsonBtn');
  let downloaded = null;
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 200));
    const now = fs.readdirSync(DOWNLOAD_DIR).filter(f => !beforeFiles.has(f) && !f.endsWith('.crdownload'));
    if (now.length) { downloaded = now[0]; break; }
  }
  check(!!downloaded, `JSON export downloaded (got ${downloaded})`);
  let exportPayload = null;
  if (downloaded) {
    const raw = fs.readFileSync(path.join(DOWNLOAD_DIR, downloaded), 'utf8');
    exportPayload = JSON.parse(raw);
    check(Array.isArray(exportPayload.transactions) && exportPayload.transactions.length === 3, 'export has 3 transactions');
    check(exportPayload.transactions.some((tx) => tx.type === 'transfer' && tx.category === '現金（櫃員機攞現）' && Number(tx.amount) === 3000), 'export round-trips type transfer');
    check(Array.isArray(exportPayload.goals) && exportPayload.goals.length === 1, 'export has 1 goal');
    check(exportPayload.budgets && exportPayload.budgets.overall === 100, 'export includes budgets');
  }

  // --- Persistence after reload ---
  await page.reload({ waitUntil: 'networkidle0' });
  const afterReloadExpense = await page.$eval('#monthExpense', el => el.textContent);
  check(afterReloadExpense.includes('120.00'), `persisted expense after reload (got ${afterReloadExpense})`);
  const afterReloadIncome = await page.$eval('#monthIncome', el => el.textContent);
  check(afterReloadIncome.includes('20,000.00'), `persisted income after reload (got ${afterReloadIncome})`);
  const afterReloadList = await page.$eval('#txList', el => el.textContent);
  check(afterReloadList.includes('櫃員機攞現') && afterReloadList.includes('轉帳'), `persisted transfer after reload (got ${afterReloadList.replace(/\s+/g, ' ')})`);
  await page.click('nav button[data-tab="goals"]');
  await page.waitForSelector('#goals.tab.active');
  const afterReloadGoal = await page.$eval('#goalList', el => el.innerText);
  check(afterReloadGoal.includes('旅行基金') && afterReloadGoal.includes('4,200.00'), `persisted goal after reload (got ${afterReloadGoal})`);

  // localStorage key
  const storageKeyOk = await page.evaluate(() => {
    const raw = localStorage.getItem('financeApp_v1');
    if (!raw) return false;
    const obj = JSON.parse(raw);
    return Array.isArray(obj.transactions) && Array.isArray(obj.goals);
  });
  check(storageKeyOk, 'data stored under financeApp_v1');

  // Backward compat: old payload without budgets still loads
  await page.evaluate(() => {
    localStorage.setItem('financeApp_v1', JSON.stringify({
      transactions: [{ id: 1, type: 'expense', amount: 10, category: '交通', note: '舊資料', date: new Date().toISOString().slice(0, 10) }],
      goals: [{ id: 2, name: '舊目標', target: 100, current: 20 }]
    }));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  const legacyTx = await page.$eval('#txList', el => el.textContent);
  check(legacyTx.includes('舊資料') && legacyTx.includes('交通'), `legacy payload transactions load (got ${legacyTx})`);
  await page.click('nav button[data-tab="goals"]');
  const legacyGoal = await page.$eval('#goalList', el => el.innerText);
  check(legacyGoal.includes('舊目標'), `legacy payload goals load (got ${legacyGoal})`);

  // Old backup with only income/expense still loads; adding a transfer later still ignores it in totals
  await page.evaluate(() => {
    localStorage.setItem('financeApp_v1', JSON.stringify({
      transactions: [
        { id: 'legacy-exp', type: 'expense', amount: 40, category: '交通', note: '巴士', date: new Date().toISOString().slice(0, 10) },
        { id: 'legacy-inc', type: 'income', amount: 100, category: '兼職', note: '舊收入', date: new Date().toISOString().slice(0, 10) },
        { id: 'legacy-tf', type: 'transfer', amount: 600, category: '八達通', note: 'AAV增值', date: new Date().toISOString().slice(0, 10) }
      ],
      goals: []
    }));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  const mixedExpense = await page.$eval('#monthExpense', el => el.textContent);
  const mixedIncome = await page.$eval('#monthIncome', el => el.textContent);
  const mixedList = await page.$eval('#txList', el => el.textContent);
  check(mixedExpense.includes('40.00'), `mixed load expense ignores transfer (got ${mixedExpense})`);
  check(mixedIncome.includes('100.00'), `mixed load income ignores transfer (got ${mixedIncome})`);
  check(mixedList.includes('AAV增值') && mixedList.includes('轉帳') && mixedList.includes('八達通'), `mixed load shows transfer (got ${mixedList.replace(/\s+/g, ' ')})`);

  // --- Delete transfer (same as other transactions) ---
  await page.click('nav button[data-tab="home"]');
  await page.waitForSelector('#home.tab.active');
  await page.evaluate(() => {
    const items = [...document.querySelectorAll('.tx-item')];
    const row = items.find((el) => el.textContent.includes('AAV增值'));
    if (row) row.click();
  });
  await page.waitForSelector('#addModal.show');
  const editingType = await page.$eval('#txType', el => el.value);
  check(editingType === 'transfer', `edit sheet opens as transfer (got ${editingType})`);
  await tap(page, '#txDeleteBtn');
  await page.waitForFunction(() => !document.getElementById('txList').textContent.includes('AAV增值'));
  const afterDel = await page.$eval('#txList', el => el.textContent);
  check(!afterDel.includes('AAV增值') && afterDel.includes('巴士') && afterDel.includes('舊收入'), `transfer deleted, others remain (got ${afterDel.replace(/\s+/g, ' ')})`);
  const afterDelExpense = await page.$eval('#monthExpense', el => el.textContent);
  const afterDelIncome = await page.$eval('#monthIncome', el => el.textContent);
  check(afterDelExpense.includes('40.00') && afterDelIncome.includes('100.00'), `deleting transfer leaves P&L unchanged (exp ${afterDelExpense}, inc ${afterDelIncome})`);


  // --- Time, payment method, month picker, bills, auto goals ---
  const today = await page.evaluate(() => {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}-${String(n.getDate()).padStart(2,'0')}`;
  });
  const thisMonth = today.slice(0, 7);
  const [ty, tm] = thisMonth.split('-').map(Number);
  const prevMonthDate = new Date(ty, tm - 2, 15);
  const prevMonth = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth()+1).padStart(2,'0')}`;
  const prevDay = `${prevMonth}-15`;

  await page.evaluate((payload) => {
    localStorage.setItem('financeApp_v1', JSON.stringify(payload));
  }, {
    transactions: [
      { id: 't-late', type: 'expense', amount: 30, category: '飲食', note: '晚餐', date: today, time: '18:24', method: 'Mox' },
      { id: 't-early', type: 'expense', amount: 12, category: '交通', note: '巴士', date: today, time: '09:00', method: '八達通' },
      { id: 't-none', type: 'expense', amount: 8, category: '其他', note: '冇時間', date: today },
      { id: 't-note-time', type: 'expense', amount: 45, category: '飲食', note: '外賣（18:59）', date: today },
      { id: 't-prev', type: 'expense', amount: 200, category: '購物', note: '上月買嘢', date: prevDay, method: '滙豐' },
      { id: 't-inc', type: 'income', amount: 500, category: '兼職', note: '加班費', date: today, time: '20:00' },
      { id: 't-tf', type: 'transfer', amount: 1000, category: '還卡', note: '還卡轉帳', date: today, time: '10:30', method: '恒生卡' }
    ],
    goals: [],
    budgets: { overall: 100, categories: { 購物: 50 } },
    recurringBills: []
  });
  await page.reload({ waitUntil: 'networkidle0' });

  // Time migrated from note, note kept
  const migrated = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const tx = obj.transactions.find(t => String(t.id) === 't-note-time');
    return tx && { time: tx.time, note: tx.note };
  });
  check(migrated && migrated.time === '18:59' && migrated.note === '外賣（18:59）', `time migrated from note (got ${JSON.stringify(migrated)})`);

  const listTimes = await page.evaluate(() => {
    return [...document.querySelectorAll('.tx-item')].map(el => el.innerText.replace(/\s+/g, ' '));
  });
  const joined = listTimes.join(' | ');
  check(joined.includes('18:24') && joined.includes('09:00') && joined.includes('18:59'), `list shows times (got ${joined})`);
  check(listTimes.some(t => t.includes('晚餐') && t.includes('Mox')), `method shown modestly (got ${joined})`);
  const sameDayOrder = listTimes.filter(t => t.includes('晚餐') || t.includes('巴士') || t.includes('冇時間') || t.includes('外賣') || t.includes('加班費') || t.includes('還卡轉帳'));
  const idx = (part) => listTimes.findIndex(t => t.includes(part));
  check(idx('晚餐') < idx('巴士') && idx('巴士') < idx('冇時間'), `same-day sort uses time, missing time as 00:00 (order: ${listTimes.map(t=>t.slice(0,40)).join(' / ')})`);
  check(idx('外賣') < idx('晚餐'), `18:59 sorts before 18:24 (idx 外賣=${idx('外賣')} 晚餐=${idx('晚餐')})`);

  // Transfer still ignored in totals
  const expNow = await page.$eval('#monthExpense', el => el.textContent);
  const incNow = await page.$eval('#monthIncome', el => el.textContent);
  // 30+12+8+45 = 95 today; transfer 1000 ignored; prev month 200 not in current month
  check(expNow.includes('95.00'), `current month expense ignores transfer and other month (got ${expNow})`);
  check(incNow.includes('500.00'), `current month income (got ${incNow})`);

  // Method filter
  await page.select('#filterMethod', 'Mox');
  await page.waitForFunction(() => {
    const t = document.getElementById('txList').textContent;
    return t.includes('晚餐') && !t.includes('巴士');
  });
  await page.select('#filterMethod', 'all');

  // Month picker sync: switch to previous month
  const prevVal = await page.$eval('#viewMonth', (el, key) => {
    return [...el.options].some(o => o.value === key);
  }, prevMonth);
  check(prevVal, `previous month ${prevMonth} is in the month picker`);
  await page.select('#viewMonth', prevMonth);
  await page.waitForFunction((label) => {
    return document.getElementById('monthExpense').textContent.includes('200.00')
      && document.getElementById('filterMonth').value === label
      && document.getElementById('monthExpenseLabel').textContent.includes('支出');
  }, {}, prevMonth);
  const prevExp = await page.$eval('#monthExpense', el => el.textContent);
  const prevLabel = await page.$eval('#monthExpenseLabel', el => el.textContent);
  const synced = await page.evaluate(() => ({
    filter: document.getElementById('filterMonth').value,
    view: document.getElementById('viewMonth').value
  }));
  check(prevExp.includes('200.00'), `viewing previous month shows $200 expense (got ${prevExp})`);
  check(!prevLabel.includes('本月'), `label is not 本月 when viewing another month (got ${prevLabel})`);
  check(synced.filter === prevMonth && synced.view === prevMonth, `month selects stay in sync (got ${JSON.stringify(synced)})`);

  const budgetText = await page.$eval('#budgetPanel', el => el.innerText);
  check(budgetText.includes('購物') && (budgetText.includes('已超支') || budgetText.includes('200.00')), `budget caps apply to viewed month (got ${budgetText.replace(/\s+/g,' ')})`);

  await page.click('nav button[data-tab="charts"]');
  await page.waitForSelector('#charts.tab.active');
  const chartMonth = await page.$eval('#chartMonth', el => el.value);
  check(chartMonth === prevMonth, `charts month synced (got ${chartMonth})`);
  const catTitle = await page.$eval('#catChartTitle', el => el.textContent);
  const catText = await page.$eval('#catChart', el => el.innerText);
  check(catTitle.includes('支出分類') && !catTitle.startsWith('本月'), `category chart title follows selected month (got ${catTitle})`);
  check(catText.includes('購物') && catText.includes('200.00') && !catText.includes('飲食'), `category chart uses selected month (got ${catText.replace(/\s+/g,' ')})`);
  const trendTitle = await page.$eval('#trendChartTitle', el => el.textContent);
  check(trendTitle.includes('近六個月'), `trend title present (got ${trendTitle})`);

  await page.click('nav button[data-tab="home"]');
  await page.waitForSelector('#home.tab.active');
  await page.select('#viewMonth', thisMonth);
  await page.waitForFunction((v) => document.getElementById('filterMonth').value === v, {}, thisMonth);

  // Add a timed transaction via the form
  await page.click('nav button:nth-of-type(2)');
  await page.waitForSelector('#addModal.show');
  const methodOpts = await page.$$eval('#txMethod option', opts => opts.map(o => o.value));
  check(['滙豐','Mox','恒生卡','PayMe','八達通','現金','其他'].every(m => methodOpts.includes(m)), `payment methods present (got ${methodOpts.join(',')})`);
  await page.select('#txType', 'expense');
  await page.select('#txCategory', '娛樂');
  await page.select('#txMethod', '現金');
  await setInput(page, '#txAmount', '22');
  await setInput(page, '#txNote', '電影');
  await setInput(page, '#txTime', '21:15');
  await tap(page, '#saveTxBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('電影'));
  const movie = await page.$eval('#txList', el => el.innerText);
  check(movie.includes('21:15') && movie.includes('現金') && movie.includes('電影'), `form saves time and method (got ${movie.replace(/\s+/g,' ')})`);

  // Recurring bills: due today, cancel does not book, confirm books and advances
  await page.click('nav button[data-tab="more"]');
  await page.waitForSelector('#more.tab.active');
  await page.evaluate((todayStr) => openBillModal());
  await page.waitForSelector('#billModal.show');
  await setInput(page, '#billName', '宏利保險');
  await setInput(page, '#billAmount', '2100');
  await setInput(page, '#billDueDay', String(Number(today.slice(8))));
  await setInput(page, '#billNextDue', today);
  await page.select('#billType', 'expense');
  const billCats = await page.$$eval('#billCategory option', opts => opts.map(o => o.value));
  check(billCats.includes('帳單'), `bill categories include 帳單 (got ${billCats.join(',')})`);
  await page.select('#billCategory', '帳單');
  await page.select('#billMethod', '滙豐');
  await tap(page, '#saveBillBtn');
  await page.waitForFunction(() => document.getElementById('billList').textContent.includes('宏利保險'));

  await page.click('nav button[data-tab="home"]');
  await page.waitForSelector('#home.tab.active');
  const billsBanner = await page.$eval('#billsBanner', el => ({ hidden: el.hidden, text: el.innerText }));
  check(!billsBanner.hidden && billsBanner.text.includes('宏利保險') && billsBanner.text.includes('今日到期') && billsBanner.text.includes('2,100.00'), `due-today banner (got ${JSON.stringify(billsBanner)})`);

  const txCountBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('financeApp_v1')).transactions.length);
  await page.click('#billsBanner .bill-alert');
  await page.waitForSelector('#confirmBillModal.show');
  await tap(page, '#cancelBillBtn');
  await page.waitForFunction(() => !document.getElementById('confirmBillModal').classList.contains('show'));
  const txCountAfterCancel = await page.evaluate(() => JSON.parse(localStorage.getItem('financeApp_v1')).transactions.length);
  check(txCountAfterCancel === txCountBefore, `cancel bill confirm does not auto-book (${txCountBefore} vs ${txCountAfterCancel})`);

  await page.click('#billsBanner .bill-alert');
  await page.waitForSelector('#confirmBillModal.show');
  const confirmAmt = await page.$eval('#confirmBillAmount', el => el.value);
  check(confirmAmt === '2100' || confirmAmt === '2100.00' || Number(confirmAmt) === 2100, `confirm amount prefilled (got ${confirmAmt})`);
  await tap(page, '#confirmBillBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('宏利保險') || document.getElementById('txList').textContent.includes('帳單'));
  const afterBill = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const tx = obj.transactions.find(t => t.note === '宏利保險' || (t.category === '帳單' && Number(t.amount) === 2100));
    const bill = obj.recurringBills.find(b => b.name === '宏利保險');
    return {
      tx: tx && { amount: tx.amount, type: tx.type, method: tx.method, category: tx.category },
      nextDue: bill && bill.nextDue,
      bannerHidden: document.getElementById('billsBanner').hidden,
      bannerText: document.getElementById('billsBanner').innerText
    };
  });
  check(afterBill.tx && Number(afterBill.tx.amount) === 2100 && afterBill.tx.method === '滙豐' && afterBill.tx.type === 'expense', `confirmed bill created a transaction (got ${JSON.stringify(afterBill.tx)})`);
  check(afterBill.nextDue && afterBill.nextDue > today, `next due advanced after booking (got ${afterBill.nextDue})`);
  check(afterBill.bannerHidden || !afterBill.bannerText.includes('今日到期'), `banner no longer shows due today (hidden=${afterBill.bannerHidden}, text=${afterBill.bannerText})`);

  // Variable-amount bill (no invented amount) still requires the user to type it
  await page.click('nav button[data-tab="more"]');
  await page.waitForSelector('#more.tab.active');
  await page.evaluate(() => openBillModal());
  await page.waitForSelector('#billModal.show');
  await setInput(page, '#billName', '恒生卡');
  await setInput(page, '#billDueDay', '14');
  await page.select('#billType', 'transfer');
  await page.select('#billCategory', '還卡');
  await page.select('#billMethod', '恒生卡');
  await tap(page, '#saveBillBtn');
  await page.waitForFunction(() => document.getElementById('billList').textContent.includes('恒生卡'));
  const hangSeng = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const bill = obj.recurringBills.find(b => b.name === '恒生卡');
    return bill && { amount: bill.amount, type: bill.type, dueDay: bill.dueDay };
  });
  check(hangSeng && hangSeng.amount === null && hangSeng.type === 'transfer' && hangSeng.dueDay === 14, `variable card bill stores no invented amount (got ${JSON.stringify(hangSeng)})`);

  // Auto-linked savings goal
  await page.click('nav button[data-tab="goals"]');
  await page.waitForSelector('#goals.tab.active');
  await page.click('#goals .btn');
  await page.waitForSelector('#goalModal.show');
  await setInput(page, '#goalName', '自動儲蓄');
  await setInput(page, '#goalTarget', '10000');
  await page.click('#goalAutoLink');
  await page.waitForFunction(() => document.getElementById('goalAutoStartWrap').hidden === false);
  await setInput(page, '#goalAutoStart', prevDay);
  await page.waitForFunction(() => {
    const v = document.getElementById('goalCurrent').value;
    return v !== '' && Number(v) !== 0;
  });
  await tap(page, '#saveGoalBtn');
  await page.waitForFunction(() => document.getElementById('goalList').textContent.includes('自動儲蓄'));
  const autoGoal = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const g = obj.goals.find(x => x.name === '自動儲蓄');
    const text = document.getElementById('goalList').innerText;
    return { autoLink: g && g.autoLink, start: g && g.autoStartDate, text, currentAttr: g && g.current };
  });
  // net since prevDay: income 500 - expenses (200+30+12+8+45+22+2100) = 500 - 2417 = -1917
  // (transfer 1000 ignored)
  check(autoGoal.autoLink === true && autoGoal.start === prevDay, `auto goal stored (got ${JSON.stringify(autoGoal)})`);
  check(autoGoal.text.includes('自動') && autoGoal.text.includes('自動儲蓄'), `auto goal listed (got ${autoGoal.text.replace(/\s+/g,' ')})`);

  await page.click('.goal-item');
  await page.waitForSelector('#goalModal.show');
  const autoChecked = await page.$eval('#goalAutoLink', el => el.checked);
  check(autoChecked, 'edit form shows auto-link checked');
  await page.click('#goalAutoLink'); // turn off
  await page.waitForFunction(() => document.getElementById('goalCurrent').readOnly === false);
  await setInput(page, '#goalCurrent', '888');
  await tap(page, '#saveGoalBtn');
  await page.waitForFunction(() => document.getElementById('goalList').textContent.includes('888.00') || document.getElementById('goalList').textContent.includes('888'));
  const manualAgain = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const g = obj.goals.find(x => x.name === '自動儲蓄');
    return { autoLink: g && g.autoLink, current: g && g.current, text: document.getElementById('goalList').innerText };
  });
  check(manualAgain.autoLink === false && Number(manualAgain.current) === 888, `manual override after clearing auto mode (got ${JSON.stringify(manualAgain)})`);

  // JSON export includes new fields; leftover old records without time still valid already covered
  const storedShape = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    return {
      hasTime: obj.transactions.some(t => t.time === '21:15' && t.method === '現金'),
      hasBills: Array.isArray(obj.recurringBills) && obj.recurringBills.some(b => b.name === '宏利保險'),
      key: !!localStorage.getItem('financeApp_v1')
    };
  });
  check(storedShape.hasTime && storedShape.hasBills, `storage keeps time, method and bills (got ${JSON.stringify(storedShape)})`);


  if (errors.length) {
    console.error(`\n${errors.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll smoke checks passed.');
} catch (err) {
  console.error('Smoke test crashed:', err);
  process.exit(1);
} finally {
  await browser.close();
}
