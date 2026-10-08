import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync, existsSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const APP_ID = 0x4c4c4544;
const MAX_CENTS = 99999999999;
const DAY = 86400000;
const CATEGORIES = {
  expense: ['餐饮', '交通', '购物', '居住', '生活缴费', '医疗', '学习', '娱乐', '人情往来', '其他支出'],
  income: ['工资', '奖金', '兼职', '投资收益', '其他收入'],
};

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function monthRange(date = new Date()) {
  return { from: localDate(new Date(date.getFullYear(), date.getMonth(), 1)), to: localDate(new Date(date.getFullYear(), date.getMonth() + 1, 0)) };
}
export function validDate(value) {
  if (typeof value !== 'string' || !/^(19|[2-9]\d)\d{2}-\d{2}-\d{2}$/.test(value)) throw new InputError('请输入有效日期（1900 年及以后）');
  const stamp = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value) throw new InputError('日期不存在');
  return value;
}
export function parseMoney(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(value.trim())) throw new InputError('金额必须是大于零、最多两位小数的数字');
  const [whole, fraction = ''] = value.trim().split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_CENTS) throw new InputError('金额须在 0.01 至 999,999,999.99 元之间');
  return cents;
}
function id(value) {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new InputError('编号无效');
  return Number(value);
}
function text(value, max, label, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new InputError(`${label}${required ? '不能为空且' : ''}最多 ${max} 个字符`);
  return value.trim();
}
function direction(value) {
  if (!['income', 'expense'].includes(value)) throw new InputError('请选择收入或支出');
  return value;
}
function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new InputError(`${label}无效`);
  return value;
}

export function inspectLedger(db) {
  db.exec('PRAGMA trusted_schema = OFF;');
  if (db.prepare('PRAGMA application_id').get().application_id !== APP_ID || db.prepare('PRAGMA user_version').get().user_version !== 1) throw new Error('version');
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('integrity');
  const objects = db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
  if (objects.some(o => !['table', 'index'].includes(o.type)) || objects.filter(o => o.type === 'table').map(o => o.name).sort().join(',') !== 'categories,entries') throw new Error('schema');
  const cats = db.prepare('SELECT id, name, direction, sort_order, active FROM categories ORDER BY id').all();
  const records = db.prepare('SELECT id, date, category_id, amount_cents, note, created_at, updated_at FROM entries ORDER BY id').all();
  const catIds = new Set();
  const catNames = new Set();
  for (const c of cats) {
    id(c.id); text(c.name, 40, '分类名称', true); direction(c.direction); integer(c.sort_order, 0, 1000000, '排序'); integer(c.active, 0, 1, '分类状态');
    const key = `${c.direction}:${c.name.trim()}`;
    if (c.name !== c.name.trim() || catIds.has(c.id) || catNames.has(key)) throw new Error('categories');
    catIds.add(c.id); catNames.add(key);
  }
  const entryIds = new Set();
  for (const e of records) {
    id(e.id); validDate(e.date); integer(e.amount_cents, 1, MAX_CENTS, '金额'); text(e.note, 500, '备注');
    if (!catIds.has(e.category_id) || entryIds.has(e.id) || typeof e.created_at !== 'string' || typeof e.updated_at !== 'string' || !Number.isFinite(Date.parse(e.created_at)) || !Number.isFinite(Date.parse(e.updated_at))) throw new Error('entries');
    entryIds.add(e.id);
  }
  return { cats, records };
}

