import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import { openLedger, parseMoney, validDate } from '../db.js';
import { createApp } from '../server.js';
import { prepareDataDirectory, runningLedger } from '../storage.js';

const cache = path.resolve('.cache/tests');
mkdirSync(cache, { recursive: true });
function directory(t) {
  const dir = mkdtempSync(path.join(cache, 'ledger-'));
  return dir;
}
function remove(dir) { assert.ok(dir.startsWith(cache + path.sep)); rmSync(dir, { recursive: true, force: true }); }
function fixture(t, options) {
  const dir = directory(t);
  const ledger = openLedger(dir, options);
  t.after(() => { ledger.close(); remove(dir); });
  const expense = ledger.categories().find(c => c.name === '餐饮').id;
  const income = ledger.categories().find(c => c.name === '工资').id;
  const add = (amount, date = '2024-02-29', category_id = expense, note = '') => ledger.saveEntry({ amount, date, category_id, note });
  return { ledger, dir, expense, income, add };
}
const leapRange = { from: '2024-02-28', to: '2024-03-01' };

test('money parsing is exact and invalid boundary inputs are rejected', () => {
  assert.equal(parseMoney('0.10') + parseMoney('0.20'), 30);
  assert.equal(parseMoney('1.2'), 120);
  assert.equal(parseMoney('999999999.99'), 99999999999);
  for (const amount of ['0', '-1', '0.001', '1e3', 'NaN', '1000000000', '', '1,000', 2, null]) assert.throws(() => parseMoney(amount));
  assert.equal(validDate('2024-02-29'), '2024-02-29');
  for (const date of ['2025-02-29', '2024-02-30', '2024-13-01', '2024-2-1', '', '1899-01-01']) assert.throws(() => validDate(date));
});

test('inclusive daily/monthly stats fill gaps, handle leap/year boundaries, and follow edits', t => {
  const { ledger, expense, income, add } = fixture(t);
  const first = add('0.10'); add('0.20'); add('100', '2024-02-29', income);
  let stats = ledger.stats(leapRange);
  assert.equal(stats.total_cents, 30); assert.equal(stats.days, 3); assert.equal(stats.average_day_cents, 10);
  assert.equal(stats.average_entry_cents, 15);
  assert.deepEqual(stats.series.map(s => s.amount_cents), [0, 30, 0]);
  assert.deepEqual(ledger.stats({ ...leapRange, grain: 'month' }).series, [{ period: '2024-02', amount_cents: 30 }, { period: '2024-03', amount_cents: 0 }]);
  assert.equal(ledger.stats({ ...leapRange, direction: 'income' }).total_cents, 10000);
  ledger.saveEntry({ amount: '0.40', date: '2024-02-28', category_id: expense, note: '改过' }, first);
  assert.equal(ledger.entries(leapRange).totals.expense_cents, 60);
  assert.equal(ledger.stats(leapRange).total_cents, 60);
  assert.match(ledger.csv({ ...leapRange, direction: 'expense' }), /"0.40","改过"/);
  ledger.deleteEntry(first);
  assert.equal(ledger.stats(leapRange).total_cents, 20);
  add('1', '2023-12-31'); add('2', '2024-01-02');
  stats = ledger.stats({ from: '2023-12-31', to: '2024-01-02' });
  assert.deepEqual(stats.series.map(s => s.amount_cents), [100, 0, 200]);
  assert.equal(stats.average_day_cents, 100);
  assert.throws(() => ledger.entries({ from: '2024-03-01', to: '2024-02-01' }));
});

test('category management preserves referenced and inactive history', t => {
  const { ledger, expense, income, add } = fixture(t);
  const entry = add('12.34');
  assert.throws(() => ledger.deleteCategory(expense), /已有流水/);
  ledger.saveCategory({ name: '日常餐饮', active: 0 }, expense);
  assert.equal(ledger.stats(leapRange).categories[0].name, '日常餐饮');
  assert.equal(ledger.stats(leapRange).total_cents, 1234);
  assert.throws(() => add('5'), /启用分类/);
  ledger.saveEntry({ date: '2024-02-29', category_id: expense, amount: '13', note: '保留停用分类' }, entry);
  assert.equal(ledger.stats(leapRange).total_cents, 1300);
  assert.throws(() => ledger.saveCategory({ name: '餐饮', direction: 'income' }, expense));
  assert.throws(() => ledger.saveCategory({ name: '工资', direction: 'income' }));
  const id = ledger.saveCategory({ name: '出差', direction: 'expense', sort_order: 3 });
  assert.equal(ledger.categories().find(c => c.id === id).sort_order, 3);
  ledger.deleteCategory(id); assert.ok(!ledger.categories().some(c => c.id === id));
  assert.throws(() => ledger.saveEntry({ amount: '2', date: '2024-02-29', category_id: income + 1000 }));
  assert.throws(() => ledger.saveEntry(null));
});

