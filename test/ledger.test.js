import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import { openLedger, parseMoney, parseSignedMoney, validDate, inspectLedger } from '../db.js';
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

test('holding returns follow dated cost, preserve profit after redemption and reject invalid corrections', t => {
  assert.equal(parseSignedMoney('-0.20') + parseSignedMoney('+0.10'), -10);
  assert.equal(parseSignedMoney('-0'), 0);
  for (const value of ['1e3', '0.001', 'NaN', '1000000000', '--1', '', 1, null]) assert.throws(() => parseSignedMoney(value));
  const { ledger } = fixture(t, { today: () => '2024-03-02' });
  const input = { name: '稳健理财', type: '银行理财', purchase_date: '2024-02-28', initial_amount: '10000' };
  const product = ledger.saveInvestmentProduct(input);
  const change = ledger.saveCapitalChange(product, { date: '2024-02-29', amount: '10000' });
  const addReturn = (date, amount) => ledger.saveInvestmentReturns({ date, items: [{ product_id: product, amount }] });
  addReturn('2024-02-28', '300'); addReturn('2024-02-29', '0'); addReturn('2024-03-01', '0');
  const at = date => ledger.investmentStats({ from: date, to: date });
  assert.equal(at('2024-02-27').products[0].asset_amount_cents, 0);
  assert.equal(at('2024-02-28').products[0].asset_amount_cents, 1030000);
  assert.equal(at('2024-02-29').products[0].asset_amount_cents, 2030000);
  assert.equal(at('2024-02-28').holding_return_percent, 3);
  assert.equal(at('2024-02-29').holding_cost_cents, 2000000);
  assert.equal(at('2024-02-29').holding_return_percent, 1.5);
  assert.equal(ledger.investmentReturns({ date: '2024-02-29' }).items[0].holding_return_percent, 1.5);
  const partial = ledger.saveCapitalChange(product, { date: '2024-03-01', amount: '-15000' });
  assert.equal(at('2024-03-01').products[0].asset_amount_cents, 530000);
  assert.equal(at('2024-03-01').holding_return_percent, 6);
  const withdrawal = ledger.saveCapitalChange(product, { date: '2024-03-02', amount: '-5000' });
  assert.equal(ledger.investmentProducts()[0].status, '已清仓');
  assert.equal(at('2024-03-02').products[0].asset_amount_cents, 0);
  assert.equal(at('2024-03-02').holding_profit_cents, 30000);
  assert.equal(at('2024-03-02').holding_return_percent, null);
  assert.match(at('2024-03-02').holding_return_reason, /成本为零/);
  assert.equal(at('2024-03-03').series[0].amount_cents, 30000);
  assert.equal(at('2024-02-29').products[0].status, '持有中');
  assert.equal(at('2024-03-02').expected, 3);
  assert.throws(() => ledger.deleteCapitalChange(product, change), /不能为负/);
  assert.throws(() => ledger.saveInvestmentProduct({ ...input, initial_amount: '9000' }, product), /不能为负/);
  assert.throws(() => ledger.saveCapitalChange(product, { date: '2024-02-27', amount: '1' }), /不能早于/);
  assert.throws(() => ledger.saveInvestmentProduct({ ...input, purchase_date: '2024-02-29', initial_amount: '15000' }, product), /买入日期/);
  assert.throws(() => ledger.deleteInvestmentProduct(product), /不能删除/);
  ledger.deleteCapitalChange(product, withdrawal); ledger.deleteCapitalChange(product, partial);
  ledger.saveCapitalChange(product, { date: '2024-02-29', amount: '5000' }, change);
  assert.equal(at('2024-02-29').holding_return_percent, 2);
  ledger.deleteCapitalChange(product, change);
  ledger.saveInvestmentProduct({ ...input, initial_amount: '15000' }, product);
  assert.equal(at('2024-02-28').holding_return_percent, 2);
  const unused = ledger.saveInvestmentProduct({ ...input, name: '录错的产品' });
  ledger.deleteInvestmentProduct(unused); assert.equal(ledger.investmentProducts().length, 1);
});

