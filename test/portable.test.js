import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import path from 'node:path';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { openLedger } from '../db.js';

const exec = promisify(execFile);
test('portable Start.cmd migrates beside itself, checks paths, survives moves and preserves data on upgrade', { timeout: 120000 }, async t => {
  const project = path.resolve('.');
  const bundle = path.join(project, 'dist/LocalLedger-Windows');
  const cache = path.join(project, '.cache/portable'); mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(path.join(cache, '独立账本 with spaces-'));
  let folder = path.join(dir, 'first');
  const appdata = path.join(dir, 'AppData');
  const legacy = openLedger(path.join(appdata, 'LocalLedger'), { today: () => '2024-03-05' });
  const date = '2024-02-29';
  legacy.saveEntry({ date, category_id: legacy.categories()[0].id, amount: '0.30', note: '迁移记录' });
  const product = legacy.saveInvestmentProduct({ name: '便携基金', type: '基金', purchase_date: '2024-02-28', initial_amount: '10000' });
  legacy.saveCapitalChange(product, { date, amount: '5000' });
  legacy.saveInvestmentReturns({ date, items: [{ product_id: product, amount: '-3.50', note: '理财迁移记录' }] });
  legacy.saveRecurringRule(product, { enabled: true, start_date: '2024-03-04', amount: '25', weekdays: [1,2] });
  legacy.saveRecurringRule(product, { enabled: false });
  const snapshot = legacy.backup();
  legacy.close();
  const sourceBytes = readFileSync(path.join(appdata, 'LocalLedger', 'ledger.sqlite'));
  const programOnly = source => !['ledger.sqlite', 'backups', 'logs'].includes(path.basename(source)) && !path.basename(source).startsWith('ledger.sqlite-');
  cpSync(bundle, folder, { recursive: true, filter: programOnly });
  const mock = http.createServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ app: 'local-ledger' })); });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const port = mock.address().port;
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, LOCALAPPDATA: appdata, LEDGER_PORT: String(port) };
  delete env.LEDGER_DATA_DIR;
  const launch = (extra = {}) => exec(path.join(folder, 'runtime/node.exe'), [path.join(folder, 'scripts/launch.js'), '--no-browser'], { cwd: dir, env: { ...env, ...extra }, windowsHide: true });
  const start = () => exec(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${path.join(folder, 'Start.cmd')}" --no-browser"`], { cwd: project, env: { ...env, LEDGER_DATA_DIR: path.join(dir, 'must-not-be-used') }, windowsHide: true, windowsVerbatimArguments: true, timeout: 20000 });
  async function stop() {
    let bootstrap;
    try { bootstrap = await (await fetch(`${url}/api/bootstrap`, { signal: AbortSignal.timeout(500) })).json(); }
    catch { return; }
    assert.ok(bootstrap.token, 'Only stop the server started by this test');
    await fetch(`${url}/api/shutdown`, { method: 'POST', headers: { 'X-Ledger-Token': bootstrap.token, 'Content-Type': 'application/json' }, body: '{}' });
    for (let i = 0; i < 30; i++) { await delay(100); try { await fetch(`${url}/api/status`, { signal: AbortSignal.timeout(200) }); } catch { return; } }
    throw new Error('Server did not exit');
  }
  t.after(async () => {
    if (mock.listening) await new Promise(resolve => mock.close(resolve));
    await stop();
    assert.ok(path.resolve(dir).startsWith(cache + path.sep)); rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(launch(), error => /旧版本/.test(error.stderr));
  assert.ok(!existsSync(path.join(folder, 'ledger.sqlite')));
  await new Promise(resolve => mock.close(resolve));
  await start();
  assert.equal((await (await fetch(`${url}/api/status`)).json()).path, path.join(folder, 'ledger.sqlite'));
  assert.deepEqual(readFileSync(path.join(appdata, 'LocalLedger', 'ledger.sqlite')), sourceBytes);
  assert.deepEqual(readFileSync(path.join(folder, 'backups', snapshot.name)), readFileSync(snapshot.path));
  assert.ok(existsSync(path.join(folder, 'logs/server.log')));
  assert.ok(!existsSync(path.join(dir, 'must-not-be-used')));
  assert.equal((await fetch(`${url}/vendor/echarts.min.js`)).status, 200);
  for (const name of ['SourceHanSansCN-VF.otf.woff2', 'BebasNeue-Regular.ttf', 'SourceHanSans-LICENSE.txt', 'BebasNeue-OFL.txt']) {
    const fontResponse = await fetch(`${url}/fonts/${name}`);
    assert.equal(fontResponse.status, 200, `Bundled font resource is missing: ${name}`);
    assert.deepEqual(Buffer.from(await fontResponse.arrayBuffer()), readFileSync(path.join(project, 'public/fonts', name)));
  }
  const packageDependencies = await exec(path.join(folder, 'runtime/node.exe'), ['--input-type=module', '-e', "console.log(import.meta.resolve('express'))"], { cwd: folder, env, windowsHide: true });
  assert.ok(decodeURI(packageDependencies.stdout).replaceAll('/', '\\').includes(folder + '\\node_modules\\express'));
  const bootstrap = await (await fetch(`${url}/api/bootstrap`)).json();
  await start();
  assert.equal((await (await fetch(`${url}/api/bootstrap`)).json()).token, bootstrap.token);
  const wrong = path.join(dir, 'wrong');
  await assert.rejects(launch({ LEDGER_DATA_DIR: wrong }), error => /其他位置/.test(error.stderr));
  await assert.rejects(exec(path.join(folder, 'runtime/node.exe'), [path.join(folder, 'server.js')], { cwd: dir, env: { ...env, LEDGER_DATA_DIR: wrong }, windowsHide: true }), error => /其他位置/.test(error.stderr));
  assert.ok(!existsSync(path.join(wrong, 'ledger.sqlite')));
  const response = await fetch(`${url}/api/entries`, { method: 'POST', headers: { 'X-Ledger-Token': bootstrap.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ date, category_id: bootstrap.categories[0].id, amount: '0.70', note: '便携运行' }) });
  assert.equal(response.status, 201);
  await stop();
  const moved = path.join(dir, '移动后的账本');
  assert.ok([folder, moved].every(value => path.resolve(value).startsWith(dir + path.sep)));
  renameSync(folder, moved); folder = moved;
  const dataBytes = readFileSync(path.join(folder, 'ledger.sqlite'));
  const backupBytes = readFileSync(path.join(folder, 'backups', snapshot.name));
  const logBytes = readFileSync(path.join(folder, 'logs/server.log'));
  cpSync(bundle, folder, { recursive: true, filter: programOnly });
  assert.deepEqual(readFileSync(path.join(folder, 'ledger.sqlite')), dataBytes);
  assert.deepEqual(readFileSync(path.join(folder, 'backups', snapshot.name)), backupBytes);
  assert.deepEqual(readFileSync(path.join(folder, 'logs/server.log')), logBytes);
  writeFileSync(path.join(appdata, 'LocalLedger', 'ledger.sqlite'), 'invalid legacy must not replace the current ledger');
  await start();
  assert.equal((await (await fetch(`${url}/api/data`)).json()).path, path.join(folder, 'ledger.sqlite'));
  const entries = await (await fetch(`${url}/api/entries?from=2024-02-29&to=2024-02-29`)).json();
  assert.equal(entries.totals.count, 2); assert.equal(entries.totals.total_cents, 100);
  assert.equal(entries.items[0].note, '便携运行');
  const investments = await (await fetch(`${url}/api/investments/stats?from=${date}&to=${date}`)).json();
  assert.equal(investments.products[0].name, '便携基金');
  const recurringUrl = `${url}/api/investments/products/${product}/recurring`;
  assert.equal((await (await fetch(recurringUrl)).json()).amount_cents, 2500);
  assert.deepEqual(await (await fetch(recurringUrl + '/pending')).json(), [{ date: '2024-03-04', amount_cents: 2500 }]);
  assert.equal(investments.holding_cost_cents, 1500000);
  assert.equal(investments.holding_profit_cents, -350);
  assert.equal(investments.missing, 1);
  assert.equal(investments.holding_return_percent, null);
  assert.match(await (await fetch(url)).text(), /page-investments/);
});