test('list totals cover all pages; search and CSV use identical filters and safe escaping', t => {
  const { ledger, expense, add } = fixture(t);
  for (let i = 0; i < 25; i++) add('1.01', '2024-02-29', expense, `午饭 ${i}`);
  const page = ledger.entries({ ...leapRange, page: 2 });
  assert.equal(page.items.length, 5); assert.equal(page.totals.count, 25); assert.equal(page.totals.total_cents, 2525);
  assert.equal(page.daily[0].expense_cents, 2525);
  const filter = { ...leapRange, category_id: expense, q: '午饭 2', direction: 'expense' };
  assert.equal(ledger.entries(filter).totals.count, 6);
  assert.equal(ledger.stats(filter).total_cents, 606);
  assert.equal(ledger.csv(filter).trim().split('\r\n').length, 7);
  add('2', '2024-02-29', expense, '=HYPERLINK("bad")\n中文,备注');
  const csv = ledger.csv({ ...leapRange, q: '=HYPERLINK' });
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes('"\'=HYPERLINK(""bad"")\n中文,备注"'));
  assert.equal(ledger.entries({ ...leapRange, q: "' OR 1=1 --" }).totals.count, 0);
});

test('empty summaries never divide by zero', t => {
  const { ledger } = fixture(t);
  const stats = ledger.stats(leapRange);
  assert.equal(stats.count, 0); assert.equal(stats.total_cents, 0); assert.equal(stats.average_entry_cents, null);
  assert.equal(stats.average_day_cents, 0); assert.deepEqual(stats.categories, []);
  assert.equal(stats.series.length, 3);
});

test('daily backup precedes first mutation, is reused, and retains only 30 daily files', t => {
  let today = '2024-01-01';
  const { ledger, add } = fixture(t, { today: () => today });
  add('1'); add('2');
  assert.equal(ledger.backups().length, 1);
  const before = new DatabaseSync(ledger.backupPath(ledger.backups()[0].name), { readOnly: true });
  assert.equal(before.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 0); before.close();
  for (let i = 2; i <= 32; i++) { today = new Date(Date.UTC(2024, 0, i)).toISOString().slice(0, 10); add('1'); }
  const files = ledger.backups();
  assert.equal(files.length, 30); assert.ok(!files.some(b => b.name === 'daily-2024-01-01.sqlite'));
});

test('backup restoration is complete, preserves a previous snapshot, and rejects corrupt or incompatible input', t => {
  const { ledger, add, dir, expense } = fixture(t);
  add('1.25');
  const snapshot = ledger.backup();
  const bytes = readFileSync(snapshot.path);
  add('2.50'); ledger.saveCategory({ name: '新分类', direction: 'expense' });
  const restored = ledger.restore(bytes);
  assert.equal(restored.entries, 1); assert.equal(restored.categories, 15);
  assert.equal(ledger.stats(leapRange).total_cents, 125);
  const previous = new DatabaseSync(ledger.backupPath(restored.previous_backup), { readOnly: true });
  assert.equal(previous.prepare('SELECT SUM(amount_cents) AS total FROM entries').get().total, 375); previous.close();
  const nextId = add('3'); assert.ok(nextId > 1);
  const total = ledger.stats(leapRange).total_cents;
  assert.throws(() => ledger.restore(Buffer.from('not a database')));
  const corrupt = Buffer.from(bytes); corrupt.fill(0, 100, 300);
  assert.throws(() => ledger.restore(corrupt));
  const altered = new DatabaseSync(snapshot.path); altered.exec('PRAGMA user_version = 999'); altered.close();
  assert.throws(() => ledger.restore(readFileSync(snapshot.path)), /不兼容/);
  assert.equal(ledger.stats(leapRange).total_cents, total);
  assert.equal(ledger.categories().find(c => c.id === expense).name, '餐饮');
  assert.ok(dir.endsWith(path.basename(dir)));
});

test('persisted entries survive closing and reopening the app', t => {
  const dir = directory(t);
  let ledger = openLedger(dir);
  ledger.saveEntry({ date: '2024-02-29', category_id: ledger.categories()[0].id, amount: '8.88', note: '重新打开' });
  ledger.close(); ledger = openLedger(dir);
  assert.equal(ledger.entries(leapRange).totals.total_cents, 888);
  assert.equal(ledger.entries(leapRange).items[0].note, '重新打开'); ledger.close(); remove(dir);
});