test('cumulative charts include the prefix, propagate historical gaps and share daily holding metrics', t => {
  const { ledger } = fixture(t);
  const product = ledger.saveInvestmentProduct({ name: '累计基金', type: '基金', purchase_date: '2024-02-28', initial_amount: '10000' });
  for (const [date, amount] of [['2024-02-28', '100'], ['2024-02-29', '-30'], ['2024-03-01', '20']]) ledger.saveInvestmentReturns({ date, items: [{ product_id: product, amount }] });
  const full = ledger.investmentStats(leapRange);
  const partial = ledger.investmentStats({ from: '2024-02-29', to: '2024-03-01' });
  assert.deepEqual(full.series.map(d => d.amount_cents), [10000, 7000, 9000]);
  assert.deepEqual(partial.series.map(d => d.amount_cents), [7000, 9000]);
  for (const key of ['holding_profit_cents', 'holding_cost_cents', 'holding_return_percent', 'expected', 'recorded']) assert.equal(full[key], partial[key]);
  assert.equal(partial.holding_profit_cents, 9000); assert.ok(Math.abs(partial.holding_return_percent - 0.9) < 1e-10);
  const detail = ledger.investmentReturns({ date: '2024-02-29' }).items[0];
  assert.equal(detail.amount_cents, -3000); assert.equal(detail.holding_profit_cents, 7000);
  assert.ok(Math.abs(detail.holding_return_percent - 0.7) < 1e-10);
  assert.equal('annualized_percent' in detail, false); assert.equal('capital_days_cents' in full, false);
  ledger.deleteInvestmentReturn(product, '2024-02-28');
  let stats = ledger.investmentStats({ from: '2024-02-29', to: '2024-03-01' });
  assert.deepEqual(stats.series.map(d => d.amount_cents), [null, null]);
  assert.equal(stats.holding_profit_cents, -1000); assert.equal(stats.missing, 1); assert.equal(stats.holding_return_percent, null);
  assert.equal(stats.series[0].daily_missing, 0); assert.equal(stats.series[0].daily_profit_cents, -3000);
  ledger.saveInvestmentReturns({ date: '2024-02-28', items: [{ product_id: product, amount: '0' }] });
  stats = ledger.investmentStats(leapRange);
  assert.deepEqual(stats.series.map(d => d.amount_cents), [0, -3000, -1000]);
  assert.equal(ledger.investmentStats({ from: '2024-02-27', to: '2024-02-27' }).series[0].amount_cents, null);
});

test('investment gaps, zero returns, portfolio aggregation and zero-capital earnings stay distinct', t => {
  const { ledger } = fixture(t, { today: () => '2024-03-02' });
  const first = ledger.saveInvestmentProduct({ name: '基金 A', type: '基金', purchase_date: '2024-02-28', initial_amount: '10000' });
  const second = ledger.saveInvestmentProduct({ name: '股票 B', type: '股票', purchase_date: '2024-02-29', initial_amount: '20000' });
  const save = (date, product_id, amount) => ledger.saveInvestmentReturns({ date, items: [{ product_id, amount }] });
  save('2024-02-28', first, '1'); save('2024-02-29', first, '-1');
  let stats = ledger.investmentStats(leapRange);
  assert.equal(stats.expected, 5); assert.equal(stats.recorded, 2); assert.equal(stats.missing, 3);
  assert.deepEqual(stats.series.map(d => d.amount_cents), [100, null, null]);
  assert.equal(stats.holding_return_percent, null); assert.match(stats.holding_return_reason, /补齐/);
  assert.equal(stats.series[1].daily_profit_cents, -100);
  assert.equal(ledger.investmentStats({ from: '2024-02-28', to: '2024-02-29', type: '基金' }).holding_return_percent, 0);
  assert.equal(ledger.investmentStats({ ...leapRange, product_id: second }).products.length, 1);
  save('2024-02-29', second, '0'); save('2024-03-01', first, '0'); save('2024-03-01', second, '-2');
  stats = ledger.investmentStats(leapRange);
  assert.equal(stats.missing, 0); assert.equal(stats.holding_profit_cents, -200);
  assert.equal(stats.holding_cost_cents, 3000000); assert.equal(stats.holding_return_percent, -200 / 3000000 * 100);
  assert.equal(ledger.investmentReturns({ date: '2024-02-29', product_id: second }).items[0].amount_cents, 0);
  save('2024-02-29', second, '3'); assert.equal(ledger.investmentProducts().find(p => p.id === second).return_count, 2);
  ledger.deleteInvestmentReturn(second, '2024-02-29'); assert.equal(ledger.investmentStats(leapRange).missing, 1);
  assert.throws(() => ledger.saveInvestmentReturns({ date: '2024-02-29', items: [{ product_id: first, amount: '999' }, { product_id: second, amount: 'bad' }] }));
  assert.equal(ledger.investmentReturns({ date: '2024-02-29', product_id: first }).items[0].amount_cents, -100);
  assert.throws(() => save('2024-02-28', second, '1'), /早于/);
  assert.throws(() => ledger.saveInvestmentReturns({ date: '2024-02-29', items: [{ product_id: first, amount: '1' }, { product_id: first, amount: '2' }] }), /重复/);
  save('2024-02-29', second, '0');
  ledger.saveCapitalChange(first, { date: '2024-03-02', amount: '-10000' });
  save('2024-03-02', second, '1');
  stats = ledger.investmentStats({ from: '2024-03-02', to: '2024-03-02' });
  assert.equal(stats.holding_return_percent, -100 / 2000000 * 100);
  ledger.saveCapitalChange(second, { date: '2024-03-02', amount: '-20000' });
  save('2024-03-02', first, '1'); save('2024-03-02', second, '-1');
  stats = ledger.investmentStats({ from: '2024-03-02', to: '2024-03-02' });
  assert.equal(stats.holding_profit_cents, -200); assert.equal(stats.expected, 5);
  assert.equal(stats.holding_return_percent, null); assert.match(stats.holding_return_reason, /成本为零/);
  assert.equal(ledger.investmentReturns({ date: '2024-02-27' }).items.length, 0);
  assert.equal(ledger.investmentStats({ from: '2024-03-03', to: '2024-03-03' }).expected, 5);
  assert.throws(() => ledger.investmentStats({ from: '2024-03-02', to: '2024-03-01' }));
});

