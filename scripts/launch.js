import { spawn } from 'node:child_process';
import { mkdirSync, openSync, closeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { dataDirectory as directory, ledgerPath, runningLedger } from '../storage.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = Number(process.env.LEDGER_PORT || 17653);
const url = `http://127.0.0.1:${port}`;
const running = () => runningLedger(url, ledgerPath(directory));
try {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('本地端口设置无效');
  if (!await running()) {
    const logs = path.join(directory, 'logs');
    mkdirSync(logs, { recursive: true });
    const out = openSync(path.join(logs, 'server.log'), 'a');
    const err = openSync(path.join(logs, 'error.log'), 'a');
    let child;
    try { child = spawn(process.execPath, [path.join(root, 'server.js')], { cwd: root, env: { ...process.env, LEDGER_DATA_DIR: directory }, detached: true, windowsHide: true, stdio: ['ignore', out, err] }); }
    finally { closeSync(out); closeSync(err); }
    let spawnError;
    child.on('error', error => { spawnError = error; });
    child.unref();
    let ready = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      await delay(300);
      if (await running()) { ready = true; break; }
      if (spawnError || child.exitCode !== null) break;
    }
    if (!ready) throw new Error(`无法启动账本，迁移校验失败、目录不可写或端口 ${port} 被占用。详细信息：${path.join(logs, 'error.log')}`);
  }
  if (!process.argv.includes('--no-browser')) {
    const child = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [url], { detached: true, windowsHide: true, stdio: 'ignore' });
    child.on('error', () => console.log(`请在浏览器中打开 ${url}`)); child.unref();
  }
  console.log(`本地账本：${url}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