test('local HTTP API validates origin/token and serves offline assets, exports and backups', async t => {
  const dir = directory(t);
  const { app, ledger } = createApp(dir);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); ledger.close(); remove(dir); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const bootstrap = await (await fetch(`${url}/api/bootstrap`)).json();
  assert.equal((await (await fetch(`${url}/api/status`)).json()).path, ledger.filename);
  assert.equal(await runningLedger(url, ledger.filename), true);
  await assert.rejects(runningLedger(url, path.join(dir, 'another.sqlite')), /其他位置/);
  const input = { date: '2024-02-29', category_id: bootstrap.categories[0].id, amount: '0.10', note: '<script>alert(1)</script>' };
  const headers = { 'Content-Type': 'application/json', 'X-Ledger-Token': bootstrap.token, Origin: url };
  assert.equal((await fetch(`${url}/api/entries`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).status, 403);
  assert.equal((await fetch(`${url}/api/entries`, { method: 'POST', headers: { ...headers, Origin: 'https://example.com' }, body: JSON.stringify(input) })).status, 403);
  const wrongHostStatus = await new Promise((resolve, reject) => {
    const request = http.get(`${url}/api/status`, { headers: { Host: 'attacker.invalid' } }, response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
  });
  assert.equal(wrongHostStatus, 403);
  assert.equal((await fetch(`${url}/api/entries`, { method: 'POST', headers, body: JSON.stringify(input) })).status, 201);
  assert.equal((await fetch(`${url}/api/entries`, { method: 'POST', headers, body: 'null' })).status, 400);
  assert.equal((await fetch(`${url}/api/entries`, { method: 'POST', headers, body: '{' })).status, 400);
  const page = await fetch(url); assert.equal(page.status, 200); assert.ok(page.headers.get('content-security-policy').includes("script-src 'self'"));
  assert.equal((await fetch(`${url}/vendor/echarts.min.js`)).status, 200);
  const csv = await (await fetch(`${url}/api/export?${new URLSearchParams(leapRange)}`)).text(); assert.match(csv, /0.10/);
  const backup = await (await fetch(`${url}/api/backups`, { method: 'POST', headers, body: '{}' })).json();
  const bytes = await (await fetch(`${url}/api/backups/${backup.name}`)).arrayBuffer();
  assert.equal((await fetch(`${url}/api/restore`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: bytes })).status, 200);
});

test('migration preserves source, all records and backups; existing targets win and failures never create an empty ledger', t => {
  const dir = directory(t);
  t.after(() => remove(dir));
  const legacy = path.join(dir, 'legacy');
  const target = path.join(dir, 'portable');
  const source = openLedger(legacy);
  const categories = source.categories();
  source.saveEntry({ date: '2024-02-29', category_id: categories.find(c => c.direction === 'income').id, amount: '500', note: '收入' });
  source.saveEntry({ date: '2024-02-29', category_id: categories.find(c => c.direction === 'expense').id, amount: '128', note: '支出' });
  source.backup();
  const expected = source.entries(leapRange);
  const expectedCategories = source.categories();
  source.close();
  const original = readFileSync(path.join(legacy, 'ledger.sqlite'));
  prepareDataDirectory(target, legacy);
  const migrated = openLedger(target);
  try {
    assert.deepEqual(migrated.entries(leapRange), expected);
    assert.deepEqual(migrated.categories(), expectedCategories);
  } finally { migrated.close(); }
  assert.deepEqual(readFileSync(path.join(legacy, 'ledger.sqlite')), original);
  for (const name of readdirSync(path.join(legacy, 'backups'))) assert.deepEqual(readFileSync(path.join(target, 'backups', name)), readFileSync(path.join(legacy, 'backups', name)));
  assert.ok(existsSync(path.join(target, 'logs')));
  const existing = readFileSync(path.join(target, 'ledger.sqlite'));
  writeFileSync(path.join(legacy, 'ledger.sqlite'), 'corrupt');
  prepareDataDirectory(target, legacy);
  assert.deepEqual(readFileSync(path.join(target, 'ledger.sqlite')), existing);
  const failed = path.join(dir, 'failed');
  assert.throws(() => prepareDataDirectory(failed, legacy), /停止启动/);
  assert.ok(!existsSync(path.join(failed, 'ledger.sqlite')));
  assert.ok(!readdirSync(failed).some(name => name.startsWith('.migration-')));
  const blocked = path.join(dir, 'blocked');
  writeFileSync(blocked, 'not a directory');
  assert.throws(() => prepareDataDirectory(blocked, legacy), /不可写/);
  writeFileSync(path.join(legacy, 'ledger.sqlite'), original);
  const conflict = path.join(dir, 'conflict');
  mkdirSync(path.join(conflict, 'backups'), { recursive: true });
  const backupName = readdirSync(path.join(legacy, 'backups'))[0];
  writeFileSync(path.join(conflict, 'backups', backupName), 'keep this backup');
  assert.throws(() => prepareDataDirectory(conflict, legacy), /同名文件冲突/);
  assert.ok(!existsSync(path.join(conflict, 'ledger.sqlite')));
  assert.equal(readFileSync(path.join(conflict, 'backups', backupName), 'utf8'), 'keep this backup');
  const fresh = path.join(dir, 'fresh');
  prepareDataDirectory(fresh, path.join(dir, 'missing'));
  assert.ok(!existsSync(path.join(fresh, 'ledger.sqlite')));
});