test('long holding histories count missing days without multiplying cost by days', t => {
  const { ledger } = fixture(t);
  for (let i = 0; i < 3; i++) ledger.saveInvestmentProduct({ name: `边界 ${i}`, type: '其他', purchase_date: '1900-01-01', initial_amount: '999999999.99' });
  const stats = ledger.investmentStats({ from: '1999-12-31', to: '1999-12-31' });
  assert.equal(stats.holding_cost_cents, 299999999997); assert.equal(stats.expected, 36524 * 3);
  assert.equal(stats.missing, stats.expected); assert.equal(stats.holding_return_percent, null);
});

test('v1 upgrade and v1/v2 restores preserve all investment data and validate corrupt histories', t => {
  const dir = directory(t); t.after(() => remove(dir));
  let ledger = openLedger(dir);
  ledger.saveEntry({ date: '2024-02-29', amount: '1', category_id: ledger.categories()[0].id });
  const oldBackup = ledger.backup(); ledger.close();
  // Build a genuine v1 fixture without depending on a user's ledger or an older executable.
  for (const filename of [oldBackup.path, path.join(dir, 'ledger.sqlite')]) {
    const v1 = new DatabaseSync(filename);
    v1.exec('DROP TABLE investment_recurring_periods; DROP TABLE investment_recurring_rules; DROP TABLE investment_daily_returns; DROP TABLE investment_capital_changes; DROP TABLE investment_products; PRAGMA user_version = 1;'); v1.close();
  }
  const before = readFileSync(path.join(dir, 'ledger.sqlite'));
  ledger = openLedger(dir);
  assert.equal(ledger.investmentProducts().length, 0);
  const upgrade = ledger.backups().find(b => b.name.startsWith('before-upgrade-'));
  assert.ok(upgrade); const check = new DatabaseSync(ledger.backupPath(upgrade.name), { readOnly: true });
  assert.equal(inspectLedger(check).version, 1); check.close();
  assert.notDeepEqual(readFileSync(path.join(dir, 'ledger.sqlite')), before);
  const p = ledger.saveInvestmentProduct({ name: '迁移基金', type: '基金', purchase_date: '2024-02-28', initial_amount: '10000' });
  ledger.saveCapitalChange(p, { date: '2024-02-29', amount: '10000' });
  ledger.saveInvestmentReturns({ date: '2024-02-29', items: [{ product_id: p, amount: '-12.34', note: '保留收益' }] });
  const modern = ledger.backup(); const bytes = readFileSync(modern.path);
  ledger.close(); ledger = openLedger(dir);
  assert.equal(ledger.investmentReturns({ date: '2024-02-29' }).items[0].amount_cents, -1234);
  const modernStats = ledger.investmentStats(leapRange);
  const restoredOld = ledger.restore(readFileSync(oldBackup.path));
  assert.equal(restoredOld.products, 0); assert.equal(ledger.investmentProducts().length, 0);
  assert.equal(ledger.entries(leapRange).totals.total_cents, 100);
  ledger.restore(bytes); assert.deepEqual(ledger.investmentStats(leapRange), modernStats);
  const corrupt = new DatabaseSync(modern.path);
  corrupt.exec('PRAGMA ignore_check_constraints = ON; UPDATE investment_capital_changes SET amount_cents = -2000001;'); corrupt.close();
  assert.throws(() => ledger.restore(readFileSync(modern.path)), /内容无效/);
  assert.deepEqual(ledger.investmentStats(leapRange), modernStats);
  ledger.close();
  const target = path.join(dir, 'migrated'); prepareDataDirectory(target, dir);
  const migrated = openLedger(target);
  assert.deepEqual(migrated.investmentStats(leapRange), modernStats); migrated.close();
});

