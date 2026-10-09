import { DatabaseSync } from 'node:sqlite';
import { constants, copyFileSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { inspectLedger } from './db.js';

const root = path.dirname(fileURLToPath(import.meta.url));
export const dataDirectory = path.resolve(process.env.LEDGER_DATA_DIR || root);
const legacyDirectory = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'LocalLedger');

function exists(filename) {
  try { statSync(filename); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
export function ledgerPath(directory) {
  return path.join(exists(directory) ? realpathSync(directory) : path.resolve(directory), 'ledger.sqlite');
}
export async function runningLedger(url, filename) {
  let response;
  try { response = await fetch(`${url}/api/status`, { signal: AbortSignal.timeout(1500) }); }
  catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    throw new Error(`无法确认本地端口状态，请检查 ${url} 后重试`, { cause: error });
  }
  let status;
  try { status = await response.json(); } catch { /* An occupied port must never be treated as a new ledger. */ }
  if (!response.ok || status?.app !== 'local-ledger') throw new Error(`本地端口已被其他程序占用：${url}`);
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (!status.path || normalize(status.path) !== normalize(filename)) {
    throw new Error(`该端口正在运行其他位置或旧版本的账本（${status.path || '未提供账本路径'}）。请先退出原实例，再使用此启动器。目标账本：${filename}`);
  }
  return true;
}

export function prepareDataDirectory(directory, legacy = legacyDirectory) {
  const filename = path.join(directory, 'ledger.sqlite');
  const backupDir = path.join(directory, 'backups');
  let temp;
  let source;
  let snapshot;
  try {
    for (const folder of [directory, backupDir, path.join(directory, 'logs')]) {
      mkdirSync(folder, { recursive: true });
      const probe = path.join(folder, `.write-${randomUUID()}`);
      closeSync(openSync(probe, 'wx')); unlinkSync(probe);
    }
    if (exists(filename)) {
      closeSync(openSync(filename, 'r+'));
      return;
    }
    const original = path.join(legacy, 'ledger.sqlite');
    if (!exists(original)) return;
    temp = path.join(directory, `.migration-${randomUUID()}.sqlite`);
    source = new DatabaseSync(original, { readOnly: true, timeout: 5000 });
    const before = inspectLedger(source);
    source.prepare('VACUUM INTO ?').run(temp);
    snapshot = new DatabaseSync(temp, { readOnly: true });
    if (JSON.stringify(before) !== JSON.stringify(inspectLedger(snapshot))) throw new Error('迁移前后流水、分类或理财数据不一致，请先退出旧实例');
    snapshot.close(); snapshot = undefined;
    source.close(); source = undefined;
    const oldBackups = path.join(legacy, 'backups');
    if (exists(oldBackups)) for (const entry of readdirSync(oldBackups, { withFileTypes: true })) {
      if (!entry.isFile()) throw new Error(`备份目录中存在无法迁移的项目：${entry.name}`);
      const from = path.join(oldBackups, entry.name);
      const to = path.join(backupDir, entry.name);
      if (!exists(to)) {
        copyFileSync(from, to, constants.COPYFILE_EXCL);
        const info = statSync(from); utimesSync(to, info.atime, info.mtime);
      }
      if (!readFileSync(from).equals(readFileSync(to))) throw new Error(`历史备份校验失败或同名文件冲突：${entry.name}`);
    }
    // Publish only after the snapshot and every historical backup have been verified.
    copyFileSync(temp, filename, constants.COPYFILE_EXCL);
    console.log(`旧账本已迁移至 ${filename}；原账本和历史备份仍保留在 ${legacy}`);
  } catch (error) {
    throw new Error(`账本目录不可写或迁移校验失败，已停止启动，未回退到旧目录。目标：${directory}。原因：${error.message}`, { cause: error });
  } finally {
    snapshot?.close(); source?.close();
    if (temp && exists(temp)) unlinkSync(temp);
  }
}
