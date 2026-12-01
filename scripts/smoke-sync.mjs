import puppeteer from 'puppeteer-core';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const LedgerSync = require('../sync-helpers.js');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173';
const INBOX = '/workspace/ledger-pwa/inbox.json';
const EMPTY_INBOX = {
  version: 1,
  updatedAt: null,
  transactions: [],
  goals: []
};

function writeInbox(obj) {
  fs.writeFileSync(INBOX, JSON.stringify(obj, null, 2) + '\n');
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

const localFixture = {
  transactions: [
    { id: 'local-1', type: 'expense', amount: 10, category: '飲食', note: '本地午餐', date: '2026-12-01' },
    { id: 'shared-1', type: 'expense', amount: 20, category: '飲食', note: '本地版本', date: '2026-12-01' }
  ],
  goals: [{ id: 'g1', name: '本地目標', target: 1000, current: 100 }],
  budgets: { overall: 5000, categories: { 飲食: 2000 } },
  recurringBills: [{ id: 'b1', name: '本地帳單', dueDay: 1, type: 'expense', category: '帳單', note: '', method: '' }]
};

const incomingFixture = {
  transactions: [
    { id: 'shared-1', type: 'expense', amount: 99, category: '飲食', note: 'Drive版本', date: '2026-12-01' },
    { id: 'drive-1', type: 'income', amount: 50, category: '兼職', note: 'Drive新收入', date: '2026-12-02' },
    { id: 'tf-1', type: 'transfer', amount: 4000, category: '還卡', note: '還卡', date: '2026-12-01', time: '18:36', method: '滙豐' },
    { id: 'bad', type: 'expense', amount: -1, category: '飲食', note: '無效', date: '2026-12-01' }
  ],
  goals: [
    { id: 'g1', name: '應被忽略', target: 9, current: 9 },
    { id: 'g2', name: '新目標', target: 2000, current: 0 }
  ],
  budgets: { overall: 1, categories: { 購物: 1 } },
  recurringBills: [
    { id: 'b1', name: '不應覆蓋', dueDay: 15, type: 'expense', category: '帳單' },
    { id: 'b2', name: '新帳單', dueDay: 5, type: 'expense', category: '帳單', note: '', method: '' }
  ]
};

async function runDriveHelperTests() {
  check(LedgerSync.isValidBackup({ transactions: [], goals: [] }), 'valid backup needs transactions and goals');
  check(!LedgerSync.isValidBackup({ transactions: [] }), 'backup without goals is invalid');
  check(!LedgerSync.isValidBackup(null) && !LedgerSync.isValidBackup('x'), 'null/string is not a valid backup');

  const merged = LedgerSync.mergeLedger(localFixture, incomingFixture, { adoptBudgetsIfLocalEmpty: false });
  const ids = merged.data.transactions.map((t) => t.id).sort();
  check(merged.added === 4, `merge added 2 txs + goal + bill (got ${merged.added})`);
  check(ids.join(',') === 'drive-1,local-1,shared-1,tf-1', `union tx ids (got ${ids.join(',')})`);
  const shared = merged.data.transactions.find((t) => t.id === 'shared-1');
  check(shared && shared.note === '本地版本' && shared.amount === 20, `local wins on id conflict (got ${JSON.stringify(shared)})`);
  check(merged.data.transactions.some((t) => t.id === 'local-1'), 'local-only tx kept');
  check(!merged.data.transactions.some((t) => t.id === 'bad'), 'invalid incoming tx ignored');
  const tf = merged.data.transactions.find((t) => t.id === 'tf-1');
  check(tf && tf.type === 'transfer' && tf.time === '18:36' && tf.method === '滙豐', `transfer merged with time/method (got ${JSON.stringify(tf)})`);
  const g1 = merged.data.goals.find((g) => g.id === 'g1');
  const g2 = merged.data.goals.find((g) => g.id === 'g2');
  check(g1 && g1.name === '本地目標' && g1.current === 100, `local goal not overwritten (got ${JSON.stringify(g1)})`);
  check(!!g2, 'new goal added');
  const b1 = merged.data.recurringBills.find((b) => b.id === 'b1');
  const b2 = merged.data.recurringBills.find((b) => b.id === 'b2');
  check(b1 && b1.name === '本地帳單' && b1.dueDay === 1, `local bill not overwritten (got ${JSON.stringify(b1)})`);
  check(!!b2, 'new bill added');
  check(merged.data.budgets.overall === 5000 && merged.data.budgets.categories['飲食'] === 2000 && !merged.budgetsAdopted, 'import-style merge leaves local budgets unchanged');

  const emptyBudgetsLocal = {
    ...localFixture,
    budgets: { overall: null, categories: {} }
  };
  const adopted = LedgerSync.mergeLedger(emptyBudgetsLocal, incomingFixture, { adoptBudgetsIfLocalEmpty: true });
  check(adopted.budgetsAdopted && adopted.data.budgets.overall === 1 && adopted.data.budgets.categories['購物'] === 1, `empty local budgets adopt Drive budgets (got ${JSON.stringify(adopted.data.budgets)})`);
  const notAdopted = LedgerSync.mergeLedger(emptyBudgetsLocal, incomingFixture, { adoptBudgetsIfLocalEmpty: false });
  check(!notAdopted.budgetsAdopted && (notAdopted.data.budgets.overall === null), 'without flag, empty local budgets stay empty');

  const payload = LedgerSync.buildBackupPayload(merged.data);
  check(Array.isArray(payload.transactions) && Array.isArray(payload.goals) && payload.budgets && Array.isArray(payload.recurringBills), 'upload payload has backup shape');

  let uploaded = null;
  const adapter = {
    async download() { return JSON.parse(JSON.stringify(incomingFixture)); },
    async upload(body) { uploaded = body; }
  };
  const sync = await LedgerSync.syncLedgerWithAdapter(localFixture, adapter);
  check(sync.ok && sync.uploaded && sync.added === 4, `mock Drive sync ok (got ${JSON.stringify({ ok: sync.ok, added: sync.added, uploaded: sync.uploaded })})`);
  check(uploaded && uploaded.transactions.some((t) => t.id === 'local-1') && uploaded.transactions.some((t) => t.id === 'drive-1'), 'uploaded union includes both sides');
  check(uploaded.transactions.find((t) => t.id === 'shared-1').note === '本地版本', 'uploaded conflict keeps local record');
  check(uploaded.budgets.overall === 5000, 'uploaded budgets stay local when local has budgets');

  uploaded = null;
  const invalidAdapter = {
    async download() { return { foo: 1 }; },
    async upload(body) { uploaded = body; }
  };
  const invalid = await LedgerSync.syncLedgerWithAdapter(localFixture, invalidAdapter);
  check(!invalid.ok && invalid.error === 'invalid' && uploaded === null && invalid.added === 0, `invalid Drive file is not applied or uploaded (got ${JSON.stringify(invalid)})`);

  uploaded = null;
  const unreadable = {
    async download() { return '{not json'; },
    async upload(body) { uploaded = body; }
  };
  const unread = await LedgerSync.syncLedgerWithAdapter(localFixture, unreadable);
  check(!unread.ok && unread.error === 'invalid' && uploaded === null, 'unreadable Drive file is not applied or uploaded');

  const netDown = {
    async download() { throw Object.assign(new Error('offline'), { code: 'network' }); },
    async upload() { throw new Error('should not upload'); }
  };
  const down = await LedgerSync.syncLedgerWithAdapter(localFixture, netDown);
  check(!down.ok && down.error === 'network' && down.added === 0 && !down.uploaded, `download network error leaves local unchanged (got ${JSON.stringify(down)})`);

  const upFail = {
    async download() { return JSON.parse(JSON.stringify(incomingFixture)); },
    async upload() { throw Object.assign(new Error('offline'), { code: 'network' }); }
  };
  const uf = await LedgerSync.syncLedgerWithAdapter(localFixture, upFail);
  check(!uf.ok && uf.stage === 'upload' && uf.added === 4 && !uf.uploaded, 'upload failure still returns merged data');
  check(uf.data.transactions.some((t) => t.id === 'drive-1') && uf.data.transactions.some((t) => t.id === 'local-1'), 'merged data on upload failure includes union');

  check(!LedgerSync.isDriveConfigured({ clientId: 'YOUR_GOOGLE_OAUTH_CLIENT_ID' }), 'placeholder client ID is not configured');
  check(LedgerSync.isDriveConfigured({ clientId: '123456.apps.googleusercontent.com' }), 'real-looking client ID is configured');
  check(!LedgerSync.isDrivePickerConfigured({
    clientId: '123456.apps.googleusercontent.com',
    appId: 'YOUR_GOOGLE_CLOUD_PROJECT_NUMBER',
    apiKey: 'dummy-api-key'
  }), 'placeholder appId means Picker is not configured');
}

await runDriveHelperTests();

async function setInput(page, selector, value) {
  await page.waitForSelector(selector);
  await page.$eval(selector, (el, v) => {
    el.focus();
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

const originalInbox = fs.readFileSync(INBOX, 'utf8');

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
});

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.on('dialog', async (d) => { await d.accept(); });
  page.on('pageerror', (e) => console.error('PAGEERROR', e.message));

  // --- 1. Load with non-empty inbox ---
  writeInbox({
    version: 1,
    updatedAt: '2026-12-01T06:00:00+08:00',
    transactions: [{
      id: 'asst-lunch-1',
      type: 'expense',
      amount: 68,
      category: '飲食',
      note: '今日午餐',
      date: '2026-12-01',
      source: 'assistant'
    }],
    goals: [{
      id: 'asst-goal-1',
      name: '旅行基金',
      target: 15000,
      current: 2000
    }]
  });

  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('今日午餐'));
  const list1 = await page.$eval('#txList', el => el.innerText);
  check(list1.includes('今日午餐') && list1.includes('68.00') && list1.includes('助手'), `inbox tx appeared (got ${list1.replace(/\s+/g, ' ')})`);
  const banner = await page.$eval('#syncBanner', el => ({ text: el.textContent, hidden: el.hidden }));
  check(!banner.hidden && banner.text.includes('已從助手同步了') && banner.text.includes('2'), `sync banner (got ${JSON.stringify(banner)})`);

  await page.click('nav button[data-tab="goals"]');
  await page.waitForSelector('#goals.tab.active');
  const goals1 = await page.$eval('#goalList', el => el.innerText);
  check(goals1.includes('旅行基金') && goals1.includes('2,000.00'), `inbox goal appeared (got ${goals1.replace(/\s+/g, ' ')})`);

  // Persist after reload even if inbox is emptied
  writeInbox(EMPTY_INBOX);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('今日午餐'));
  const afterReload = await page.$eval('#txList', el => el.innerText);
  check(afterReload.includes('今日午餐'), `persisted after reload with empty inbox (got ${afterReload.replace(/\s+/g, ' ')})`);
  const keyOk = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1') || '{}');
    return obj.transactions.some(t => String(t.id) === 'asst-lunch-1');
  });
  check(keyOk, 'persisted under financeApp_v1');

  // Existing id in a newer inbox must not overwrite the local copy
  await page.click('.tx-item');
  await page.waitForSelector('#addModal.show');
  await setInput(page, '#txNote', '本地已改');
  await tap(page, '#saveTxBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('本地已改'));

  writeInbox({
    version: 1,
    updatedAt: '2026-12-01T07:00:00+08:00',
    transactions: [{
      id: 'asst-lunch-1',
      type: 'expense',
      amount: 99,
      category: '飲食',
      note: '想覆蓋本地',
      date: '2026-12-01',
      source: 'assistant'
    }, {
      id: 'asst-taxi-2',
      type: 'expense',
      amount: 85,
      category: '交通',
      note: '的士',
      date: '2026-12-01',
      source: 'assistant'
    }],
    goals: []
  });
  await page.evaluate(() => pullInbox());
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('的士'));
  const merged = await page.$eval('#txList', el => el.innerText);
  check(merged.includes('本地已改') && !merged.includes('想覆蓋本地'), `did not overwrite edited local tx (got ${merged.replace(/\s+/g, ' ')})`);
  check(merged.includes('的士') && merged.includes('85.00'), `added new inbox id (got ${merged.replace(/\s+/g, ' ')})`);

  // --- 2. #add= confirm new tx ---
  const addTx = {
    id: 'asst-add-1',
    type: 'expense',
    amount: 32.5,
    category: '飲食',
    note: '咖啡',
    date: '2026-12-01',
    source: 'assistant'
  };
  await page.evaluate((hash) => { location.hash = hash; }, 'add=' + encodeURIComponent(JSON.stringify(addTx)));
  await page.waitForSelector('#confirmAddModal.show');
  const body = await page.$eval('#confirmAddBody', el => el.innerText);
  check(body.includes('支出') && body.includes('$32.50') && body.includes('飲食') && body.includes('咖啡') && body.includes('2026年12月1日'), `confirm sheet details (got ${body.replace(/\s+/g, ' ')})`);
  const enabled = await page.$eval('#confirmAddBtn', el => !el.disabled);
  check(enabled, 'confirm enabled for valid payload');
  await tap(page, '#confirmAddBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('咖啡'));
  const hashAfter = await page.evaluate(() => location.hash);
  check(!hashAfter.startsWith('#add='), `hash cleared after confirm (got ${hashAfter})`);
  const coffeeCount = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    return obj.transactions.filter(t => String(t.id) === 'asst-add-1').length;
  });
  check(coffeeCount === 1, `one copy of asst-add-1 (got ${coffeeCount})`);

  // Existing id: do not duplicate
  await page.evaluate((hash) => { location.hash = hash; }, 'add=' + encodeURIComponent(JSON.stringify(addTx)));
  await page.waitForSelector('#confirmAddModal.show');
  await tap(page, '#confirmAddBtn');
  await page.waitForFunction(() => {
    const toast = document.getElementById('toast');
    return toast && toast.textContent.includes('已經入咗帳');
  });
  const coffeeCount2 = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    return obj.transactions.filter(t => String(t.id) === 'asst-add-1').length;
  });
  check(coffeeCount2 === 1, `no duplicate after second #add= (got ${coffeeCount2})`);
  const hashAfterDup = await page.evaluate(() => location.hash);
  check(!hashAfterDup.startsWith('#add='), `hash cleared after already-recorded (got ${hashAfterDup})`);

  // Invalid hash: no crash, clear, no modal
  await page.evaluate(() => { location.hash = '#add=%7Bnot-json'; });
  await new Promise(r => setTimeout(r, 200));
  const invalidState = await page.evaluate(() => ({
    hash: location.hash,
    open: document.getElementById('confirmAddModal').classList.contains('show')
  }));
  check(!invalidState.hash.startsWith('#add=') && !invalidState.open, `invalid hash ignored (got ${JSON.stringify(invalidState)})`);

  // Invalid fields: sheet may show but confirm disabled
  const badTx = { id: 'bad-1', type: 'expense', amount: 0, category: '飲食', note: '零蚊', date: '2026-12-01' };
  await page.evaluate((hash) => { location.hash = hash; }, 'add=' + encodeURIComponent(JSON.stringify(badTx)));
  await page.waitForSelector('#confirmAddModal.show');
  const disabled = await page.$eval('#confirmAddBtn', el => el.disabled);
  check(disabled, 'confirm disabled when amount is 0');
  await tap(page, '#cancelAddBtn');
  await page.waitForFunction(() => !document.getElementById('confirmAddModal').classList.contains('show'));
  const cancelled = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    return !obj.transactions.some(t => String(t.id) === 'bad-1') && !location.hash.startsWith('#add=');
  });
  check(cancelled, 'cancel does not write and clears hash');

  // #add= transfer is accepted and stored as type transfer
  const addTf = {
    id: 'asst-tf-1',
    type: 'transfer',
    amount: 500,
    category: '八達通',
    note: '八達通增值',
    date: '2026-12-01',
    source: 'assistant'
  };
  await page.evaluate((hash) => { location.hash = hash; }, 'add=' + encodeURIComponent(JSON.stringify(addTf)));
  await page.waitForSelector('#confirmAddModal.show');
  const tfBody = await page.$eval('#confirmAddBody', el => el.innerText);
  check(tfBody.includes('轉帳') && tfBody.includes('$500.00') && tfBody.includes('八達通') && tfBody.includes('八達通增值'), `confirm sheet shows transfer (got ${tfBody.replace(/\s+/g, ' ')})`);
  const tfEnabled = await page.$eval('#confirmAddBtn', el => !el.disabled);
  check(tfEnabled, 'confirm enabled for transfer payload');
  await tap(page, '#confirmAddBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('八達通增值'));
  const tfStored = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const tx = obj.transactions.find(t => String(t.id) === 'asst-tf-1');
    return tx && tx.type === 'transfer' && Number(tx.amount) === 500 && tx.category === '八達通';
  });
  check(tfStored, 'confirmed #add= transfer stored with type transfer');


  // #add= with time and payment method
  const timedTx = {
    id: 'asst-timed-1',
    type: 'expense',
    amount: 18.5,
    category: '飲食',
    note: '下午茶',
    date: '2026-12-01',
    time: '15:40',
    method: 'PayMe',
    source: 'assistant'
  };
  await page.evaluate((hash) => { location.hash = hash; }, 'add=' + encodeURIComponent(JSON.stringify(timedTx)));
  await page.waitForSelector('#confirmAddModal.show');
  const timedBody = await page.$eval('#confirmAddBody', el => el.innerText);
  check(timedBody.includes('15:40') && timedBody.includes('PayMe') && timedBody.includes('下午茶'), `confirm sheet shows time and method (got ${timedBody.replace(/\s+/g, ' ')})`);
  await tap(page, '#confirmAddBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('下午茶'));
  const timedStored = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const tx = obj.transactions.find(t => String(t.id) === 'asst-timed-1');
    return tx && { time: tx.time, method: tx.method, amount: tx.amount };
  });
  check(timedStored && timedStored.time === '15:40' && timedStored.method === 'PayMe', `timed #add= stored (got ${JSON.stringify(timedStored)})`);

  // Batch #add= array: add new ids, skip existing, never overwrite
  const batch = [
    {
      id: 'asst-timed-1',
      type: 'expense',
      amount: 1,
      category: '飲食',
      note: '不應覆蓋下午茶',
      date: '2026-12-01',
      time: '01:00',
      method: '現金'
    },
    {
      id: 'asst-batch-2',
      type: 'income',
      amount: 80,
      category: '其他收入',
      note: '回贈',
      date: '2026-12-01',
      time: '11:05',
      method: 'Mox',
      source: 'assistant'
    },
    {
      id: 'asst-batch-3',
      type: 'transfer',
      amount: 60,
      category: '八達通',
      note: '增值一批',
      date: '2026-12-01',
      time: '08:20'
    },
    {
      id: 'asst-batch-bad',
      type: 'expense',
      amount: 0,
      category: '飲食',
      note: '無效',
      date: '2026-12-01'
    }
  ];
  await page.evaluate((hash) => { location.hash = hash; }, 'add=' + encodeURIComponent(JSON.stringify(batch)));
  await page.waitForSelector('#confirmAddModal.show');
  const batchTitle = await page.$eval('#confirmAddTitle', el => el.textContent);
  const batchBody = await page.$eval('#confirmAddBody', el => el.innerText);
  check(batchTitle.includes('4'), `batch confirm title counts items (got ${batchTitle})`);
  check(batchBody.includes('回贈') && batchBody.includes('增值一批') && batchBody.includes('已經入咗帳') && batchBody.includes('資料不完整'), `batch list flags skip/invalid (got ${batchBody.replace(/\s+/g, ' ')})`);
  const batchEnabled = await page.$eval('#confirmAddBtn', el => !el.disabled);
  check(batchEnabled, 'confirm enabled when batch has valid new items');
  await tap(page, '#confirmAddBtn');
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('回贈'));
  const afterBatch = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const tea = obj.transactions.find(t => String(t.id) === 'asst-timed-1');
    const inc = obj.transactions.find(t => String(t.id) === 'asst-batch-2');
    const tf = obj.transactions.find(t => String(t.id) === 'asst-batch-3');
    const bad = obj.transactions.find(t => String(t.id) === 'asst-batch-bad');
    return {
      teaNote: tea && tea.note,
      teaAmt: tea && tea.amount,
      teaTime: tea && tea.time,
      inc: inc && { amount: inc.amount, time: inc.time, method: inc.method, type: inc.type },
      tf: tf && { type: tf.type, amount: tf.amount },
      hasBad: !!bad,
      hash: location.hash
    };
  });
  check(afterBatch.teaNote === '下午茶' && afterBatch.teaAmt === 18.5 && afterBatch.teaTime === '15:40', `batch did not overwrite existing id (got ${JSON.stringify(afterBatch)})`);
  check(afterBatch.inc && afterBatch.inc.amount === 80 && afterBatch.inc.time === '11:05' && afterBatch.inc.method === 'Mox', `batch added new income (got ${JSON.stringify(afterBatch.inc)})`);
  check(afterBatch.tf && afterBatch.tf.type === 'transfer' && afterBatch.tf.amount === 60, `batch added transfer (got ${JSON.stringify(afterBatch.tf)})`);
  check(!afterBatch.hasBad, 'invalid batch item was skipped');
  check(!String(afterBatch.hash).startsWith('#add='), `hash cleared after batch confirm (got ${afterBatch.hash})`);

  // Inbox payload may include time and method; still merge by id only
  writeInbox({
    version: 1,
    updatedAt: '2026-12-01T08:00:00+08:00',
    transactions: [{
      id: 'asst-inbox-time',
      type: 'expense',
      amount: 25,
      category: '交通',
      note: '地鐵',
      date: '2026-12-01',
      time: '07:45',
      method: '八達通',
      source: 'assistant'
    }],
    goals: []
  });
  await page.evaluate(() => pullInbox());
  await page.waitForFunction(() => document.getElementById('txList').textContent.includes('地鐵'));
  const inboxTimed = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const tx = obj.transactions.find(t => String(t.id) === 'asst-inbox-time');
    return tx && { time: tx.time, method: tx.method };
  });
  check(inboxTimed && inboxTimed.time === '07:45' && inboxTimed.method === '八達通', `inbox keeps time and method (got ${JSON.stringify(inboxTimed)})`);


  // Clear inbox so a focus-triggered pull after confirm() cannot re-merge old items.
  writeInbox(EMPTY_INBOX);

  // --- 3. Import merge vs replace ---
  const mergeBackup = {
    transactions: [
      { id: 'asst-add-1', type: 'expense', amount: 1, category: '飲食', note: '不應覆蓋咖啡', date: '2026-12-01' },
      { id: 'import-new-1', type: 'income', amount: 500, category: '兼職', note: '合併新增', date: '2026-12-01' },
      { id: 'import-tf-1', type: 'transfer', amount: 250, category: '還卡', note: '還卡合併', date: '2026-12-01' }
    ],
    goals: [{ id: 'import-goal-1', name: '緊急備用', target: 10000, current: 100 }]
  };
  await page.evaluate((payload) => {
    pendingImportMode = 'merge';
    const file = new File([JSON.stringify(payload)], 'merge.json', { type: 'application/json' });
    importFromFile(file);
  }, mergeBackup);
  await page.waitForFunction(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1') || '{}');
    return (obj.transactions || []).some(t => String(t.id) === 'import-new-1');
  });
  const afterMerge = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    const coffee = obj.transactions.find(t => String(t.id) === 'asst-add-1');
    const added = obj.transactions.find(t => String(t.id) === 'import-new-1');
    const tf = obj.transactions.find(t => String(t.id) === 'import-tf-1');
    const goal = obj.goals.find(g => String(g.id) === 'import-goal-1');
    const lunch = obj.transactions.find(t => String(t.id) === 'asst-lunch-1');
    return {
      coffeeNote: coffee && coffee.note,
      coffeeAmt: coffee && coffee.amount,
      addedNote: added && added.note,
      tfType: tf && tf.type,
      tfNote: tf && tf.note,
      hasGoal: !!(goal && goal.name === '緊急備用'),
      stillHasLunch: !!(lunch && lunch.note === '本地已改')
    };
  });
  check(afterMerge.coffeeNote === '咖啡' && afterMerge.coffeeAmt === 32.5, `merge did not overwrite existing (got ${JSON.stringify(afterMerge)})`);
  check(afterMerge.addedNote === '合併新增' && afterMerge.hasGoal && afterMerge.stillHasLunch, `merge added new items and kept locals (got ${JSON.stringify(afterMerge)})`);
  check(afterMerge.tfType === 'transfer' && afterMerge.tfNote === '還卡合併', `merge accepts transfer type (got ${JSON.stringify(afterMerge)})`);

  const replaceBackup = {
    transactions: [
      { id: 'only-1', type: 'expense', amount: 12, category: '購物', note: '取代後只剩呢筆', date: '2026-12-01' }
    ],
    goals: []
  };
  await page.evaluate((payload) => {
    pendingImportMode = 'replace';
    const file = new File([JSON.stringify(payload)], 'replace.json', { type: 'application/json' });
    importFromFile(file);
  }, replaceBackup);
  await page.waitForFunction(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1') || '{}');
    return (obj.transactions || []).length === 1 && String(obj.transactions[0].id) === 'only-1';
  });
  const afterReplace = await page.evaluate(() => {
    const obj = JSON.parse(localStorage.getItem('financeApp_v1'));
    return { n: obj.transactions.length, id: obj.transactions[0] && obj.transactions[0].id, goals: obj.goals.length };
  });
  check(afterReplace.n === 1 && afterReplace.id === 'only-1' && afterReplace.goals === 0, `replace wiped and loaded backup (got ${JSON.stringify(afterReplace)})`);

  // --- 3b. Mocked Drive sync uses the same merge helpers (no live Drive) ---
  await page.click('nav button[data-tab="more"]');
  await page.waitForSelector('#more.tab.active');
  const driveControls = await page.evaluate(() => {
    const connect = document.getElementById('driveConnectBtn');
    return {
      hasConnect: !!(connect && connect.textContent.includes('連接 Google Drive 私人帳本')),
      disabled: !!(connect && connect.disabled),
      status: (document.getElementById('driveStatus') || {}).textContent || '',
      helpers: typeof LedgerSync !== 'undefined' && typeof LedgerSync.syncLedgerWithAdapter === 'function'
    };
  });
  check(driveControls.hasConnect && driveControls.helpers, `Drive UI and helpers present (got ${JSON.stringify(driveControls)})`);
  check(driveControls.disabled, 'connect stays disabled with placeholder client ID');

  const mockDrive = await page.evaluate(async () => {
    const local = JSON.parse(localStorage.getItem('financeApp_v1') || '{}');
    if (!Array.isArray(local.transactions)) local.transactions = [];
    if (!Array.isArray(local.goals)) local.goals = [];
    const remote = {
      transactions: [
        { id: 'drive-mock-1', type: 'expense', amount: 7, category: '其他', note: 'Drive模擬新紀錄', date: '2026-12-02' }
      ],
      goals: []
    };
    let uploaded = null;
    const result = await LedgerSync.syncLedgerWithAdapter(local, {
      async download() { return remote; },
      async upload(payload) { uploaded = payload; }
    });
    return {
      ok: result.ok,
      added: result.added,
      uploadedHasNew: !!(uploaded && uploaded.transactions.some((t) => t.id === 'drive-mock-1')),
      uploadedHasLocal: !!(uploaded && uploaded.transactions.length >= local.transactions.length),
      validRemote: LedgerSync.isValidBackup(remote),
      invalidRejected: !(LedgerSync.isValidBackup({ transactions: [] }))
    };
  });
  check(mockDrive.ok && mockDrive.added >= 1 && mockDrive.uploadedHasNew && mockDrive.uploadedHasLocal, `in-page mock Drive merge/upload (got ${JSON.stringify(mockDrive)})`);
  check(mockDrive.validRemote && mockDrive.invalidRejected, 'in-page isValidBackup requires transactions and goals');

  // --- 4. inbox.json is not served from a stale SW cache ---
  const swReady = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'no-api';
    const reg = await navigator.serviceWorker.ready;
    return !!(reg && (reg.active || reg.installing || reg.waiting));
  });
  check(swReady === true, `service worker ready (got ${swReady})`);

  const marker1 = 'cache-check-' + Date.now();
  writeInbox({
    version: 1,
    updatedAt: new Date().toISOString(),
    transactions: [{ id: marker1, type: 'expense', amount: 1, category: '其他', note: marker1, date: '2026-12-01', source: 'assistant' }],
    goals: []
  });
  const fetched = await page.evaluate(async () => {
    const a = await fetch('/inbox.json?t=' + Date.now(), { cache: 'no-store' }).then(r => r.json());
    const b = await fetch('/inbox.json', { cache: 'no-store' }).then(r => r.json());
    return { a, b };
  });
  const notes = [
    fetched.a && fetched.a.transactions && fetched.a.transactions[0] && fetched.a.transactions[0].note,
    fetched.b && fetched.b.transactions && fetched.b.transactions[0] && fetched.b.transactions[0].note
  ];
  check(notes[0] === marker1 && notes[1] === marker1, `fresh inbox.json over SW (got ${JSON.stringify(notes)})`);

  if (errors.length) {
    console.error(`\n${errors.length} check(s) failed`);
    process.exitCode = 1;
  } else {
    console.log('\nAll sync smoke checks passed.');
  }
} catch (err) {
  console.error('Smoke test crashed:', err);
  process.exitCode = 1;
} finally {
  fs.writeFileSync(INBOX, originalInbox.startsWith('{') ? JSON.stringify(EMPTY_INBOX, null, 2) + '\n' : originalInbox);
  await browser.close();
}