test('weekly contributions reconcile offline dates, preserve decisions and restart without duplicates', t => {
  const dir = directory(t);
  let date = '2024-02-29'; // Thursday, the rule starts on Friday.
  const open = () => openLedger(dir, { today: () => date });
  let ledger = open();
  t.after(() => { ledger.close(); remove(dir); });
  const product = ledger.saveInvestmentProduct({ name: '定投基金', type: '基金', purchase_date: date, initial_amount: '100' });
  const rule = { enabled: true, amount: '1.25', start_date: '2024-03-01', weekdays: [1,2,3,4,5] };
  for (const bad of [{ weekdays: [] }, { weekdays: [8] }, { amount: '-1' }, { start_date: '2024-02-01' }]) {
    assert.throws(() => ledger.saveRecurringRule(product, { ...rule, ...bad }));
  }
  ledger.saveRecurringRule(product, rule); ledger.close();
  date = '2024-03-05'; ledger = open(); ledger.checkContributions();
  const pending = () => ledger.pendingPeriods(product).map(p => p.date);
  const history = () => ledger.capitalHistory(product);
  const cost = day => ledger.investmentStats({ from: day, to: day }).holding_cost_cents;
  assert.deepEqual(pending(), ['2024-03-04','2024-03-01']);
  assert.equal(history().total, 1); assert.equal(history().items[0].scheduled_date, date);
  assert.equal(cost('2024-03-04'), 10000); assert.equal(cost(date), 10125);
  const backup = readFileSync(ledger.backup().path);
  const resolve = (action, dates) => ledger.resolvePeriods(product, { action, dates });
  assert.throws(() => resolve('post', ['2024-03-01','2024-03-03']));
  assert.equal(history().total, 1);
  resolve('post', ['2024-03-01']); resolve('skip', ['2024-03-04']); resolve('post', ['2024-03-01']);
  assert.equal(cost('2024-03-01'), 10125); assert.equal(cost(date), 10250);
  const confirmed = readFileSync(ledger.backup().path);
  ledger.restore(backup); assert.deepEqual(pending(), ['2024-03-04','2024-03-01']);
  ledger.restore(confirmed); assert.deepEqual(pending(), []); assert.equal(history().total, 2);
  const posted = history().items[0];
  ledger.saveCapitalChange(product, { amount: '2', date: posted.date }, posted.id);
  assert.equal(history().items[0].scheduled_date, date);
  ledger.deleteCapitalChange(product, posted.id); ledger.close(); ledger = open();
  assert.equal(history().total, 1); assert.deepEqual(pending(), []);
  date = '2024-03-07';
  ledger.saveRecurringRule(product, { ...rule, amount: '3' });
  assert.equal(history().items[0].amount_cents, 125);
  assert.deepEqual(ledger.pendingPeriods(product).map(p => p.amount_cents), [125]);
  date = '2024-03-08'; ledger.checkContributions();
  assert.equal(history().items[0].amount_cents, 300);
  ledger.saveRecurringRule(product, { enabled: false });
  date = '2024-03-12'; ledger.checkContributions(); ledger.saveRecurringRule(product, rule);
  assert.deepEqual(pending(), ['2024-03-06']);
  assert.equal(history().items[0].date, date);
  for (let i = 0; i < 5; i++) ledger.saveCapitalChange(product, { amount: '1', date });
  const first = history(); const second = ledger.capitalHistory(product, 5);
  assert.equal(first.items.length, 5); assert.equal(first.total, 9);
  assert.equal(second.items.length, 4); assert.ok(first.items[4].id > second.items[0].id);
  ledger.saveCapitalChange(product, { date: '2024-03-01', amount: '2' }, second.items.at(-1).id);
  assert.equal(ledger.capitalHistory(product, 5).items.at(-1).date, '2024-03-01');
});

