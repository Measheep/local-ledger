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

export function parseSignedMoney(value) {
  if (typeof value !== 'string' || !/^[+-]?\d{1,9}(\.\d{1,2})?$/.test(value.trim())) throw new InputError('金额须为最多两位小数的数字，可填写负数或零');
  const raw = value.trim();
  const [whole, fraction = ''] = raw.replace(/^[+-]/, '').split('.');
  const cents = (Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) * (raw.startsWith('-') ? -1 : 1);
  integer(cents, -MAX_CENTS, MAX_CENTS, '金额');
  return cents || 0;
}
function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('提交内容无效');
  return input;
}
function safeSum(a, b) {
  const value = a + b;
  if (!Number.isSafeInteger(value)) throw new InputError('累计金额超出安全计算范围，请缩小统计范围');
  return value;
}
function capitalSchedule(product, changes) {
  const days = new Map([[product.purchase_date, product.initial_cents]]);
  for (const c of changes) {
    validDate(c.date); integer(c.amount_cents, -MAX_CENTS, MAX_CENTS, '本金变动'); text(c.note, 500, '备注');
    if (!c.amount_cents || c.date < product.purchase_date) throw new InputError('本金变动须非零，且不能早于买入日期');
    days.set(c.date, safeSum(days.get(c.date) || 0, c.amount_cents));
  }
  let principal = 0;
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, amount]) => {
    principal = safeSum(principal, amount);
    if (principal < 0) throw new InputError(`${date} 的本金不能为负，请检查追加、赎回或初始本金`);
    return { date, principal_cents: principal };
  });
}
function principalOn(schedule, date) {
  let principal = 0;
  for (const point of schedule) { if (point.date > date) break; principal = point.principal_cents; }
  return principal;
}
function holdingReturn(profit, cost, missing) {
  const reason = missing ? '买入以来的收益尚未补齐' : cost <= 0 ? '持有成本为零' : null;
  return { holding_return_percent: reason ? null : profit / cost * 100, holding_return_reason: reason };
}

