import express from 'express';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { openLedger, InputError, localDate, monthRange } from './db.js';
import { dataDirectory, ledgerPath, prepareDataDirectory, runningLedger } from './storage.js';

const root = path.dirname(fileURLToPath(import.meta.url));
export function createApp(directory, { shutdown = () => {} } = {}) {
  const ledger = openLedger(directory);
  const app = express();
  const token = randomBytes(32).toString('hex');
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const authority = `127.0.0.1:${req.socket.localPort}`;
    const origin = `http://${authority}`;
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'" });
    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: '仅允许从本机账本页面访问' });
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-ledger-token'] !== token) return res.status(403).json({ error: '页面连接已过期，请刷新后重试' });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/investments/returns', express.json({ limit: '512kb' }));
  app.use(express.json({ limit: '32kb' }));
  app.get('/api/status', (_req, res) => res.json({ app: 'local-ledger', version: '1.2.0', path: ledger.filename }));
  app.get('/api/bootstrap', (_req, res) => res.json({ token, today: localDate(), month: monthRange(), categories: ledger.categories() }));
  app.get('/api/categories', (_req, res) => res.json(ledger.categories()));
  app.post('/api/categories', (req, res) => res.status(201).json({ id: ledger.saveCategory(req.body) }));
  app.put('/api/categories/:id', (req, res) => res.json({ id: ledger.saveCategory(req.body, req.params.id) }));
  app.delete('/api/categories/:id', (req, res) => { ledger.deleteCategory(req.params.id); res.json({ ok: true }); });
  app.get('/api/entries', (req, res) => res.json(ledger.entries(req.query)));
  app.post('/api/entries', (req, res) => res.status(201).json({ id: ledger.saveEntry(req.body) }));
  app.put('/api/entries/:id', (req, res) => res.json({ id: ledger.saveEntry(req.body, req.params.id) }));
  app.delete('/api/entries/:id', (req, res) => { ledger.deleteEntry(req.params.id); res.json({ ok: true }); });
  app.get('/api/stats', (req, res) => res.json(ledger.stats(req.query)));
  app.get('/api/investments/products', (_req, res) => res.json(ledger.investmentProducts()));
  app.post('/api/investments/products', (req, res) => res.status(201).json({ id: ledger.saveInvestmentProduct(req.body) }));
  app.put('/api/investments/products/:id', (req, res) => res.json({ id: ledger.saveInvestmentProduct(req.body, req.params.id) }));
  app.delete('/api/investments/products/:id', (req, res) => { ledger.deleteInvestmentProduct(req.params.id); res.json({ ok: true }); });
  app.get('/api/investments/products/:id/capital-changes', (req, res) => res.json(req.query.offset === undefined
    ? ledger.capitalChanges(req.params.id) : ledger.capitalHistory(req.params.id, req.query.offset)));
  app.get('/api/investments/products/:id/recurring', (req, res) => res.json(ledger.recurringSettings(req.params.id)));
  app.put('/api/investments/products/:id/recurring', (req, res) => { ledger.saveRecurringRule(req.params.id, req.body); res.json({ ok: true }); });
  app.get('/api/investments/products/:id/recurring/pending', (req, res) => res.json(ledger.pendingPeriods(req.params.id)));
  app.post('/api/investments/products/:id/recurring/pending', (req, res) => { ledger.resolvePeriods(req.params.id, req.body); res.json({ ok: true }); });
  app.post('/api/investments/products/:id/capital-changes', (req, res) => res.status(201).json({ id: ledger.saveCapitalChange(req.params.id, req.body) }));
  app.put('/api/investments/products/:id/capital-changes/:changeId', (req, res) => res.json({ id: ledger.saveCapitalChange(req.params.id, req.body, req.params.changeId) }));
  app.delete('/api/investments/products/:id/capital-changes/:changeId', (req, res) => { ledger.deleteCapitalChange(req.params.id, req.params.changeId); res.json({ ok: true }); });
  app.get('/api/investments/returns', (req, res) => res.json(ledger.investmentReturns(req.query)));
  app.put('/api/investments/returns', (req, res) => res.json(ledger.saveInvestmentReturns(req.body)));
  app.delete('/api/investments/returns/:productId/:date', (req, res) => { ledger.deleteInvestmentReturn(req.params.productId, req.params.date); res.json({ ok: true }); });
  app.get('/api/investments/stats', (req, res) => res.json(ledger.investmentStats(req.query)));
  app.get('/api/export', (req, res) => {
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.attachment(`ledger-${localDate()}.csv`).send(ledger.csv(req.query));
  });
  app.get('/api/data', (_req, res) => res.json({ path: ledger.filename, backups: ledger.backups() }));
  app.post('/api/backups', (_req, res) => res.status(201).json({ name: ledger.backup().name }));
  app.get('/api/backups/:name', (req, res) => res.download(ledger.backupPath(req.params.name), req.params.name, { dotfiles: 'allow' }));
  app.post('/api/restore', express.raw({ type: 'application/octet-stream', limit: '20mb' }), (req, res) => res.json(ledger.restore(req.body)));
  app.post('/api/shutdown', (_req, res) => { res.json({ ok: true }); setTimeout(shutdown, 150); });
  app.get('/vendor/echarts.min.js', (_req, res) => res.sendFile(path.join(root, 'node_modules/echarts/dist/echarts.min.js'), { dotfiles: 'allow' }));
  app.use(express.static(path.join(root, 'public'), { index: 'index.html' }));
  app.use((_req, res) => res.status(404).json({ error: '未找到这个页面或接口' }));
  app.use((error, _req, res, _next) => {
    if (error instanceof InputError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: '文件或提交内容过大（备份上限 20 MB）' });
    if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: '提交内容格式不正确' });
    console.error(new Date().toISOString(), error);
    res.status(500).json({ error: '操作未完成，请检查磁盘空间及账本目录权限后重试。原输入已保留。' });
  });
  return { app, ledger };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const directory = dataDirectory;
  const port = Number(process.env.LEDGER_PORT || 17653);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('LEDGER_PORT 无效');
  const url = `http://127.0.0.1:${port}`;
  try {
    if (await runningLedger(url, ledgerPath(directory))) { console.log('本地账本已在运行'); process.exit(0); }
    prepareDataDirectory(directory);
  } catch (error) { console.error(error.message); process.exit(1); }
  let server;
  const { app, ledger } = createApp(directory, { shutdown: close });
  const scheduler = setInterval(() => {
    try { ledger.checkContributions(); } catch (error) { console.error('定投检查失败，将在下次检查时重试', error); }
  }, 30_000);
  scheduler.unref();
  function close() {
    clearInterval(scheduler);
    server?.close(() => { ledger.close(); process.exit(0); });
    server?.closeIdleConnections();
  }
  server = app.listen(port, '127.0.0.1', () => console.log(`本地账本已启动：http://127.0.0.1:${port}`));
  server.on('error', async error => {
    ledger.close();
    if (error.code === 'EADDRINUSE') {
      try {
        if (await runningLedger(url, ledger.filename)) { console.log('本地账本已在运行'); process.exit(0); }
      } catch { /* Show the original port conflict below. */ }
    }
    console.error('无法启动本地账本：', error.message); process.exit(1);
  });
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
}