export function openLedger(directory, { today = () => localDate() } = {}) {
  mkdirSync(directory, { recursive: true });
  const filename = path.join(realpathSync(directory), 'ledger.sqlite');
  const backupDir = path.join(directory, 'backups');
  mkdirSync(backupDir, { recursive: true });
  const db = new DatabaseSync(filename, { timeout: 5000 });
  db.exec('PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const appId = db.prepare('PRAGMA application_id').get().application_id;
  if (version === 0 && db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get().n === 0) {
    db.exec(`BEGIN;
      CREATE TABLE categories (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 40),
        direction TEXT NOT NULL CHECK(direction IN ('income', 'expense')),
        sort_order INTEGER NOT NULL CHECK(sort_order >= 0), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
        UNIQUE(direction, name)
      ) STRICT;
      CREATE TABLE entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id),
        amount_cents INTEGER NOT NULL CHECK(amount_cents > 0 AND amount_cents <= ${MAX_CENTS}),
        note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 500), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX entries_date ON entries(date DESC, id DESC);
      CREATE INDEX entries_category_date ON entries(category_id, date);
      PRAGMA application_id = ${APP_ID}; PRAGMA user_version = 1;`);
    for (const [kind, names] of Object.entries(CATEGORIES)) names.forEach((name, index) => db.prepare('INSERT INTO categories(name, direction, sort_order) VALUES (?, ?, ?)').run(name, kind, index));
    db.exec('COMMIT');
  } else if (version !== 1 || appId !== APP_ID) {
    db.close();
    throw new Error('账本格式或版本不兼容，请保留原文件并使用对应版本的程序');
  }

  function backups() {
    return readdirSync(backupDir).filter(name => /^(daily|manual|before-restore)-[\w.-]+\.sqlite$/.test(name)).map(name => {
      const info = statSync(path.join(backupDir, name));
      return { name, size: info.size, created_at: info.mtime.toISOString(), kind: name.startsWith('daily-') ? '自动备份' : name.startsWith('manual-') ? '手动备份' : '恢复前备份' };
    }).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  function backup(kind = 'manual') {
    const suffix = kind === 'daily' ? today() : `${today()}-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const name = `${kind}-${suffix}.sqlite`;
    const target = path.join(backupDir, name);
    if (!existsSync(target)) {
      // ponytail: synchronous snapshots suit a personal ledger; move to SQLite backup() if snapshots visibly delay writes.
      try { db.prepare('VACUUM INTO ?').run(target); }
      catch (error) { if (existsSync(target)) unlinkSync(target); throw error; }
    }
    if (kind === 'daily') {
      backups().filter(item => item.name.startsWith('daily-')).sort((a, b) => b.name.localeCompare(a.name)).slice(30).forEach(item => unlinkSync(path.join(backupDir, item.name)));
    }
    return { name, path: target };
  }
  function mutate(fn) {
    backup('daily');
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function categories() {
    return db.prepare('SELECT c.*, (SELECT COUNT(*) FROM entries WHERE category_id = c.id) AS entry_count FROM categories c ORDER BY direction, sort_order, id').all();
  }
  function saveCategory(input, categoryId) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('分类内容无效');
    const name = text(input.name, 40, '分类名称', true);
    const existing = categoryId ? db.prepare('SELECT * FROM categories WHERE id = ?').get(id(categoryId)) : null;
    if (categoryId && !existing) throw new InputError('分类不存在', 404);
    const kind = existing?.direction ?? direction(input.direction);
    if (existing && input.direction && input.direction !== kind) throw new InputError('分类的收支方向不能修改');
    if (db.prepare('SELECT id FROM categories WHERE direction = ? AND name = ? AND id != ?').get(kind, name, existing?.id ?? 0)) throw new InputError('同一收支方向下已存在这个分类');
    const active = input.active === undefined ? (existing?.active ?? 1) : integer(input.active, 0, 1, '分类状态');
    const sortOrder = input.sort_order === undefined ? (existing?.sort_order ?? db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM categories WHERE direction = ?').get(kind).n) : integer(input.sort_order, 0, 1000000, '排序');
    return mutate(() => {
      if (existing) { db.prepare('UPDATE categories SET name = ?, sort_order = ?, active = ? WHERE id = ?').run(name, sortOrder, active, existing.id); return existing.id; }
      return Number(db.prepare('INSERT INTO categories(name, direction, sort_order, active) VALUES (?, ?, ?, ?)').run(name, kind, sortOrder, active).lastInsertRowid);
    });
  }
  function deleteCategory(categoryId) {
    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(id(categoryId));
    if (!cat) throw new InputError('分类不存在', 404);
    if (db.prepare('SELECT id FROM entries WHERE category_id = ? LIMIT 1').get(cat.id)) throw new InputError('这个分类已有流水，请改用停用');
    mutate(() => db.prepare('DELETE FROM categories WHERE id = ?').run(cat.id));
  }
  function saveEntry(input, entryId) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('记录内容无效');
    const existing = entryId ? db.prepare('SELECT * FROM entries WHERE id = ?').get(id(entryId)) : null;
    if (entryId && !existing) throw new InputError('记录不存在', 404);
    const date = validDate(input.date);
    const categoryId = id(input.category_id);
    const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
    if (!category || (!category.active && existing?.category_id !== categoryId)) throw new InputError('请选择有效的启用分类');
    const amount = parseMoney(input.amount);
    const note = text(input.note ?? '', 500, '备注');
    const now = new Date().toISOString();
    return mutate(() => {
      if (existing) { db.prepare('UPDATE entries SET date = ?, category_id = ?, amount_cents = ?, note = ?, updated_at = ? WHERE id = ?').run(date, categoryId, amount, note, now, existing.id); return existing.id; }
      return Number(db.prepare('INSERT INTO entries(date, category_id, amount_cents, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(date, categoryId, amount, note, now, now).lastInsertRowid);
    });
  }
  function deleteEntry(entryId) {
    if (!db.prepare('SELECT id FROM entries WHERE id = ?').get(id(entryId))) throw new InputError('记录不存在', 404);
    mutate(() => db.prepare('DELETE FROM entries WHERE id = ?').run(Number(entryId)));
  }
  function filters(input = {}) {
    const defaults = monthRange();
    const from = validDate(input.from || defaults.from);
    const to = validDate(input.to || defaults.to);
    const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
    if (days <= 0 || days > 36600) throw new InputError('开始日期不能晚于结束日期，范围最多 100 年');
    const clauses = ['e.date >= ?', 'e.date <= ?'];
    const args = [from, to];
    const kind = input.direction ? direction(input.direction) : '';
    if (kind) { clauses.push('c.direction = ?'); args.push(kind); }
    const categoryId = input.category_id ? id(input.category_id) : null;
    if (categoryId) { clauses.push('e.category_id = ?'); args.push(categoryId); }
    const q = text(input.q ?? '', 500, '搜索内容');
    if (q) { clauses.push('instr(lower(e.note), lower(?)) > 0'); args.push(q); }
    return { from, to, days, direction: kind, category_id: categoryId, q, sql: `FROM entries e JOIN categories c ON c.id = e.category_id WHERE ${clauses.join(' AND ')}`, args };
  }
  function summary(f) {
    return db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(e.amount_cents), 0) AS total_cents,
      COALESCE(SUM(CASE WHEN c.direction = 'income' THEN e.amount_cents ELSE 0 END), 0) AS income_cents,
      COALESCE(SUM(CASE WHEN c.direction = 'expense' THEN e.amount_cents ELSE 0 END), 0) AS expense_cents,
      COALESCE(MAX(e.amount_cents), 0) AS max_cents ${f.sql}`).get(...f.args);
  }
  function rows(f, page, pageSize) {
    const sql = `SELECT e.*, c.name AS category_name, c.direction, c.active AS category_active ${f.sql} ORDER BY e.date DESC, e.id DESC`;
    return page ? db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...f.args, pageSize, (page - 1) * pageSize) : db.prepare(sql).all(...f.args);
  }
  function entries(input = {}) {
    const f = filters(input);
    const page = integer(Number(input.page || 1), 1, 10000000, '页码');
    const pageSize = integer(Number(input.page_size || 20), 1, 100, '每页数量');
    const totals = summary(f);
    const daily = db.prepare(`SELECT e.date, SUM(CASE WHEN c.direction = 'income' THEN e.amount_cents ELSE 0 END) AS income_cents, SUM(CASE WHEN c.direction = 'expense' THEN e.amount_cents ELSE 0 END) AS expense_cents ${f.sql} GROUP BY e.date`).all(...f.args);
    return { items: rows(f, page, pageSize), totals, daily, page, page_size: pageSize, pages: Math.max(1, Math.ceil(totals.count / pageSize)) };
  }
  function stats(input = {}) {
    const f = filters({ ...input, direction: input.direction || 'expense' });
    const grain = input.grain || 'day';
    if (!['day', 'month'].includes(grain)) throw new InputError('统计粒度无效');
    const totals = summary(f);
    const periods = db.prepare(`SELECT ${grain === 'month' ? 'substr(e.date, 1, 7)' : 'e.date'} AS period, SUM(e.amount_cents) AS amount_cents ${f.sql} GROUP BY period ORDER BY period`).all(...f.args);
    const amounts = new Map(periods.map(row => [row.period, row.amount_cents]));
    const keys = new Set();
    for (let stamp = Date.parse(f.from); stamp <= Date.parse(f.to); stamp += DAY) keys.add(new Date(stamp).toISOString().slice(0, grain === 'month' ? 7 : 10));
    const groups = db.prepare(`SELECT c.id, c.name, SUM(e.amount_cents) AS amount_cents, COUNT(*) AS count ${f.sql} GROUP BY c.id ORDER BY amount_cents DESC, c.id`).all(...f.args);
    return { ...totals, days: f.days, average_day_cents: Math.round(totals.total_cents / f.days), average_entry_cents: totals.count ? Math.round(totals.total_cents / totals.count) : null,
      series: [...keys].map(period => ({ period, amount_cents: amounts.get(period) ?? 0 })), categories: groups, direction: f.direction };
  }
  function csv(input = {}) {
    const f = filters(input);
    const cell = value => {
      let s = String(value);
      if (/^[\s]*[=+@-]/.test(s) || /^[\t\r\n]/.test(s)) s = `'${s}`;
      return `"${s.replaceAll('"', '""')}"`;
    };
    const lines = [['日期', '方向', '分类', '金额（元）', '备注'], ...rows(f).map(row => [row.date, row.direction === 'income' ? '收入' : '支出', row.category_name, (row.amount_cents / 100).toFixed(2), row.note])];
    return '\uFEFF' + lines.map(line => line.map(cell).join(',')).join('\r\n') + '\r\n';
  }
  function restore(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 100 || buffer.length > 20 * 1024 * 1024 || buffer.subarray(0, 16).toString('binary') !== 'SQLite format 3\0') throw new InputError('请选择有效的账本备份文件（最多 20 MB）');
    const temp = path.join(directory, `.restore-${randomUUID()}.sqlite`);
    let source;
    let cats;
    let records;
    try {
      writeFileSync(temp, buffer, { flag: 'wx' });
      source = new DatabaseSync(temp, { readOnly: true });
      ({ cats, records } = inspectLedger(source));
    } catch { throw new InputError('备份已损坏、内容无效或版本不兼容，现有账本未更改'); }
    finally { source?.close(); if (existsSync(temp)) unlinkSync(temp); }
    const saved = backup('before-restore');
    mutate(() => {
      db.exec('DELETE FROM entries; DELETE FROM categories; DELETE FROM sqlite_sequence WHERE name = \'entries\';');
      const insertCat = db.prepare('INSERT INTO categories(id, name, direction, sort_order, active) VALUES (?, ?, ?, ?, ?)');
      const insertEntry = db.prepare('INSERT INTO entries(id, date, category_id, amount_cents, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const c of cats) insertCat.run(c.id, c.name, c.direction, c.sort_order, c.active);
      for (const e of records) insertEntry.run(e.id, e.date, e.category_id, e.amount_cents, e.note, e.created_at, e.updated_at);
    });
    return { categories: cats.length, entries: records.length, previous_backup: saved.name };
  }
  function backupPath(name) {
    if (!backups().some(item => item.name === name)) throw new InputError('备份不存在', 404);
    return path.join(backupDir, name);
  }
  return { filename, categories, saveCategory, deleteCategory, saveEntry, deleteEntry, entries, stats, csv, backup, backups, backupPath, restore, close: () => db.close() };
}