export function inspectLedger(db) {
  db.exec('PRAGMA trusted_schema = OFF;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (db.prepare('PRAGMA application_id').get().application_id !== APP_ID || ![1, 2, 3].includes(version)) throw new Error('version');
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('integrity');
  const objects = db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
  let tables = 'categories,entries';
  if (version >= 2) tables += ',investment_capital_changes,investment_daily_returns,investment_products';
  if (version >= 3) tables += ',investment_recurring_periods,investment_recurring_rules';
  if (objects.some(o => !['table', 'index'].includes(o.type)) || objects.filter(o => o.type === 'table').map(o => o.name).sort().join(',') !== tables) throw new Error('schema');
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
  const products = version >= 2 ? db.prepare('SELECT id, name, type, purchase_date, initial_cents, note FROM investment_products ORDER BY id').all() : [];
  const capitalChanges = version >= 2 ? db.prepare('SELECT id, product_id, date, amount_cents, note FROM investment_capital_changes ORDER BY id').all() : [];
  const returns = version >= 2 ? db.prepare('SELECT product_id, date, amount_cents, note FROM investment_daily_returns ORDER BY product_id, date').all() : [];
  const productMap = new Map();
  for (const p of products) {
    id(p.id); text(p.name, 80, '产品名称', true); text(p.type, 40, '产品类型', true); validDate(p.purchase_date); integer(p.initial_cents, 1, MAX_CENTS, '初始本金'); text(p.note, 500, '备注');
    if (productMap.has(p.id) || p.name !== p.name.trim() || p.type !== p.type.trim()) throw new Error('products');
    productMap.set(p.id, p);
  }
  const changesByProduct = new Map(products.map(p => [p.id, []]));
  const changeIds = new Set();
  for (const c of capitalChanges) {
    id(c.id); id(c.product_id);
    if (!productMap.has(c.product_id) || changeIds.has(c.id)) throw new Error('capital changes');
    changeIds.add(c.id); changesByProduct.get(c.product_id).push(c);
  }
  for (const p of products) capitalSchedule(p, changesByProduct.get(p.id));
  const returnKeys = new Set();
  for (const r of returns) {
    id(r.product_id); validDate(r.date); integer(r.amount_cents, -MAX_CENTS, MAX_CENTS, '收益'); text(r.note, 500, '备注');
    const p = productMap.get(r.product_id);
    const key = `${r.product_id}:${r.date}`;
    if (!p || r.date < p.purchase_date || returnKeys.has(key)) throw new Error('returns');
    returnKeys.add(key);
  }
  const rules = version >= 3 ? db.prepare('SELECT product_id, start_date, amount_cents, weekdays, enabled, checked_through FROM investment_recurring_rules ORDER BY product_id').all() : [];
  const periods = version >= 3 ? db.prepare('SELECT product_id, date, amount_cents, status, change_id FROM investment_recurring_periods ORDER BY product_id, date').all() : [];
  const ruleMap = new Map();
  for (const rule of rules) {
    const product = productMap.get(rule.product_id);
    validDate(rule.start_date); validDate(rule.checked_through);
    integer(rule.amount_cents, 1, MAX_CENTS, '定投金额'); integer(rule.weekdays, 1, 127, '定投星期'); integer(rule.enabled, 0, 1, '定投状态');
    if (!product || ruleMap.has(product.id) || rule.start_date < product.purchase_date) throw new Error('recurring rule');
    ruleMap.set(product.id, rule);
  }
  const changeProducts = new Map(capitalChanges.map(c => [c.id, c.product_id]));
  const linked = new Set(); const periodKeys = new Set();
  for (const period of periods) {
    const rule = ruleMap.get(period.product_id);
    validDate(period.date); integer(period.amount_cents, 1, MAX_CENTS, '定投金额');
    const key = `${period.product_id}:${period.date}`;
    if (!rule || period.date < productMap.get(period.product_id).purchase_date || period.date > rule.checked_through || periodKeys.has(key) || !['pending', 'posted', 'skipped'].includes(period.status)) throw new Error('recurring period');
    periodKeys.add(key);
    if (period.change_id !== null) {
      if (period.status !== 'posted' || changeProducts.get(period.change_id) !== period.product_id || linked.has(period.change_id)) throw new Error('recurring capital change');
      linked.add(period.change_id);
    }
  }
  return { version, cats, records, products, capitalChanges, returns, rules, periods };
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
  } else if (![1, 2, 3].includes(version) || appId !== APP_ID) {
    db.close();
    throw new Error('账本格式或版本不兼容，请保留原文件并使用对应版本的程序');
  }

  if (version < 3) {
    try {
      if (version > 0) { inspectLedger(db); backup('before-upgrade'); }
      db.exec('BEGIN IMMEDIATE');
      if (version < 2) db.exec(`
        CREATE TABLE investment_products (
          id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
          type TEXT NOT NULL CHECK(length(trim(type)) BETWEEN 1 AND 40), purchase_date TEXT NOT NULL,
          initial_cents INTEGER NOT NULL CHECK(initial_cents BETWEEN 1 AND ${MAX_CENTS}), note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 500)
        ) STRICT;
        CREATE TABLE investment_capital_changes (
          id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL REFERENCES investment_products(id), date TEXT NOT NULL,
          amount_cents INTEGER NOT NULL CHECK(amount_cents != 0 AND amount_cents BETWEEN -${MAX_CENTS} AND ${MAX_CENTS}), note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 500)
        ) STRICT;
        CREATE INDEX investment_capital_date ON investment_capital_changes(product_id, date);
        CREATE TABLE investment_daily_returns (
          product_id INTEGER NOT NULL REFERENCES investment_products(id), date TEXT NOT NULL,
          amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN -${MAX_CENTS} AND ${MAX_CENTS}), note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 500),
          PRIMARY KEY(product_id, date)
        ) STRICT;
      `);
      db.exec(`CREATE TABLE investment_recurring_rules (
          product_id INTEGER PRIMARY KEY REFERENCES investment_products(id) ON DELETE CASCADE,
          start_date TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 1 AND ${MAX_CENTS}),
          weekdays INTEGER NOT NULL CHECK(weekdays BETWEEN 1 AND 127), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), checked_through TEXT NOT NULL
        ) STRICT;
        CREATE TABLE investment_recurring_periods (
          product_id INTEGER NOT NULL REFERENCES investment_recurring_rules(product_id), date TEXT NOT NULL,
          amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 1 AND ${MAX_CENTS}),
          status TEXT NOT NULL CHECK(status IN ('pending','posted','skipped')),
          change_id INTEGER UNIQUE REFERENCES investment_capital_changes(id) ON DELETE SET NULL,
          CHECK(change_id IS NULL OR status = 'posted'), PRIMARY KEY(product_id,date)
        ) STRICT;
        PRAGMA user_version = 3;
        COMMIT;`);
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close(); throw error;
    }
  }

  function backups() {
    return readdirSync(backupDir).filter(name => /^(daily|manual|before-restore|before-upgrade)-[\w.-]+\.sqlite$/.test(name)).map(name => {
      const info = statSync(path.join(backupDir, name));
      return { name, size: info.size, created_at: info.mtime.toISOString(), kind: name.startsWith('daily-') ? '自动备份' : name.startsWith('manual-') ? '手动备份' : name.startsWith('before-upgrade-') ? '升级前备份' : '恢复前备份' };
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
  function investmentProduct(productId) {
    const product = db.prepare('SELECT * FROM investment_products WHERE id = ?').get(id(productId));
    if (!product) throw new InputError('理财产品不存在', 404);
    return product;
  }
  function capitalChanges(productId) {
    investmentProduct(productId);
    return db.prepare('SELECT * FROM investment_capital_changes WHERE product_id = ? ORDER BY date, id').all(Number(productId));
  }
  function capitalHistory(productId, offset = 0) {
    const p = investmentProduct(productId);
    const start = integer(Number(offset), 0, Number.MAX_SAFE_INTEGER, '记录位置');
    const total = db.prepare('SELECT COUNT(*) AS n FROM investment_capital_changes WHERE product_id = ?').get(p.id).n;
    const items = db.prepare(`SELECT c.*, period.date AS scheduled_date FROM investment_capital_changes c
      LEFT JOIN investment_recurring_periods period ON period.change_id = c.id
      WHERE c.product_id = ? ORDER BY c.date DESC, c.id DESC LIMIT 5 OFFSET ?`).all(p.id, start);
    return { total, items };
  }
  function recurringSettings(productId) {
    const p = investmentProduct(productId);
    const rule = db.prepare('SELECT * FROM investment_recurring_rules WHERE product_id = ?').get(p.id);
    return rule ? { ...rule, enabled: Boolean(rule.enabled), weekdays: [1,2,3,4,5,6,7].filter(day => rule.weekdays & (1 << (day - 1))) } : null;
  }
  function pendingPeriods(productId) {
    const p = investmentProduct(productId);
    return db.prepare("SELECT date, amount_cents FROM investment_recurring_periods WHERE product_id = ? AND status = 'pending' ORDER BY date DESC LIMIT 100").all(p.id);
  }
  function postContribution(productId, date, cents) {
    return Number(db.prepare("INSERT INTO investment_capital_changes(product_id,date,amount_cents,note) VALUES (?,?,?,'')").run(productId, date, cents).lastInsertRowid);
  }
  // Called inside the same transaction as the rule cursor and any capital writes.
  function settleRule(rule, fromStamp, through) {
    const end = Date.parse(through);
    const insert = db.prepare(`INSERT INTO investment_recurring_periods(product_id,date,amount_cents,status)
      VALUES (?,?,?,?) ON CONFLICT(product_id,date) DO NOTHING`);
    const link = db.prepare('UPDATE investment_recurring_periods SET change_id = ? WHERE product_id = ? AND date = ?');
    for (let stamp = Math.max(Date.parse(rule.start_date), fromStamp); stamp <= end; stamp += DAY) {
      const day = new Date(stamp);
      if (!(rule.weekdays & (1 << ((day.getUTCDay() + 6) % 7)))) continue;
      const date = day.toISOString().slice(0, 10);
      const automatic = stamp === end;
      const inserted = insert.run(rule.product_id, date, rule.amount_cents, automatic ? 'posted' : 'pending').changes;
      if (automatic && inserted) {
        link.run(postContribution(rule.product_id, date, rule.amount_cents), rule.product_id, date);
        capitalSchedule(investmentProduct(rule.product_id), capitalChanges(rule.product_id));
      }
    }
    db.prepare('UPDATE investment_recurring_rules SET checked_through = MAX(checked_through, ?) WHERE product_id = ?').run(through, rule.product_id);
  }
  function settleDue(through) {
    const rules = db.prepare('SELECT * FROM investment_recurring_rules WHERE enabled = 1 AND checked_through < ?').all(through);
    for (const rule of rules) settleRule(rule, Date.parse(rule.checked_through) + DAY, through);
  }
  function checkContributions() {
    const through = today();
    if (db.prepare('SELECT 1 FROM investment_recurring_rules WHERE enabled = 1 AND checked_through < ? LIMIT 1').get(through)) mutate(() => settleDue(through));
  }
  function saveRecurringRule(productId, input) {
    object(input);
    const p = investmentProduct(productId);
    if (typeof input.enabled !== 'boolean') throw new InputError('请选择定投状态');
    const date = today();
    return mutate(() => {
      const old = db.prepare('SELECT * FROM investment_recurring_rules WHERE product_id = ?').get(p.id);
      if (old?.enabled && old.checked_through < date) settleRule(old, Date.parse(old.checked_through) + DAY, date);
      if (!input.enabled) {
        db.prepare('UPDATE investment_recurring_rules SET enabled = 0 WHERE product_id = ?').run(p.id);
        return;
      }
      const start = validDate(input.start_date);
      if (start < p.purchase_date) throw new InputError('定投开始日期不能早于买入日期');
      const amount = parseMoney(input.amount);
      if (!Array.isArray(input.weekdays) || !input.weekdays.length || input.weekdays.length > 7) throw new InputError('请至少选择一个定投星期');
      const weekdays = input.weekdays.reduce((mask, day) => mask | (1 << (integer(day, 1, 7, '定投星期') - 1)), 0);
      db.prepare(`INSERT INTO investment_recurring_rules(product_id,start_date,amount_cents,weekdays,enabled,checked_through)
        VALUES (?,?,?,?,1,?) ON CONFLICT(product_id) DO UPDATE SET start_date=excluded.start_date, amount_cents=excluded.amount_cents,
        weekdays=excluded.weekdays, enabled=1, checked_through=MAX(checked_through,excluded.checked_through)`).run(p.id, start, amount, weekdays, date);
      if (!old || (!old.enabled && old.checked_through <= date)) {
        settleRule({ product_id: p.id, start_date: start, amount_cents: amount, weekdays }, Date.parse(old ? date : start), date);
      }
    });
  }
  function resolvePeriods(productId, input) {
    const p = investmentProduct(productId);
    object(input);
    if (!['post', 'skip'].includes(input.action) || !Array.isArray(input.dates) || !input.dates.length || input.dates.length > 100) throw new InputError('请选择 1 至 100 期定投及处理方式');
    const dates = [...new Set(input.dates.map(validDate))];
    mutate(() => {
      for (const date of dates) {
        const period = db.prepare('SELECT * FROM investment_recurring_periods WHERE product_id = ? AND date = ?').get(p.id, date);
        if (!period) throw new InputError('定投记录不存在', 404);
        if (period.status !== 'pending') continue;
        const post = input.action === 'post';
        const changeId = post ? postContribution(p.id, date, period.amount_cents) : null;
        db.prepare('UPDATE investment_recurring_periods SET status = ?, change_id = ? WHERE product_id = ? AND date = ?').run(post ? 'posted' : 'skipped', changeId, p.id, date);
      }
      if (input.action === 'post') capitalSchedule(p, capitalChanges(p.id));
    });
  }
  function investmentProducts() {
    const changes = db.prepare('SELECT * FROM investment_capital_changes ORDER BY date, id').all();
    const byProduct = new Map();
    for (const c of changes) {
      if (!byProduct.has(c.product_id)) byProduct.set(c.product_id, []);
      byProduct.get(c.product_id).push(c);
    }
    return db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM investment_daily_returns WHERE product_id = p.id) AS return_count,
      (SELECT COUNT(*) FROM investment_capital_changes WHERE product_id = p.id) AS change_count,
      (SELECT COUNT(*) FROM investment_recurring_periods WHERE product_id = p.id AND status = 'pending') AS pending_count,
      EXISTS(SELECT 1 FROM investment_recurring_periods WHERE product_id = p.id) AS has_periods,
      EXISTS(SELECT 1 FROM investment_recurring_rules WHERE product_id = p.id AND enabled = 1) AS recurring_enabled
      FROM investment_products p ORDER BY p.id`).all().map(p => {
      const schedule = capitalSchedule(p, byProduct.get(p.id) || []);
      const current = principalOn(schedule, today());
      return { ...p, can_delete: !p.return_count && !p.change_count && !p.has_periods && !p.recurring_enabled, current_principal_cents: current, status: p.purchase_date > today() ? '待买入' : current === 0 ? '已清仓' : '持有中' };
    });
  }
  function saveInvestmentProduct(input, productId) {
    object(input);
    const existing = productId ? investmentProduct(productId) : null;
    const p = { name: text(input.name, 80, '产品名称', true), type: text(input.type, 40, '产品类型', true),
      purchase_date: validDate(input.purchase_date), initial_cents: parseMoney(input.initial_amount), note: text(input.note ?? '', 500, '备注') };
    if (existing) {
      capitalSchedule(p, capitalChanges(existing.id));
      if (db.prepare('SELECT 1 FROM investment_recurring_rules WHERE product_id = ? AND start_date < ? UNION ALL SELECT 1 FROM investment_recurring_periods WHERE product_id = ? AND date < ? LIMIT 1').get(existing.id, p.purchase_date, existing.id, p.purchase_date)) throw new InputError('买入日期不能晚于已有定投日期');
      if (db.prepare('SELECT 1 FROM investment_daily_returns WHERE product_id = ? AND date < ? LIMIT 1').get(existing.id, p.purchase_date)) throw new InputError('买入日期不能晚于已有收益日期');
    }
    return mutate(() => {
      if (existing) {
        db.prepare('UPDATE investment_products SET name = ?, type = ?, purchase_date = ?, initial_cents = ?, note = ? WHERE id = ?').run(p.name, p.type, p.purchase_date, p.initial_cents, p.note, existing.id);
        return existing.id;
      }
      return Number(db.prepare('INSERT INTO investment_products(name, type, purchase_date, initial_cents, note) VALUES (?, ?, ?, ?, ?)').run(p.name, p.type, p.purchase_date, p.initial_cents, p.note).lastInsertRowid);
    });
  }
  function deleteInvestmentProduct(productId) {
    const p = investmentProduct(productId);
    if (db.prepare('SELECT 1 FROM investment_recurring_rules WHERE product_id = ? AND enabled = 1 UNION ALL SELECT 1 FROM investment_recurring_periods WHERE product_id = ? LIMIT 1').get(p.id, p.id)) throw new InputError('产品有定投规则或定投记录，不能删除');
    if (db.prepare('SELECT 1 FROM investment_daily_returns WHERE product_id = ? LIMIT 1').get(p.id) || capitalChanges(p.id).length) throw new InputError('产品已有收益或本金变动，不能删除；清仓后会保留历史');
    mutate(() => db.prepare('DELETE FROM investment_products WHERE id = ?').run(p.id));
  }
  function saveCapitalChange(productId, input, changeId) {
    object(input);
    const p = investmentProduct(productId);
    const changes = capitalChanges(p.id);
    const existing = changeId ? changes.find(c => c.id === id(changeId)) : null;
    if (changeId && !existing) throw new InputError('本金变动不存在', 404);
    const change = { date: validDate(input.date), amount_cents: parseSignedMoney(input.amount), note: text(input.note ?? '', 500, '备注') };
    capitalSchedule(p, [...changes.filter(c => c.id !== existing?.id), change]);
    return mutate(() => {
      if (existing) {
        db.prepare('UPDATE investment_capital_changes SET date = ?, amount_cents = ?, note = ? WHERE id = ?').run(change.date, change.amount_cents, change.note, existing.id);
        return existing.id;
      }
      return Number(db.prepare('INSERT INTO investment_capital_changes(product_id, date, amount_cents, note) VALUES (?, ?, ?, ?)').run(p.id, change.date, change.amount_cents, change.note).lastInsertRowid);
    });
  }
  function deleteCapitalChange(productId, changeId) {
    const p = investmentProduct(productId);
    const changes = capitalChanges(p.id);
    const key = id(changeId);
    if (!changes.some(c => c.id === key)) throw new InputError('本金变动不存在', 404);
    capitalSchedule(p, changes.filter(c => c.id !== key));
    mutate(() => db.prepare('DELETE FROM investment_capital_changes WHERE id = ?').run(key));
  }
  function selectedInvestments(input) {
    const productId = input.product_id ? investmentProduct(input.product_id).id : null;
    const type = text(input.type ?? '', 40, '产品类型');
    return investmentProducts().filter(p => (!productId || p.id === productId) && (!type || p.type === type));
  }
  function investmentReturns(input = {}) {
    const date = validDate(input.date || today());
    const records = new Map(db.prepare('SELECT * FROM investment_daily_returns WHERE date = ?').all(date).map(r => [r.product_id, r]));
    const items = investmentStats({ ...input, from: date, to: date }).products.filter(p => p.purchase_date <= date).map(p => {
      const r = records.get(p.id);
      return { product_id: p.id, name: p.name, type: p.type, date, amount_cents: r?.amount_cents ?? null, note: r?.note ?? '',
        required: p.holding_cost_cents > 0, holding_cost_cents: p.holding_cost_cents, holding_profit_cents: p.holding_profit_cents,
        expected: p.expected, recorded: p.recorded, missing: p.missing, holding_return_percent: p.holding_return_percent, holding_return_reason: p.holding_return_reason };
    });
    return { date, items };
  }
  function saveInvestmentReturns(input) {
    object(input);
    const date = validDate(input.date);
    if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 200) throw new InputError('每次请提交 1 至 200 个产品的收益');
    const seen = new Set();
    const rows = input.items.map(item => {
      object(item);
      const p = investmentProduct(item.product_id);
      if (seen.has(p.id)) throw new InputError('一次提交中不能重复填写同一产品');
      if (date < p.purchase_date) throw new InputError('收益日期不能早于买入日期');
      seen.add(p.id);
      return { product_id: p.id, amount: parseSignedMoney(item.amount), note: text(item.note ?? '', 500, '备注') };
    });
    return mutate(() => {
      const statement = db.prepare(`INSERT INTO investment_daily_returns(product_id, date, amount_cents, note) VALUES (?, ?, ?, ?)
        ON CONFLICT(product_id, date) DO UPDATE SET amount_cents = excluded.amount_cents, note = excluded.note`);
      for (const r of rows) statement.run(r.product_id, date, r.amount, r.note);
      return { saved: rows.length };
    });
  }
  function deleteInvestmentReturn(productId, date) {
    const p = investmentProduct(productId); validDate(date);
    if (!db.prepare('SELECT 1 FROM investment_daily_returns WHERE product_id = ? AND date = ?').get(p.id, date)) throw new InputError('收益记录不存在', 404);
    mutate(() => db.prepare('DELETE FROM investment_daily_returns WHERE product_id = ? AND date = ?').run(p.id, date));
  }
  function investmentStats(input = {}) {
    const from = validDate(input.from || today());
    const to = validDate(input.to || today());
    const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
    if (days < 1 || days > 36600) throw new InputError('开始日期不能晚于结束日期，范围最多 100 年');
    const products = selectedInvestments(input);
    const selectedIds = new Set(products.map(p => p.id));
    const returnsByProduct = new Map(products.map(p => [p.id, []]));
    for (const r of db.prepare('SELECT * FROM investment_daily_returns WHERE date <= ? ORDER BY date').all(to)) {
      if (selectedIds.has(r.product_id)) returnsByProduct.get(r.product_id).push(r);
    }
    const series = [];
    for (let stamp = Date.parse(from); stamp <= Date.parse(to); stamp += DAY) series.push({ date: new Date(stamp).toISOString().slice(0, 10), daily_profit_cents: 0, daily_missing: 0, holding_profit_cents: 0, holding_cost_cents: 0, expected: 0, recorded: 0 });
    const totals = { holding_cost_cents: 0, holding_profit_cents: 0, expected: 0, recorded: 0, return_count: 0 };
    // ponytail: scan records once and only expand visible days; aggregate in SQL if portfolios grow to thousands of products.
    const summaries = products.map(p => {
      const schedule = capitalSchedule(p, capitalChanges(p.id));
      const returns = returnsByProduct.get(p.id);
      const { current_principal_cents, status, ...product } = p;
      const sum = { ...product, holding_profit_cents: 0, holding_cost_cents: 0, expected: 0, recorded: 0, return_count: 0 };
      const fromStamp = Date.parse(from);
      for (let i = 0; i < schedule.length && schedule[i].date < from; i++) {
        if (schedule[i].principal_cents > 0) sum.expected += (Math.min(fromStamp, schedule[i + 1] ? Date.parse(schedule[i + 1].date) : fromStamp) - Date.parse(schedule[i].date)) / DAY;
      }
      let cursor = 0; let principal = 0; let returnIndex = 0;
      while (returnIndex < returns.length && returns[returnIndex].date < from) {
        const r = returns[returnIndex++];
        while (cursor < schedule.length && schedule[cursor].date <= r.date) principal = schedule[cursor++].principal_cents;
        sum.holding_profit_cents = safeSum(sum.holding_profit_cents, r.amount_cents);
        sum.recorded += principal > 0 ? 1 : 0; sum.return_count++;
      }
      for (const day of series) {
        while (cursor < schedule.length && schedule[cursor].date <= day.date) principal = schedule[cursor++].principal_cents;
        const r = returns[returnIndex]?.date === day.date ? returns[returnIndex++] : null;
        const expected = principal > 0 ? 1 : 0;
        const recorded = expected && r ? 1 : 0;
        sum.holding_profit_cents = safeSum(sum.holding_profit_cents, r?.amount_cents ?? 0);
        sum.holding_cost_cents = principal;
        sum.expected += expected; sum.recorded += recorded; sum.return_count += r ? 1 : 0;
        day.daily_profit_cents = safeSum(day.daily_profit_cents, r?.amount_cents ?? 0);
        day.daily_missing += expected - recorded;
        day.holding_profit_cents = safeSum(day.holding_profit_cents, sum.holding_profit_cents);
        day.holding_cost_cents = safeSum(day.holding_cost_cents, principal);
        day.expected += sum.expected; day.recorded += sum.recorded;
      }
      for (const key of Object.keys(totals)) totals[key] = safeSum(totals[key], sum[key]);
      const assetAmount = sum.holding_cost_cents === 0 ? 0 : safeSum(sum.holding_cost_cents, sum.holding_profit_cents);
      return { ...sum, asset_amount_cents: assetAmount, status: p.purchase_date > to ? '待买入' : sum.holding_cost_cents === 0 ? '已清仓' : '持有中', missing: sum.expected - sum.recorded,
        ...holdingReturn(sum.holding_profit_cents, sum.holding_cost_cents, sum.expected - sum.recorded) };
    });
    const firstPurchase = products.map(p => p.purchase_date).sort()[0];
    return { from, to, days, ...totals, missing: totals.expected - totals.recorded,
      ...holdingReturn(totals.holding_profit_cents, totals.holding_cost_cents, totals.expected - totals.recorded), products: summaries,
      series: series.map(d => ({ ...d, missing: d.expected - d.recorded,
        amount_cents: d.expected > d.recorded || !firstPurchase || d.date < firstPurchase ? null : d.holding_profit_cents,
        ...holdingReturn(d.holding_profit_cents, d.holding_cost_cents, d.expected - d.recorded) })) };
  }

  function restore(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 100 || buffer.length > 20 * 1024 * 1024 || buffer.subarray(0, 16).toString('binary') !== 'SQLite format 3\0') throw new InputError('请选择有效的账本备份文件（最多 20 MB）');
    const temp = path.join(directory, `.restore-${randomUUID()}.sqlite`);
    let source;
    let cats;
    let records;
    let products; let capitalChanges; let returns; let rules; let periods;
    try {
      writeFileSync(temp, buffer, { flag: 'wx' });
      source = new DatabaseSync(temp, { readOnly: true });
      ({ cats, records, products, capitalChanges, returns, rules, periods } = inspectLedger(source));
    } catch { throw new InputError('备份已损坏、内容无效或版本不兼容，现有账本未更改'); }
    finally { source?.close(); if (existsSync(temp)) unlinkSync(temp); }
    const saved = backup('before-restore');
    mutate(() => {
      db.exec('DELETE FROM investment_recurring_periods; DELETE FROM investment_recurring_rules; DELETE FROM investment_daily_returns; DELETE FROM investment_capital_changes; DELETE FROM investment_products; DELETE FROM entries; DELETE FROM categories; DELETE FROM sqlite_sequence;');
      const insertCat = db.prepare('INSERT INTO categories(id, name, direction, sort_order, active) VALUES (?, ?, ?, ?, ?)');
      const insertEntry = db.prepare('INSERT INTO entries(id, date, category_id, amount_cents, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const c of cats) insertCat.run(c.id, c.name, c.direction, c.sort_order, c.active);
      for (const e of records) insertEntry.run(e.id, e.date, e.category_id, e.amount_cents, e.note, e.created_at, e.updated_at);
      const insertProduct = db.prepare('INSERT INTO investment_products(id, name, type, purchase_date, initial_cents, note) VALUES (?, ?, ?, ?, ?, ?)');
      const insertChange = db.prepare('INSERT INTO investment_capital_changes(id, product_id, date, amount_cents, note) VALUES (?, ?, ?, ?, ?)');
      const insertReturn = db.prepare('INSERT INTO investment_daily_returns(product_id, date, amount_cents, note) VALUES (?, ?, ?, ?)');
      for (const p of products) insertProduct.run(p.id, p.name, p.type, p.purchase_date, p.initial_cents, p.note);
      for (const c of capitalChanges) insertChange.run(c.id, c.product_id, c.date, c.amount_cents, c.note);
      for (const r of returns) insertReturn.run(r.product_id, r.date, r.amount_cents, r.note);
      const insertRule = db.prepare('INSERT INTO investment_recurring_rules(product_id,start_date,amount_cents,weekdays,enabled,checked_through) VALUES (?,?,?,?,?,?)');
      for (const r of rules) insertRule.run(r.product_id, r.start_date, r.amount_cents, r.weekdays, r.enabled, r.checked_through);
      const insertPeriod = db.prepare('INSERT INTO investment_recurring_periods(product_id,date,amount_cents,status,change_id) VALUES (?,?,?,?,?)');
      for (const r of periods) insertPeriod.run(r.product_id, r.date, r.amount_cents, r.status, r.change_id);
      settleDue(today());
    });
    return { categories: cats.length, entries: records.length, products: products.length, capital_changes: capitalChanges.length, returns: returns.length, previous_backup: saved.name };
  }
  function backupPath(name) {
    if (!backups().some(item => item.name === name)) throw new InputError('备份不存在', 404);
    return path.join(backupDir, name);
  }
  try { checkContributions(); } catch (error) { db.close(); throw error; }
  return { filename, categories, saveCategory, deleteCategory, saveEntry, deleteEntry, entries, stats, csv, backup, backups, backupPath, restore,
    capitalHistory, recurringSettings, saveRecurringRule, pendingPeriods, resolvePeriods, checkContributions,
    investmentProducts, saveInvestmentProduct, deleteInvestmentProduct, capitalChanges, saveCapitalChange, deleteCapitalChange,
    investmentReturns, saveInvestmentReturns, deleteInvestmentReturn, investmentStats, close: () => db.close() };
}