test('v2 upgrade and restore preserve manual principal and start with empty rules', t => {
  const dir = directory(t); let ledger = openLedger(dir);
  t.after(() => { ledger.close(); remove(dir); });
  const p = ledger.saveInvestmentProduct({ name: '基金', type: '基金', purchase_date: '2024-02-28', initial_amount: '1' });
  ledger.saveCapitalChange(p, { amount: '5', date: '2024-03-01' });
  ledger.close();
  const filename = path.join(dir, 'ledger.sqlite'); const v2 = new DatabaseSync(filename);
  v2.exec('DROP TABLE investment_recurring_periods; DROP TABLE investment_recurring_rules; PRAGMA user_version = 2'); v2.close();
  const bytes = readFileSync(filename); ledger = openLedger(dir);
  const upgrade = ledger.backups().find(b => b.name.startsWith('before-upgrade-'));
  const before = new DatabaseSync(ledger.backupPath(upgrade.name), { readOnly: true });
  assert.equal(inspectLedger(before).version, 2); before.close();
  ledger.saveRecurringRule(p, { enabled: true, weekdays: [1], amount: '3', start_date: '2099-01-01' });
  ledger.restore(bytes);
  assert.equal(ledger.recurringSettings(p), null); assert.equal(ledger.capitalHistory(p).items[0].scheduled_date, null);
  assert.equal(ledger.capitalHistory(p).items[0].amount_cents, 500);
});

test('investment HTTP CRUD, write token and batch errors use the existing local API boundary', async t => {
  const dir = directory(t); const { app, ledger } = createApp(dir);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); ledger.close(); remove(dir); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const { token } = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'Content-Type': 'application/json', 'X-Ledger-Token': token };
  const input = { name: '<script>product</script>', type: '基金', purchase_date: '2024-02-28', initial_amount: '10000' };
  const post = (route, body, method = 'POST') => fetch(`${url}/api/investments${route}`, { method, headers, body: JSON.stringify(body) });
  assert.equal((await fetch(`${url}/api/investments/products`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).status, 403);
  const response = await post('/products', input); assert.equal(response.status, 201); const { id: product } = await response.json();
  const ruleUrl = `/products/${product}/recurring`;
  assert.equal((await post(ruleUrl, { enabled: true, start_date: '2099-01-01', weekdays: [1], amount: '3' }, 'PUT')).status, 200);
  assert.deepEqual((await (await fetch(url + '/api/investments' + ruleUrl)).json()).weekdays, [1]);
  assert.equal((await post(ruleUrl + '/pending', { action: 'skip', dates: ['2099-01-01'] })).status, 404);
  assert.equal((await post(ruleUrl, { enabled: false }, 'PUT')).status, 200);
  const change = await (await post(`/products/${product}/capital-changes`, { date: '2024-02-29', amount: '10000' })).json();
  assert.equal((await post(`/products/${product}/capital-changes/${change.id}`, { date: '2024-02-29', amount: '5000' }, 'PUT')).status, 200);
  assert.equal((await post('/returns', { date: '2024-02-29', items: [{ product_id: product, amount: '-1' }] }, 'PUT')).status, 200);
  assert.equal((await post('/returns', { date: '2024-02-29', items: [{ product_id: product, amount: 'NaN' }] }, 'PUT')).status, 400);
  const stats = await (await fetch(`${url}/api/investments/stats?from=2024-02-29&to=2024-02-29`)).json();
  assert.equal(stats.series[0].amount_cents, null);
  assert.equal(stats.series[0].daily_profit_cents, -100); assert.equal(stats.holding_profit_cents, -100);
  assert.equal((await post('/products/999999', input, 'PUT')).status, 404);
  assert.equal((await fetch(`${url}/api/investments/returns/${product}/2024-02-29`, { method: 'DELETE', headers })).status, 200);
  assert.equal((await fetch(`${url}/api/investments/products/${product}/capital-changes/${change.id}`, { method: 'DELETE', headers })).status, 200);
  assert.equal((await fetch(`${url}/api/investments/products/${product}`, { method: 'DELETE', headers })).status, 200);
});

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
