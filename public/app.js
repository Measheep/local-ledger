'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = cents => new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const pageNames = { home: '首页', entries: '收支流水', stats: '统计分析', investments: '理财明细', categories: '分类管理', data: '数据管理' };
const state = { token: '', categories: [], page: 'home', entryPage: 1, rows: new Map(), charts: [], loads: {}, stopped: false };
let toastTimer;

function toast(message, error = false) {
  clearTimeout(toastTimer);
  const el = $('#toast'); el.textContent = message; el.className = `toast${error ? ' error' : ''}`; el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 6500 : 3500);
}
async function api(url, { method = 'GET', body, raw = false } = {}) {
  let response;
  try {
    response = await fetch(`/api${url}`, { method, headers: method === 'GET' ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'X-Ledger-Token': state.token }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  } catch { throw new Error('无法连接本地账本，请重新双击启动器后刷新页面。当前输入仍保留。'); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作未完成，请重试');
  return data;
}
function empty(title = '暂无流水', subtitle = '') {
  return `<div class="empty-state"><strong>${escape(title)}</strong>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}</div>`;
}
function metric(label, cents, foot = '', direction = '') {
  const sign = direction === 'income' ? '+' : direction === 'expense' || cents < 0 ? '−' : '';
  return `<article class="metric"><div class="metric-top">${label}</div><div class="metric-value money-display ${direction}-text"><span class="yen">${sign}¥</span>${money(Math.abs(cents))}</div>${foot ? `<div class="metric-foot">${foot}</div>` : ''}</article>`;
}
function categoryOptions(direction, selected = '', { all = false, original = '' } = {}) {
  const categories = state.categories.filter(c => (!direction || c.direction === direction) && (all || c.active || String(c.id) === String(original)));
  return `${all ? '<option value="">全部分类</option>' : '<option value="">请选择分类</option>'}` + categories.map(c => `<option value="${c.id}"${String(c.id) === String(selected) ? ' selected' : ''}>${escape(c.name)}${c.active ? '' : '（已停用）'}</option>`).join('');
}
function entryForm(formId, record) {
  const r = record || { date: state.today, direction: 'expense', note: '', amount_cents: null, category_id: '' };
  return `<form id="${formId}" class="entry-form" data-original-category="${r.category_id}" data-entry-id="${r.id || ''}">
    <fieldset class="direction-tabs" aria-label="收支方向"><label><input type="radio" name="direction" value="expense"${r.direction === 'expense' ? ' checked' : ''}><span>－ 支出</span></label><label><input type="radio" name="direction" value="income"${r.direction === 'income' ? ' checked' : ''}><span>＋ 收入</span></label></fieldset>
    <label class="amount-field">金额<div class="amount-input"><span aria-hidden="true">¥</span><input name="amount" type="text" inputmode="decimal" placeholder="0.00" required maxlength="12" autocomplete="off" aria-label="金额" value="${r.amount_cents === null ? '' : (r.amount_cents / 100).toFixed(2)}"></div></label>
    <div class="form-row"><label>分类<select name="category_id" required>${categoryOptions(r.direction, r.category_id, { original: r.category_id })}</select></label><label>日期<input name="date" type="date" required min="1900-01-01" max="9999-12-31" value="${r.date}"></label></div>
    <label class="note-label">备注（选填）<textarea name="note" rows="2" maxlength="500" placeholder="备注（选填）">${escape(r.note)}</textarea></label>
    <p class="form-error" role="alert"></p><div class="button-row"><button class="button" type="submit" name="save" value="done">${r.id ? '保存修改' : '保存'}</button>${r.id ? '' : '<button class="button secondary" type="submit" name="save" value="continue">保存并继续</button>'}</div></form>`;
}
function renderFilters(target) {
  const stats = target === 'stats';
  $(`#${target}-filter`).innerHTML = `<form id="${target}-filter-form" class="filter-form"><label>开始日期<input type="date" name="from" required value="${state.month.from}" min="1900-01-01"></label><label>结束日期<input type="date" name="to" required value="${state.month.to}" min="1900-01-01"></label><label>收支方向<select name="direction">${stats ? '' : '<option value="">全部收支</option>'}<option value="expense">支出</option><option value="income">收入</option></select></label><label>分类<select name="category_id">${categoryOptions(stats ? 'expense' : '', '', { all: true })}</select></label><label class="filter-search">备注关键词<input name="q" type="search" placeholder="搜索备注…" maxlength="500"></label><button class="button" type="submit">查询</button></form><div class="filter-shortcuts"><button type="button" data-action="period" data-target="${target}" data-period="month">本月</button><button type="button" data-action="period" data-target="${target}" data-period="last">上月</button><button type="button" data-action="period" data-target="${target}" data-period="year">今年</button></div><p class="form-error" role="alert"></p>`;
}
function filterValues(target) { return Object.fromEntries(new FormData($(`#${target}-filter-form`))); }
function params(values) { return new URLSearchParams(values).toString(); }
function rememberRows(rows) { rows.forEach(row => state.rows.set(row.id, row)); }
function syncCategorySelects() {
  $$('.entry-form').forEach(form => {
    const select = form.elements.category_id;
    select.innerHTML = categoryOptions(form.elements.direction.value, select.value, { original: form.dataset.originalCategory });
  });
  ['entries', 'stats'].forEach(target => {
    const form = $(`#${target}-filter-form`);
    if (form) form.elements.category_id.innerHTML = categoryOptions(form.elements.direction.value, form.elements.category_id.value, { all: true });
  });
}
async function refreshCategories() { state.categories = await api('/categories'); syncCategorySelects(); }
function table(data) {
  if (!data.items.length) return empty('没有匹配记录', '请调整筛选条件');
  let previousDate = '';
  const days = new Map(data.daily.map(d => [d.date, d]));
  const body = data.items.map(row => {
    let heading = '';
    if (row.date !== previousDate) {
      const day = days.get(row.date);
      heading = `<tr class="day-row"><td colspan="6"><div class="day-heading"><time datetime="${row.date}">${row.date}</time><div class="day-totals"><span>当日匹配收入 <strong class="income-text">+¥${money(day.income_cents)}</strong></span><span>支出 <strong class="expense-text">−¥${money(day.expense_cents)}</strong></span></div></div></td></tr>`;
      previousDate = row.date;
    }
    return heading + `<tr><td><span class="type-badge ${row.direction}">${row.direction === 'income' ? '收入' : '支出'}</span></td><td>${escape(row.category_name)}${row.category_active ? '' : '<small class="muted"> · 已停用</small>'}</td><td class="amount ${row.direction}-text">${row.direction === 'income' ? '+' : '−'} ${money(row.amount_cents)}</td><td class="note" colspan="2">${escape(row.note) || '<span class="muted">—</span>'}</td><td class="actions"><button class="text-button action-edit" data-action="edit-entry" data-id="${row.id}">编辑</button><button class="text-button action-delete" data-action="delete-entry" data-id="${row.id}">删除</button></td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table><thead><tr><th>收支</th><th>分类</th><th class="amount">金额 / 元</th><th colspan="2">备注</th><th class="amount">操作</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
async function loadHome() {
  const seq = state.loads.home = (state.loads.home || 0) + 1;
  const data = await api(`/entries?${params({ ...state.month, page_size: 7 })}`);
  if (seq !== state.loads.home) return;
  rememberRows(data.items);
  const t = data.totals;
  $('#home-metrics').innerHTML = metric('本月收入', t.income_cents, '', 'income') + metric('本月支出', t.expense_cents, '', 'expense') + metric('本月净收支', t.income_cents - t.expense_cents);
  $('#recent-entries').innerHTML = data.items.length ? `<div class="recent-list">${data.items.map(r => `<div class="recent-row"><div class="recent-amount ${r.direction}-text">${r.direction === 'income' ? '+' : '−'} ¥${money(r.amount_cents)}</div><time class="recent-date" datetime="${r.date}">${r.date}</time><button class="icon-button" data-action="edit-entry" data-id="${r.id}" title="编辑记录" aria-label="编辑${escape(r.category_name)}记录">${icon('edit')}</button><div class="recent-info"><span>${r.direction === 'income' ? '收入' : '支出'} · ${escape(r.category_name)}</span>${r.note ? `<p>${escape(r.note)}</p>` : ''}</div></div>`).join('')}</div>` : empty('暂无流水');
}
async function loadEntries() {
  const seq = state.loads.entries = (state.loads.entries || 0) + 1;
  const filter = filterValues('entries');
  const data = await api(`/entries?${params({ ...filter, page: state.entryPage })}`);
  if (seq !== state.loads.entries) return;
  if (state.entryPage > data.pages) { state.entryPage = data.pages; return loadEntries(); }
  rememberRows(data.items);
  state.appliedEntries = filter;
  $('#entries-filter .form-error').textContent = '';
  $('#entries-table').innerHTML = table(data);
  $('#entries-summary').innerHTML = `<span>共 <strong>${data.totals.count}</strong> 笔</span><span>收入<strong class="income-text">+¥${money(data.totals.income_cents)}</strong></span><span>支出<strong class="expense-text">−¥${money(data.totals.expense_cents)}</strong></span><span>净收支<strong>¥${money(data.totals.income_cents - data.totals.expense_cents)}</strong></span><span>合计包含全部匹配记录</span>`;
  $('#entries-pagination').innerHTML = `<span>第 ${data.page} / ${data.pages} 页</span><button class="button secondary" data-action="page" data-page="${data.page - 1}"${data.page <= 1 ? ' disabled' : ''}>上一页</button><button class="button secondary" data-action="page" data-page="${data.page + 1}"${data.page >= data.pages ? ' disabled' : ''}>下一页</button>`;
}
const chartAmount = value => Math.abs(value) >= 10000 ? new Intl.NumberFormat('zh-CN', { notation: 'compact', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value) : money(Math.round(value * 100));
const chartColors = ['#A16642', '#58768A', '#8B789D', '#C69754', '#74818D', '#B97B68', '#AAA092', '#706078', '#B99C78', '#777B88'];
function disposeCharts() { state.charts.forEach(c => c.dispose()); state.charts = []; }
async function loadStats() {
  const seq = state.loads.stats = (state.loads.stats || 0) + 1;
  const filter = filterValues('stats');
  const grain = $('#grain').value;
  const data = await api(`/stats?${params({ ...filter, grain })}`);
  await document.fonts.ready;
  if (seq !== state.loads.stats || state.page !== 'stats') return;
  state.appliedStats = filter;
  $('#stats-filter .form-error').textContent = '';
  $('#stats-metrics').innerHTML = metric(filter.direction === 'income' ? '收入总额' : '支出总额', data.total_cents, `${data.days} 个自然日`, filter.direction) + `<article class="metric"><div class="metric-top">记录笔数</div><div class="metric-value">${data.count}<span class="yen"> 笔</span></div></article>` + metric('日均金额', data.average_day_cents, '含无记录日期', filter.direction) + (data.count ? metric('平均每笔', data.average_entry_cents, '总金额 ÷ 笔数', filter.direction) : '<article class="metric"><div class="metric-top">平均每笔</div><div class="metric-value">—</div><div class="metric-foot">暂无数据</div></article>') + metric('最大单笔', data.max_cents, '', filter.direction);
  $('#trend-title').textContent = `${filter.direction === 'income' ? '收入' : '支出'}趋势`;
  $('#trend-empty').hidden = data.count > 0;
  $('#category-charts').hidden = Boolean(filter.category_id);
  disposeCharts();
  if (!window.echarts) throw new Error('本地图表文件未能加载，请确认程序文件完整后刷新。');
  const base = { color: chartColors, animation: !matchMedia('(prefers-reduced-motion: reduce)').matches, textStyle: { fontFamily: getComputedStyle(document.documentElement).fontFamily, color: '#272B30', fontSize: 12, fontWeight: 400 }, aria: { enabled: true }, tooltip: { trigger: 'item', renderMode: 'richText', valueFormatter: v => `¥${money(Math.round(v * 100))}` } };
  const trendColor = filter.direction === 'income' ? '#FF381A' : '#009B67';
  const trend = echarts.init($('#trend-chart'));
  trend.setOption({ ...base, color: [trendColor], grid: { left: 65, right: 28, top: 25, bottom: 40 }, tooltip: { ...base.tooltip, trigger: 'axis' }, xAxis: { type: 'category', data: data.series.map(s => s.period), boundaryGap: false, axisLine: { lineStyle: { color: '#D8D3CB' } }, axisTick: { show: false }, axisLabel: { color: '#626970', fontSize: 12, formatter: value => grain === 'day' ? value.slice(5) : value } }, yAxis: { type: 'value', name: '元', nameTextStyle: { color: '#626970', fontSize: 12 }, splitLine: { lineStyle: { color: '#D8D3CB', type: 'dashed' } }, axisLabel: { color: '#626970', fontSize: 12, formatter: chartAmount } }, series: [{ name: filter.direction === 'income' ? '收入' : '支出', type: 'line', data: data.series.map(s => s.amount_cents / 100), smooth: false, symbol: 'circle', symbolSize: 6, showSymbol: data.series.length <= 31, lineStyle: { width: 2.5 }, areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: trendColor + '30' }, { offset: 1, color: trendColor + '02' }]) } }] });
  trend.on('click', event => {
    const period = event.name;
    let from = period;
    let to = period;
    if (grain === 'month') {
      from = `${period}-01`;
      const [year, month] = period.split('-').map(Number);
      to = dateString(new Date(year, month, 0));
    }
    openFilteredEntries({ ...filter, from: from < filter.from ? filter.from : from, to: to > filter.to ? filter.to : to });
  });
  state.charts.push(trend);
  if (!filter.category_id) {
    const pie = echarts.init($('#pie-chart'));
    const rank = echarts.init($('#rank-chart'));
    const noData = data.count ? {} : { graphic: { type: 'text', left: 'center', top: 'middle', style: { text: '暂无数据', fill: '#626970', fontSize: 13 } } };
    pie.setOption({ ...base, ...noData, legend: { bottom: 3, type: 'scroll', icon: 'circle', itemWidth: 7, itemHeight: 7, textStyle: { color: '#626970', fontSize: 12 } }, series: [{ type: 'pie', radius: ['46%', '68%'], center: ['50%', '43%'], avoidLabelOverlap: true, itemStyle: { borderColor: '#FFFEFA', borderWidth: 3, borderRadius: 5 }, label: { show: true, formatter: '{b}\n{d}%', width: 72, overflow: 'truncate', color: '#626970', fontSize: 12, lineHeight: 17 }, labelLine: { length: 8, length2: 5 }, data: data.categories.map(c => ({ name: c.name, value: c.amount_cents / 100, id: c.id })) }] });
    rank.setOption({ ...base, ...noData, grid: { left: 76, right: 80, top: 12, bottom: 32 }, xAxis: { type: 'value', splitLine: { lineStyle: { color: '#D8D3CB', type: 'dashed' } }, axisLabel: { fontSize: 12, color: '#626970', formatter: chartAmount, hideOverlap: true } }, yAxis: { type: 'category', inverse: true, data: data.categories.map(c => c.name), axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: '#626970', fontSize: 12, width: 65, overflow: 'truncate' } }, dataZoom: data.categories.length > 8 ? [{ type: 'slider', yAxisIndex: 0, right: 0, width: 10, startValue: 0, endValue: 7, showDetail: false }] : [], series: [{ type: 'bar', barMaxWidth: 17, itemStyle: { borderRadius: [0, 4, 4, 0] }, label: { show: true, position: 'right', color: '#626970', fontSize: 12, formatter: p => chartAmount(p.value) }, data: data.categories.map((c, i) => ({ value: c.amount_cents / 100, id: c.id, itemStyle: { color: chartColors[i % chartColors.length] } })) }] });
    [pie, rank].forEach(chart => chart.on('click', event => { if (event.data?.id) openFilteredEntries({ ...filter, category_id: event.data.id }); }));
    state.charts.push(pie, rank);
  }
  $('#stats-detail').innerHTML = data.categories.length ? `<div class="table-wrap"><table><thead><tr><th>分类</th><th>笔数</th><th class="amount">金额 / 元</th><th class="amount">占比</th><th></th></tr></thead><tbody>${data.categories.map(c => `<tr><td>${escape(c.name)}</td><td>${c.count}</td><td class="amount ${filter.direction}-text">${filter.direction === 'income' ? '+' : '−'} ${money(c.amount_cents)}</td><td class="amount">${(100 * c.amount_cents / data.total_cents).toFixed(1)}%</td><td class="actions"><button class="text-button" data-action="stats-category" data-id="${c.id}">查看流水</button></td></tr>`).join('')}</tbody></table></div>` : empty('暂无统计数据');
}
function renderCategories() {
  $('#category-tables').innerHTML = ['expense', 'income'].map(kind => {
    const categories = state.categories.filter(c => c.direction === kind);
    return `<article class="panel"><div class="panel-heading"><h2>${kind === 'income' ? '收入' : '支出'}分类</h2><span class="muted">${categories.filter(c => c.active).length} 个启用</span></div><div class="table-wrap"><table class="category-table"><colgroup><col><col class="sort-col"><col class="status-col"><col class="actions-col"></colgroup><thead><tr><th scope="col">分类</th><th scope="col">排序</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead><tbody>${categories.map(c => `<tr><td class="category-name${c.active ? '' : ' disabled-category'}">${escape(c.name)}<small class="muted">${c.entry_count} 笔</small></td><td>${c.sort_order}</td><td><span class="status-chip${c.active ? '' : ' off'}">${c.active ? '启用' : '停用'}</span></td><td class="actions"><div class="category-actions"><button class="action-button action-edit" data-action="edit-category" data-id="${c.id}">${icon('edit')}编辑</button><button class="action-button action-${c.active ? 'pause' : 'play'}" data-action="toggle-category" data-id="${c.id}">${icon(c.active ? 'pause' : 'play')}${c.active ? '停用' : '启用'}</button><span class="delete-slot"${c.entry_count ? ' title="已有流水，只能停用"' : ''}><button class="action-button action-delete" data-action="delete-category" data-id="${c.id}"${c.entry_count ? ` disabled aria-describedby="delete-reason-${c.id}"` : ''}>${icon('trash')}删除</button></span></div>${c.entry_count ? `<span class="sr-only" id="delete-reason-${c.id}">已有流水，只能停用</span>` : ''}</td></tr>`).join('')}</tbody></table></div>${categories.length ? '' : empty('暂无分类')}</article>`;
  }).join('');
}
const signedMoney = cents => `${cents > 0 ? '+' : cents < 0 ? '−' : ''}${money(Math.abs(cents))}`;
const returnColor = cents => cents > 0 ? 'income-text' : cents < 0 ? 'expense-text' : '';
function holdingReturnText(record) { return record.holding_return_percent === null ? '—' : `${record.holding_return_percent > 0 ? '+' : ''}${record.holding_return_percent.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`; }
function holdingReturnCell(record) { return `<span title="${escape(record.holding_return_reason || `截至当日累计收益 ¥${signedMoney(record.holding_profit_cents)} ÷ 持有成本 ¥${money(record.holding_cost_cents)} × 100%`)}" class="${returnColor(record.holding_return_percent)}">${holdingReturnText(record)}</span>${record.holding_return_reason ? `<small class="muted">${escape(record.holding_return_reason)}</small>` : ''}`; }
function nextReturnDate(date, today) { return date < today ? new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10) : date; }
function investmentPeriodFrom(today, months) {
  const [year, month, day] = today.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1 - months, 1));
  const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  start.setUTCDate(Math.min(day, last));
  return start.toISOString().slice(0, 10) < '1900-01-01' ? '1900-01-01' : start.toISOString().slice(0, 10);
}
function updateInvestmentSelects() {
  const form = $('#investments-filter-form');
  const type = form.elements.type.value;
  const productId = form.elements.product_id.value;
  const types = [...new Set(state.products.map(p => p.type))].sort();
  form.elements.type.innerHTML = '<option value="">全部类型</option>' + types.map(t => `<option value="${escape(t)}">${escape(t)}</option>`).join('');
  form.elements.type.value = types.includes(type) ? type : '';
  const products = state.products.filter(p => !form.elements.type.value || p.type === form.elements.type.value);
  form.elements.product_id.innerHTML = '<option value="">全部产品</option>' + products.map(p => `<option value="${p.id}">${escape(p.name)}</option>`).join('');
  form.elements.product_id.value = products.some(p => String(p.id) === productId) ? productId : '';
  $('#investment-types').innerHTML = [...new Set(['银行理财', '基金', '股票', '其他', ...types])].map(t => `<option value="${escape(t)}"></option>`).join('');
}
function setInvestmentPeriod(period) {
  state.investmentPeriod = period;
  const form = $('#investments-filter-form');
  if (period) {
    form.elements.to.value = state.today;
    const selected = (state.products || []).filter(p => (!form.elements.type.value || p.type === form.elements.type.value) && (!form.elements.product_id.value || String(p.id) === form.elements.product_id.value));
    form.elements.from.value = period === 'all' ? selected.map(p => p.purchase_date).sort()[0] || state.today : investmentPeriodFrom(state.today, Number(period));
    if (form.elements.from.value > state.today) form.elements.from.value = state.today;
  }
  $$('#investment-periods button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.period === period)));
}
async function loadInvestments() {
  const seq = state.loads.investments = (state.loads.investments || 0) + 1;
  const products = await api('/investments/products');
  if (seq !== state.loads.investments || state.page !== 'investments') return;
  state.products = products; updateInvestmentSelects();
  if (!$('#investments-filter-form').elements.from.value) {
    $('#investment-periods').innerHTML = [['1', '近1个月'], ['3', '近3个月'], ['6', '近6个月'], ['12', '近1年'], ['36', '近3年'], ['60', '近5年'], ['all', '买入以来']].map(([period, label]) => `<button type="button" data-action="investment-period" data-period="${period}">${label}</button>`).join('');
    setInvestmentPeriod('1');
  } else if (state.investmentPeriod) setInvestmentPeriod(state.investmentPeriod);
  const filter = filterValues('investments');
  const data = await api(`/investments/stats?${params(filter)}`);
  if (seq !== state.loads.investments || state.page !== 'investments') return;
  state.appliedInvestments = filter;
  $('#investments-metrics').innerHTML = metric('持有成本', data.holding_cost_cents, `截至 ${data.to} · 不含累计收益`) +
    metric('持有收益', data.holding_profit_cents, data.missing ? `截至 ${data.to} · 已录累计，历史记录未完整` : `买入以来累计 · 截至 ${data.to}`, data.holding_profit_cents > 0 ? 'income' : data.holding_profit_cents < 0 ? 'expense' : '') +
    metric('当前资产', data.products.reduce((total, p) => total + p.asset_amount_cents, 0),
      `截至 ${data.to} · ${data.products.some(p => p.holding_cost_cents > 0 && p.missing) ? '按已录收益估算' : '产品资产合计'}`) +
    `<article class="metric"><div class="metric-top">持有收益率</div><div class="metric-value ${returnColor(data.holding_return_percent)}">${holdingReturnText(data)}</div><p class="metric-foot">${escape(data.holding_return_reason || `截至 ${data.to} · 持有收益 ÷ 持有成本`)}</p></article><article class="metric"><div class="metric-top">录入完整度</div><div class="metric-value">${data.recorded} / ${data.expected}</div><p class="metric-foot">买入以来至 ${data.to}<br>${data.expected ? `已录 / 应录产品日 · 缺 ${data.missing} 条` : '没有应录记录'}</p></article>`;
  $('#investment-products').innerHTML = data.products.length ? `<div class="table-wrap"><table><thead><tr><th>产品</th><th class="amount">资产金额 / 元</th><th class="amount">持有成本 / 元</th><th class="amount">持有收益 / 元</th><th>持有收益率</th><th>操作</th></tr></thead><tbody>${data.products.map(p => `<tr><td><button class="text-button" data-action="view-product" data-id="${p.id}">${escape(p.name)}</button><small class="muted">${escape(p.type)} · ${p.status}</small></td><td class="amount">${money(p.asset_amount_cents)}${p.missing && p.holding_cost_cents > 0 ? '<small class="muted">按已录收益估算</small>' : ''}</td><td class="amount">${money(p.holding_cost_cents)}</td><td class="amount ${returnColor(p.holding_profit_cents)}">${signedMoney(p.holding_profit_cents)}<small class="muted">已录 ${p.recorded} / 应录 ${p.expected}</small></td><td>${holdingReturnCell(p)}</td><td class="actions"><button class="text-button" data-action="edit-product" data-id="${p.id}">编辑</button><button class="text-button" data-action="correct-principal" data-id="${p.id}">修正初始本金</button><button class="text-button" data-action="open-capital" data-id="${p.id}">追加／赎回${p.pending_count ? ` · ${p.pending_count} 期待确认` : ''}</button><button class="text-button action-delete" data-action="delete-product" data-id="${p.id}"${!p.can_delete ? ' disabled title="产品有历史记录或已启用定投，不能删除"' : ''}>删除</button></td></tr>`).join('')}</tbody></table></div>` : empty('暂无理财产品', '点击“新增产品”，记录第一笔本金');
  $('#investment-products-as-of').textContent = `截至 ${data.to} · 点击产品名称查看收益图`;
  drawInvestmentChart(data);
  if (!$('#investment-detail-date').value) $('#investment-detail-date').value = filter.to;
  if (!dailyDirty()) await loadInvestmentDetail();
}
function drawInvestmentChart(data) {
  disposeCharts();
  if (!window.echarts) throw new Error('本地图表文件未能加载，请确认程序文件完整后刷新。');
  const chart = echarts.init($('#investment-chart'));
  const byDate = new Map(data.series.map(day => [day.date, day]));
  // Finite color ranges are required for ECharts line gradients, including all-null series.
  const extent = data.series.reduce((max, day) => Math.max(max, Math.abs(day.amount_cents ?? 0) / 100), 1);
  chart.setOption({ animation: !matchMedia('(prefers-reduced-motion: reduce)').matches, aria: { enabled: true }, textStyle: { fontFamily: getComputedStyle(document.documentElement).fontFamily },
    grid: { left: 75, right: 24, top: 25, bottom: data.days > 90 ? 78 : 40 },
    tooltip: { trigger: 'axis', renderMode: 'richText', formatter: items => {
      const day = byDate.get(items[0]?.axisValue);
      return day ? `${day.date}\n${day.daily_missing ? '当日已录收益' : '当日收益'}：¥${signedMoney(day.daily_profit_cents)}\n${day.missing ? '已录累计' : '累计盈亏'}：¥${signedMoney(day.holding_profit_cents)}\n历史缺失：${day.missing} 条\n持有收益率：${holdingReturnText(day)}${day.holding_return_reason ? `\n${day.holding_return_reason}` : ''}` : '';
    } },
    xAxis: { type: 'category', boundaryGap: false, data: data.series.map(d => d.date), axisLabel: { formatter: value => data.days > 366 ? value : value.slice(5), hideOverlap: true }, axisPointer: { label: { show: true, formatter: p => { const d = byDate.get(p.value); return d?.missing ? `${p.value} · 已录累计 ¥${signedMoney(d.holding_profit_cents)} · 历史缺 ${d.missing} 条` : p.value; } } } },
    yAxis: { type: 'value', name: '元', axisLabel: { formatter: chartAmount }, splitLine: { lineStyle: { color: '#D8D3CB', type: 'dashed' } } },
    visualMap: { type: 'piecewise', show: false, seriesIndex: 0, dimension: 1, pieces: [{ gte: -extent, lt: 0, color: '#009B67' }, { gte: 0, lte: extent, color: '#FF381A' }] },
    dataZoom: data.days > 90 ? [{ type: 'inside' }, { type: 'slider', bottom: 8, height: 24, start: 0, end: 100 }] : [],
    series: [{ name: '累计盈亏', type: 'line', connectNulls: false, smooth: false, symbol: 'circle', symbolSize: 6, showSymbol: data.days <= 90, data: data.series.map(d => [d.date, d.amount_cents === null ? null : d.amount_cents / 100]), lineStyle: { width: 2 }, markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0 }], label: { show: false }, lineStyle: { color: '#626970', type: 'solid', width: 1 } } }] });
  chart.getZr().on('click', event => {
    const point = [event.offsetX, event.offsetY];
    if (!chart.containPixel({ gridIndex: 0 }, point)) return;
    const index = Math.round(chart.convertFromPixel({ seriesIndex: 0 }, point)[0]);
    const day = data.series[index];
    if (day) { selectDetailDate(day.date).then(() => $('#investment-daily-detail').scrollIntoView({ block: 'nearest' })).catch(error => toast(error.message, true)); }
  });
  state.charts.push(chart);
  $('#investment-chart-empty').hidden = data.series.some(d => d.amount_cents !== null);
}
function returnsTable(items, date) {
  if (!items.length) return empty('这一天没有匹配的产品', '请先新增产品，或调整日期及页面筛选');
  const rows = items.map(r => {
    const name = escape(r.name);
    const amount = r.amount_cents === null ? '' : (r.amount_cents / 100).toFixed(2);
    return `<tr data-product-id="${r.product_id}">
      <td>${name}<small class="muted">${escape(r.type)}</small></td><td class="amount">${money(r.holding_cost_cents)}</td>
      <td><input class="return-amount" aria-label="${name}的收益" inputmode="decimal" maxlength="13"
        placeholder="${r.required ? '待补录' : '可选填'}" value="${amount}"></td>
      <td>${holdingReturnCell(r)}</td>
      <td><input class="return-note" aria-label="${name}的收益备注" maxlength="500" value="${escape(r.note)}"></td>
      <td><button type="button" class="text-button action-delete" data-action="delete-return" data-id="${r.product_id}"
        data-date="${date}"${r.amount_cents === null ? ' disabled' : ''}>删除</button></td></tr>`;
  });
  return `<div class="table-wrap"><table><thead><tr><th>产品</th><th class="amount">持有成本 / 元</th>
    <th>每日收益 / 元</th><th>持有收益率</th><th>备注</th><th>操作</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
function returnRowChanged(row) {
  return [...row.querySelectorAll('input')].some(input => input.value !== input.defaultValue);
}
function dailyDirty() {
  return $$('#investment-daily-detail tr[data-product-id]').some(returnRowChanged);
}
function leaveDailyEditor() {
  if ($('#daily-returns-form').dataset.busy) return false;
  if (!dailyDirty()) return true;
  if (!confirm('放弃尚未保存的当日收益修改吗？')) return false;
  $('#daily-returns-form').reset();
  return true;
}
function invalidateDailyEditor() {
  state.loads.investmentDetail = (state.loads.investmentDetail || 0) + 1;
  $('#daily-returns-form').dataset.date = '';
  $('#daily-returns-form button[type=submit]').disabled = true;
  $('#investment-daily-detail').textContent = '正在加载…';
}
function stepDate(date, step) {
  const stamp = Date.parse(date) + step * 86400000;
  return new Date(Math.max(Date.parse('1900-01-01'), Math.min(Date.parse('9999-12-31'), stamp))).toISOString().slice(0, 10);
}
async function selectDetailDate(date) {
  const picker = $('#investment-detail-date');
  if (!date || !leaveDailyEditor()) { picker.value = state.detailDate || ''; return; }
  picker.value = date;
  await loadInvestmentDetail();
}
async function loadInvestmentDetail() {
  const seq = state.loads.investmentDetail = (state.loads.investmentDetail || 0) + 1;
  const form = $('#daily-returns-form');
  const date = state.detailDate = $('#investment-detail-date').value;
  const editor = $('#investment-daily-detail');
  form.dataset.date = '';
  $('button[type=submit]', form).disabled = true;
  $('.form-error', form).textContent = '';
  editor.textContent = '正在加载…';
  try {
    const { type, product_id } = filterValues('investments');
    const data = await api(`/investments/returns?${params({ type, product_id, date })}`);
    if (seq !== state.loads.investmentDetail || state.page !== 'investments') return;
    editor.innerHTML = returnsTable(data.items, date);
    form.dataset.date = date;
    $('button[type=submit]', form).disabled = !data.items.length || Boolean(form.dataset.busy);
  } catch (error) {
    if (seq !== state.loads.investmentDetail || state.page !== 'investments') return;
    editor.innerHTML = '<button type="button" class="text-button" data-action="retry-day">重试加载</button>';
    $('.form-error', form).textContent = error.message;
  }
}
function openProduct(product, correct = false) {
  const form = $('#product-form'); form.reset();
  form.elements.product_id.value = product?.id || '';
  for (const name of ['name', 'type', 'note']) form.elements[name].value = product?.[name] || '';
  form.elements.purchase_date.value = product?.purchase_date || state.today;
  form.elements.initial_amount.value = product ? (product.initial_cents / 100).toFixed(2) : '';
  form.elements.initial_amount.readOnly = Boolean(product && !correct);
  $('#product-dialog-title').textContent = correct ? '修正初始本金' : product ? '编辑产品' : '新增产品';
  $('#product-principal-hint').textContent = correct ? '纠正录入错误会重新计算历史持有收益率；真实追加、赎回请使用“追加／赎回”。' : product ? '初始本金如需纠错，请使用“修正初始本金”。' : '填写投入成本，收益不会自动计入本金。';
  $('.form-error', form).textContent = ''; $('#product-dialog').showModal();
  form.elements[correct ? 'initial_amount' : 'name'].focus();
}
function resetCapitalForm() {
  const form = $('#capital-form'); const productId = form.elements.product_id.value;
  form.reset(); form.elements.product_id.value = productId; form.elements.change_id.value = ''; form.elements.date.value = state.today; $('.form-error', form).textContent = '';
}
function capitalDialogOpen(productId) {
  return $('#capital-dialog').open && $('#capital-form').elements.product_id.value === String(productId);
}
async function loadCapitalHistory(productId, more = false) {
  const seq = state.loads.capitalHistory = (state.loads.capitalHistory || 0) + 1;
  const offset = more ? state.capitalChanges.length : 0;
  const { items, total } = await api(`/investments/products/${productId}/capital-changes?offset=${offset}`);
  if (!capitalDialogOpen(productId) || seq !== state.loads.capitalHistory) return;
  state.capitalChanges = more ? state.capitalChanges.concat(items) : items;
  const rows = state.capitalChanges.map(c => `<li>
    <time>${c.date}</time><span>${c.scheduled_date ? '定投 · ' : ''}${c.amount_cents < 0 ? '赎回' : '追加'}</span><strong class="amount">${signedMoney(c.amount_cents)}</strong>
    <span class="actions"><button class="text-button" data-action="edit-capital" data-id="${c.id}">编辑</button> <button class="text-button action-delete" data-action="delete-capital" data-id="${c.id}">删除</button></span>
    ${c.note ? `<small>${escape(c.note)}</small>` : ''}</li>`).join('');
  $('#capital-history').innerHTML = `<h3>本金变动 <small>共 ${total} 笔</small></h3>${total ? `<ul class="capital-list">${rows}</ul>` : '<p class="muted">尚无追加或赎回记录</p>'}
    ${state.capitalChanges.length < total ? '<button class="text-button" data-action="more-capital">查看更多</button>' : ''}`;
}
async function loadRecurring(product) {
  const seq = state.loads.recurring = (state.loads.recurring || 0) + 1;
  const url = `/investments/products/${product.id}/recurring`;
  const [rule, pending] = await Promise.all([api(url), api(url + '/pending')]);
  if (!capitalDialogOpen(product.id) || seq !== state.loads.recurring) return;
  const form = $('#recurring-form');
  form.reset(); form.hidden = false;
  form.elements.enabled.checked = Boolean(rule?.enabled);
  form.elements.amount.value = rule ? (rule.amount_cents / 100).toFixed(2) : '';
  form.elements.start_date.min = product.purchase_date;
  form.elements.start_date.value = rule?.start_date || (product.purchase_date > state.today ? product.purchase_date : state.today);
  for (const box of $$('[name=weekday]', form)) box.checked = (rule?.weekdays || [1,2,3,4,5]).includes(Number(box.value));
  $('#recurring-fields').disabled = !rule?.enabled;
  $('.form-error', form).textContent = '';
  const panel = $('#recurring-pending');
  panel.hidden = !pending.length;
  panel.innerHTML = pending.length ? `<h3>待确认定投 · ${escape(product.name)}</h3>
    <p class="muted">勾选要处理的日期，每次最多显示 100 期。</p>
    <label class="check-label"><input type="checkbox" id="select-pending">全选本页</label>
    <div class="pending-dates">${pending.map(p => `<label class="check-label"><input type="checkbox" name="pending-date" value="${p.date}">${p.date} · ¥${money(p.amount_cents)}</label>`).join('')}</div>
    <div class="button-row"><button class="button" data-action="resolve-periods" data-choice="post">确认补记</button><button class="button secondary" data-action="resolve-periods" data-choice="skip">跳过</button></div>` : '';
}
async function openReturns(date) {
  $('#returns-date').value = date;
  $('#returns-dialog').showModal();
  await loadReturnsEditor();
}
async function loadReturnsEditor(savedDate = '') {
  const seq = state.loads.returnsEditor = (state.loads.returnsEditor || 0) + 1;
  const form = $('#returns-form'); const date = $('#returns-date').value;
  form.dataset.date = ''; $$('button[type=submit]', form).forEach(b => { b.disabled = true; }); $('#returns-retry').hidden = true; $('#returns-editor').textContent = '正在加载…'; $('.form-error', form).textContent = '';
  $('#returns-save-status').textContent = savedDate ? `${savedDate} 的收益已保存。` : '';
  try {
    const data = await api(`/investments/returns?${params({ ...state.appliedInvestments, date })}`);
    if (seq !== state.loads.returnsEditor || !$('#returns-dialog').open) return;
    form.dataset.date = date;
    $('#returns-editor').innerHTML = returnsTable(data.items, date);
    $$('button[type=submit]', form).forEach(b => { b.disabled = !data.items.length; });
    const inputs = $$('.return-amount', form); (inputs.find(input => !input.value) || inputs[0])?.focus();
  } catch (error) { if (seq === state.loads.returnsEditor) { $('#returns-editor').textContent = ''; $('.form-error', form).textContent = `${date} 加载失败：${error.message}`; $('#returns-retry').dataset.savedDate = savedDate; $('#returns-retry').hidden = false; } }
}

async function loadData() {
  const data = await api('/data');
  $('#data-path').textContent = data.path;
  $('#backup-list').innerHTML = data.backups.length ? `<div class="table-wrap"><table><thead><tr><th>类型</th><th>创建时间</th><th>大小</th><th class="amount">操作</th></tr></thead><tbody>${data.backups.map(b => `<tr><td>${b.kind}<div class="backup-name">${escape(b.name)}</div></td><td>${new Date(b.created_at).toLocaleString('zh-CN', { hour12: false })}</td><td>${(b.size / 1024).toFixed(1)} KB</td><td class="actions"><a class="text-link" href="/api/backups/${encodeURIComponent(b.name)}" download>下载</a></td></tr>`).join('')}</tbody></table></div>` : empty('暂无备份');
}
async function loadPage() {
  $('#connection-error').hidden = true;
  const loaders = { home: loadHome, entries: loadEntries, stats: loadStats, investments: loadInvestments, categories: async () => { await refreshCategories(); renderCategories(); }, data: loadData };
  await loaders[state.page]();
}
async function navigate() {
  if (state.stopped) return;
  const page = location.hash.slice(1);
  if (state.page === 'investments' && page !== 'investments' && !leaveDailyEditor()) {
    history.replaceState(null, '', '#investments'); return;
  }
  state.page = pageNames[page] ? page : 'home';
  $$('.page').forEach(el => { el.hidden = el.id !== `page-${state.page}`; });
  $$('nav a').forEach(el => { const active = el.dataset.page === state.page; el.classList.toggle('active', active); if (active) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); });
  document.title = `${pageNames[state.page]} · 本地账本`;
  disposeCharts();
  for (const key of ['stats', 'investments', 'investmentDetail']) state.loads[key] = (state.loads[key] || 0) + 1;
  try { await loadPage(); } catch (error) { $('#connection-error').textContent = error.message; $('#connection-error').hidden = false; }
}
function openFilteredEntries(filter) {
  const form = $('#entries-filter-form');
  form.elements.direction.value = filter.direction || '';
  form.elements.category_id.innerHTML = categoryOptions(filter.direction, filter.category_id, { all: true });
  for (const name of ['from', 'to', 'q']) form.elements[name].value = filter[name] || '';
  state.entryPage = 1;
  if (location.hash === '#entries') loadPage().catch(error => toast(error.message, true)); else location.hash = 'entries';
}
function openEntry(record) {
  $('#entry-dialog-title').textContent = record ? '编辑记录' : '记一笔';
  $('#dialog-entry').innerHTML = entryForm('edit-entry-form', record);
  $('#entry-dialog').showModal();
  $('#edit-entry-form [name="amount"]').focus();
}
function openCategory(category) {
  const form = $('#category-form'); form.reset();
  $('#category-dialog-title').textContent = category ? '编辑分类' : '新增分类';
  form.elements.category_id.value = category?.id || '';
  form.elements.name.value = category?.name || '';
  form.elements.direction.value = category?.direction || 'expense';
  form.elements.direction.disabled = Boolean(category);
  form.elements.sort_order.value = category?.sort_order ?? Math.max(-1, ...state.categories.filter(c => c.direction === 'expense').map(c => c.sort_order)) + 1;
  $('.form-error', form).textContent = '';
  $('#category-dialog').showModal(); form.elements.name.focus();
}
function dateString(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
function download(url) { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.append(a); a.click(); a.remove(); }

document.addEventListener('submit', async event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  const buttons = $$('button[type="submit"]', form);
  if (form.dataset.busy) return;
  form.dataset.busy = '1'; buttons.forEach(b => { b.disabled = true; });
  const inline = form.id === 'daily-returns-form';
  const earningsForm = inline || form.id === 'returns-form';
  if (earningsForm) {
    $(inline ? '#investment-detail-date' : '#returns-date').disabled = true;
    if (inline) $$('[data-action=step-day]').forEach(button => { button.disabled = true; });
    $$('input', form).forEach(input => { input.readOnly = true; });
  }
  const errorNode = $('.form-error', form) || $('.form-error', form.parentElement);
  if (errorNode) errorNode.textContent = '';
  try {
    if (form.classList.contains('entry-form')) {
      const input = Object.fromEntries(new FormData(form));
      const entryId = form.dataset.entryId;
      await api(`/entries${entryId ? `/${entryId}` : ''}`, { method: entryId ? 'PUT' : 'POST', body: input });
      if (event.submitter?.value === 'continue') { form.elements.amount.value = ''; form.elements.note.value = ''; form.elements.amount.focus(); }
      else if (form.id === 'edit-entry-form') $('#entry-dialog').close();
      else { form.elements.amount.value = ''; form.elements.note.value = ''; form.elements.date.value = state.today; }
      toast(entryId ? '记录已更新' : '已记下一笔');
      await refreshCategories(); await loadPage();
    } else if (form.id === 'category-form') {
      const input = { name: form.elements.name.value, direction: form.elements.direction.value, sort_order: Number(form.elements.sort_order.value) };
      const categoryId = form.elements.category_id.value;
      await api(`/categories${categoryId ? `/${categoryId}` : ''}`, { method: categoryId ? 'PUT' : 'POST', body: input });
      $('#category-dialog').close(); await refreshCategories(); renderCategories(); toast('分类已保存');
    } else if (form.id === 'product-form') {
      const input = Object.fromEntries(new FormData(form));
      await api(`/investments/products${input.product_id ? `/${input.product_id}` : ''}`, { method: input.product_id ? 'PUT' : 'POST', body: input });
      $('#product-dialog').close(); await loadInvestments(); toast('产品已保存，历史统计已更新');
    } else if (form.id === 'capital-form') {
      const input = Object.fromEntries(new FormData(form));
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(input.amount.trim())) throw new Error('请输入正数本金金额，使用操作选项区分追加与赎回');
      await api(`/investments/products/${input.product_id}/capital-changes${input.change_id ? `/${input.change_id}` : ''}`, { method: input.change_id ? 'PUT' : 'POST', body: { date: input.date, amount: `${input.kind === 'withdraw' ? '-' : ''}${input.amount.trim()}`, note: input.note } });
      resetCapitalForm(); await loadCapitalHistory(input.product_id); await loadInvestments(); toast('本金变动已保存');
    } else if (form.id === 'recurring-form') {
      const product = state.products.find(p => p.id === Number($('#capital-form').elements.product_id.value));
      const { enabled, amount, start_date } = form.elements;
      const weekdays = $$('[name=weekday]:checked', form).map(box => Number(box.value));
      await api(`/investments/products/${product.id}/recurring`, { method: 'PUT', body: { enabled: enabled.checked, amount: amount.value, start_date: start_date.value, weekdays } });
      await Promise.all([loadRecurring(product), loadCapitalHistory(product.id), loadInvestments()]);
      toast('定投设置已保存');
    } else if (earningsForm) {
      const savedDate = form.dataset.date;
      if (!savedDate || savedDate !== $(inline ? '#investment-detail-date' : '#returns-date').value) throw new Error('请等待所选日期加载完成');
      const filled = $$('tr[data-product-id]', form).filter(row => $('.return-amount', row).value.trim());
      const items = filled.filter(returnRowChanged)
        .map(row => ({ product_id: Number(row.dataset.productId), amount: $('.return-amount', row).value.trim(), note: $('.return-note', row).value }));
      if (!filled.length || (inline && !items.length)) throw new Error(inline ? '请先修改收益或备注并填写金额' : '请至少填写一个产品的收益；实际无收益请填 0');
      if (items.length) await api('/investments/returns', { method: 'PUT', body: { date: savedDate, items } });
      $('#investment-detail-date').value = savedDate;
      if (inline) {
        $$('input', form).forEach(input => { input.defaultValue = input.value; });
      } else if (event.submitter?.value === 'continue') {
        $('#returns-date').value = nextReturnDate(savedDate, state.today);
        await loadReturnsEditor(items.length ? savedDate : '');
      } else $('#returns-dialog').close();
      try { await loadInvestments(); if (items.length) toast(`已保存 ${items.length} 个产品的收益`); }
      catch (error) { toast(`收益已保存，刷新统计失败：${error.message}`, true); }
    } else if (form.id.endsWith('-filter-form')) {
      if (form.id === 'investments-filter-form') {
        if (!leaveDailyEditor()) return;
        invalidateDailyEditor();
      }
      state.entryPage = 1; await loadPage();
    }
  } catch (error) { if (errorNode && (!form.closest('dialog') || form.closest('dialog').open)) errorNode.textContent = error.message; else toast(error.message, true); }
  finally {
    delete form.dataset.busy;
    buttons.forEach(b => { b.disabled = earningsForm && (!form.dataset.date || !$('tr[data-product-id]', form)); });
    if (earningsForm) {
      $(inline ? '#investment-detail-date' : '#returns-date').disabled = false;
      if (inline) $$('[data-action=step-day]').forEach(button => { button.disabled = false; });
      $$('input', form).forEach(input => { input.readOnly = false; });
    }
  }
});
document.addEventListener('change', event => {
  const el = event.target;
  if (el.name === 'direction' && el.form?.classList.contains('entry-form')) el.form.elements.category_id.innerHTML = categoryOptions(el.value, '', { original: el.form.dataset.originalCategory });
  if (el.name === 'direction' && el.form?.classList.contains('filter-form')) el.form.elements.category_id.innerHTML = categoryOptions(el.value, '', { all: true });
  if (el.id === 'grain') loadStats().catch(error => toast(error.message, true));
  if (el.form?.id === 'investments-filter-form') {
    if (['from', 'to'].includes(el.name)) setInvestmentPeriod(null);
    if (el.name === 'type' || el.name === 'product_id') {
      if (!leaveDailyEditor()) { el.value = state.appliedInvestments?.[el.name] || ''; return; }
      invalidateDailyEditor();
      if (el.name === 'type') $('#investments-filter-form').elements.product_id.value = '';
      loadInvestments().catch(error => toast(error.message, true));
    }
  }
  if (el.id === 'select-pending') $$('[name=pending-date]').forEach(box => { box.checked = el.checked; });
  if (el.id === 'investment-detail-date') selectDetailDate(el.value).catch(error => toast(error.message, true));
  if (el.form?.id === 'recurring-form' && el.name === 'enabled') $('#recurring-fields').disabled = !el.checked;
  if (el.id === 'returns-date') loadReturnsEditor();
});
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled || state.stopped) return;
  const action = button.dataset.action;
  const rowId = Number(button.dataset.id);
  try {
    if (action === 'step-day') {
      const date = $('#investment-detail-date').value;
      if (date) await selectDetailDate(stepDate(date, Number(button.dataset.step)));
      return;
    }
    if (['investment-period', 'view-product', 'record-returns', 'delete-product'].includes(action)) {
      if (!leaveDailyEditor()) return;
      if (action === 'investment-period' || action === 'view-product') invalidateDailyEditor();
    }
    if (button.closest('form')?.dataset.busy || (action === 'close-dialog' && button.closest('dialog')?.querySelector('[data-busy]'))) return;
    if (action === 'close-dialog') { button.closest('dialog').close(); return; }
    if (action === 'new-entry') { openEntry(); return; }
    if (action === 'edit-entry') { openEntry(state.rows.get(rowId)); return; }
    if (action === 'new-category') { openCategory(); return; }
    if (action === 'edit-category') { openCategory(state.categories.find(c => c.id === rowId)); return; }
    if (action === 'new-product') { openProduct(); return; }
    if (action === 'edit-product' || action === 'correct-principal') { openProduct(state.products.find(p => p.id === rowId), action === 'correct-principal'); return; }
    if (action === 'reset-capital') { resetCapitalForm(); return; }
    if (action === 'edit-capital') {
      const c = state.capitalChanges.find(c => c.id === rowId); const form = $('#capital-form');
      form.elements.change_id.value = c.id; form.elements.date.value = c.date; form.elements.amount.value = (Math.abs(c.amount_cents) / 100).toFixed(2); form.elements.note.value = c.note; form.elements.kind.value = c.amount_cents < 0 ? 'withdraw' : 'add';
      $('.form-error', form).textContent = ''; form.elements.amount.focus(); return;
    }
    if (action === 'restore') { $('#restore-file').click(); return; }
    if (action === 'delete-entry' && !confirm('确定删除这笔记录吗？删除后将重新计算相关统计。')) return;
    if (action === 'delete-category' && !confirm('确定删除这个未使用的分类吗？')) return;
    if (action === 'shutdown' && !confirm('确定退出本地账本吗？已保存的数据会保留。')) return;
    if (action === 'delete-product' && !confirm('确定删除这个没有收益和本金变动记录的产品吗？')) return;
    if (action === 'delete-capital' && !confirm('确定删除这笔本金变动吗？相关历史持有收益率将重新计算。')) return;
    if (action === 'delete-return' && !confirm('确定删除这条收益吗？有本金的日期将重新标记为缺失。')) return;
    button.disabled = true;
    if (action === 'retry-day') await loadInvestmentDetail();
    if (action === 'retry-returns') await loadReturnsEditor(button.dataset.savedDate || '');
    if (action === 'investment-period') { setInvestmentPeriod(button.dataset.period); await loadInvestments(); }
    if (action === 'view-product') { $('#investments-filter-form').elements.product_id.value = String(rowId); await loadInvestments(); }
    if (action === 'record-returns') await openReturns(state.today);
    if (action === 'open-capital') {
      const product = state.products.find(p => p.id === rowId);
      $('#capital-form').elements.product_id.value = rowId; resetCapitalForm();
      $('#capital-dialog-title').textContent = `${product.name} · 追加／赎回`; $('#capital-history').textContent = '正在加载…';
      $('#recurring-form').hidden = true; $('#recurring-settings').open = false; $('#recurring-pending').hidden = true;
      $('#capital-dialog').showModal(); await Promise.all([loadCapitalHistory(rowId), loadRecurring(product)]);
    }
    if (action === 'more-capital') await loadCapitalHistory($('#capital-form').elements.product_id.value, true);
    if (action === 'resolve-periods') {
      const panel = $('#recurring-pending');
      if (panel.dataset.busy) return;
      const dates = $$('[name=pending-date]:checked', panel).map(box => box.value);
      if (!dates.length) throw new Error('请先选择要处理的定投日期');
      panel.dataset.busy = '1';
      try {
        const product = state.products.find(p => p.id === Number($('#capital-form').elements.product_id.value));
        await api(`/investments/products/${product.id}/recurring/pending`, { method: 'POST', body: { action: button.dataset.choice, dates } });
        await Promise.all([loadRecurring(product), loadCapitalHistory(product.id), loadInvestments()]);
        toast(button.dataset.choice === 'post' ? '所选定投已按原定日期补记' : '已跳过所选定投');
      } finally { delete panel.dataset.busy; }
    }
    if (action === 'delete-product') { await api(`/investments/products/${rowId}`, { method: 'DELETE' }); await loadInvestments(); toast('产品已删除'); }
    if (action === 'delete-capital') {
      const productId = $('#capital-form').elements.product_id.value;
      await api(`/investments/products/${productId}/capital-changes/${rowId}`, { method: 'DELETE' });
      if ($('#capital-form').elements.change_id.value === String(rowId)) resetCapitalForm();
      await loadCapitalHistory(productId); await loadInvestments(); toast('本金变动已删除');
    }
    if (action === 'delete-return') {
      await api(`/investments/returns/${rowId}/${button.dataset.date}`, { method: 'DELETE' });
      const row = button.closest('tr[data-product-id]');
      if (row) {
        $$('input', row).forEach(input => { input.value = input.defaultValue = ''; });
        row.cells[3].textContent = '—'; button.dataset.deleted = '1';
      }
      await loadInvestments(); toast('收益已删除');
    }
    if (action === 'delete-entry') { await api(`/entries/${rowId}`, { method: 'DELETE' }); await refreshCategories(); await loadPage(); toast('记录已删除'); }
    if (action === 'delete-category') { await api(`/categories/${rowId}`, { method: 'DELETE' }); await refreshCategories(); renderCategories(); toast('分类已删除'); }
    if (action === 'toggle-category') {
      const c = state.categories.find(item => item.id === rowId);
      await api(`/categories/${rowId}`, { method: 'PUT', body: { name: c.name, active: c.active ? 0 : 1 } });
      await refreshCategories(); renderCategories(); toast(c.active ? '分类已停用，历史记录仍然保留' : '分类已启用');
    }
    if (action === 'page') { state.entryPage = Number(button.dataset.page); await loadEntries(); }
    if (action === 'period') {
      const form = $(`#${button.dataset.target}-filter-form`);
      const now = new Date(`${state.today}T12:00:00`);
      const offset = button.dataset.period === 'last' ? -1 : 0;
      form.elements.from.value = dateString(new Date(now.getFullYear(), button.dataset.period === 'year' ? 0 : now.getMonth() + offset, 1));
      form.elements.to.value = button.dataset.period === 'year' ? `${now.getFullYear()}-12-31` : dateString(new Date(now.getFullYear(), now.getMonth() + offset + 1, 0));
      state.entryPage = 1; await loadPage();
    }
    if (action === 'export') {
      const response = await fetch(`/api/export?${params(state.appliedEntries || filterValues('entries'))}`);
      if (!response.ok) throw new Error((await response.json()).error);
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement('a'); a.href = url; a.download = `收支流水-${state.today}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('流水已导出');
    }
    if (action === 'stats-entries') openFilteredEntries(state.appliedStats || filterValues('stats'));
    if (action === 'stats-category') openFilteredEntries({ ...(state.appliedStats || filterValues('stats')), category_id: rowId });
    if (action === 'backup') { const result = await api('/backups', { method: 'POST', body: {} }); download(`/api/backups/${encodeURIComponent(result.name)}`); await loadData(); toast('备份已创建，正在下载'); }
    if (action === 'refresh-backups') await loadData();
    if (action === 'shutdown') {
      await api('/shutdown', { method: 'POST', body: {} }); state.stopped = true; disposeCharts();
      $('main').innerHTML = '<div class="shutdown-message"><h1>账本已退出</h1><p>已保存记录保留在本机。重新双击启动器可继续使用。</p></div>';
      $$('nav a').forEach(link => { link.removeAttribute('href'); });
    }
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = state.stopped || button.dataset.deleted === '1'; }
});
$('#restore-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  const restoreButton = $('[data-action="restore"]');
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('备份文件不能超过 20 MB');
    if (!confirm(`恢复“${file.name}”将替换当前全部流水、分类和理财数据。v1 备份只含收支数据。恢复 v2 备份后，如需使用定投，仍需手动开启定投设置。程序会先保存恢复前备份。确定继续吗？`)) return;
    restoreButton.disabled = true; $('#restore-status').textContent = '正在检查并恢复账本，请稍候…';
    const result = await api('/restore', { method: 'POST', raw: true, body: await file.arrayBuffer() });
    state.rows.clear(); await refreshCategories(); $('#quick-entry').innerHTML = entryForm('quick-entry-form'); state.entryPage = 1;
    state.products = []; state.appliedInvestments = null; $('#investments-filter-form').reset(); $('#investment-detail-date').value = '';
    $('#restore-status').textContent = `已恢复 ${result.entries} 笔流水、${result.categories} 个分类、${result.products} 个理财产品、${result.returns} 条收益和 ${result.capital_changes} 笔本金变动；原账本已备份。`;
    await loadData(); toast('账本恢复完成');
  } catch (error) { $('#restore-status').textContent = error.message; toast(error.message, true); }
  finally { event.target.value = ''; restoreButton.disabled = false; }
});
window.addEventListener('resize', () => state.charts.forEach(chart => chart.resize()));
document.addEventListener('cancel', event => {
  if (event.target.querySelector('[data-busy]')) event.preventDefault();
}, true);
window.addEventListener('hashchange', navigate);
window.addEventListener('focus', () => {
  const today = dateString(new Date());
  if (state.today && state.today !== today && !state.stopped) {
    state.today = today; state.month = { from: today.slice(0, 8) + '01', to: dateString(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0)) };
    $('#home-period').textContent = `${today.slice(0, 4)} 年 ${Number(today.slice(5, 7))} 月`;
  }
});
(async () => {
  try {
    const data = await api('/bootstrap'); Object.assign(state, data);
    $('#home-period').textContent = `${state.today.slice(0, 4)} 年 ${Number(state.today.slice(5, 7))} 月`;
    $('#quick-entry').innerHTML = entryForm('quick-entry-form');
    renderFilters('entries'); renderFilters('stats'); await navigate();
  } catch (error) { $('#connection-error').textContent = error.message; $('#connection-error').hidden = false; }
})();
