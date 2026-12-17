// 全局搜索结果的短时缓存：点进会话再回搜索页，直接还原上次的查询与结果，不重新检索。
// 走真实的 SearchPanel 组件（mini hooks 运行时），stub 掉 search / fetch。
const { readFileSync } = require('node:fs');
const path = require('node:path');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, ok: !!cond, extra });

// ---- mini hooks 运行时（只实现 SearchPanel 用到的：useState/useEffect/useCallback/useRef）
let activeCtx = null;
const React = {
  Fragment: 'Fragment',
  createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(9) }),
  useState(init) {
    const ctx = activeCtx;
    const i = ctx.cursor++;
    if (!(i in ctx.hooks)) ctx.hooks[i] = { v: typeof init === 'function' ? init() : init };
    const slot = ctx.hooks[i];
    const set = (next) => {
      const val = typeof next === 'function' ? next(slot.v) : next;
      if (!Object.is(val, slot.v)) { slot.v = val; ctx.dirty = true; }
    };
    return [slot.v, set];
  },
  useEffect(fn, deps) {
    const ctx = activeCtx;
    const i = ctx.cursor++;
    const prev = ctx.hooks[i];
    const changed = !prev || !deps || !prev.deps
      || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
    if (changed) {
      if (prev && typeof prev.cleanup === 'function') prev.cleanup();
      ctx.hooks[i] = { deps: deps || null, cleanup: undefined, fn, pending: true };
      ctx.pending.push(i);
    } else if (deps) {
      prev.deps = deps;
    }
  },
  useCallback(fn, deps) {
    const ctx = activeCtx;
    const i = ctx.cursor++;
    const prev = ctx.hooks[i];
    if (!prev || !deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]))) {
      ctx.hooks[i] = { deps: deps || null, fn };
    }
    return ctx.hooks[i].fn;
  },
  useRef(init) {
    const ctx = activeCtx;
    const i = ctx.cursor++;
    if (!(i in ctx.hooks)) ctx.hooks[i] = { current: init };
    return ctx.hooks[i];
  },
};

function renderInstance(inst) {
  activeCtx = inst.ctx;
  inst.ctx.cursor = 0;
  inst.ctx.dirty = false;
  inst.ctx.pending = [];
  inst.tree = inst.comp(inst.props);
  for (const idx of inst.ctx.pending) {
    const slot = inst.ctx.hooks[idx];
    if (slot && slot.pending) {
      slot.pending = false;
      slot.cleanup = slot.fn();
    }
  }
  activeCtx = null;
}
function mount(comp, props) {
  const inst = { comp, props, tree: null, ctx: { hooks: [], cursor: 0, dirty: false, pending: [] } };
  renderInstance(inst);
  return inst;
}
function unmount(inst) {
  for (const slot of inst.ctx.hooks) {
    if (slot && typeof slot.cleanup === 'function') slot.cleanup();
  }
}
const rerender = (inst) => { if (inst.ctx.dirty) renderInstance(inst); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findByClass(node, cls, out = []) {
  if (!node || typeof node !== 'object') return out;
  const cn = node.props && node.props.className;
  if (typeof cn === 'string' && cn.split(/\s+/).includes(cls)) out.push(node);
  for (const c of node.children || []) findByClass(c, cls, out);
  return out;
}
function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children || []);
}
const hasRow = (inst, id) => findByClass(inst.tree, 'ssv-rowWrap')
  .some((row) => row.props && row.props.key === id);
const inputValue = (inst) => {
  const el = findByClass(inst.tree, 'ssv-input')[0];
  return el && el.props.value;
};
const pressEnter = (inst, value) => {
  const el = findByClass(inst.tree, 'ssv-input')[0];
  el.props.onChange({ target: { value } });
  renderInstance(inst);
};

// ---- 全局 stub
const storage = new Map();
const counters = { search: 0, events: 0, state: 0, lastTools: null };
let searchDelay = 0;
const searchImpl = async (q) => {
  counters.search += 1;
  if (searchDelay) await sleep(searchDelay);
  return {
    ok: true,
    value: {
      items: [{ sessionId: 's1', snippet: q + ' 的片段' }],
      hasMore: false,
    },
  };
};
const fetchImpl = async (url) => {
  if (String(url).startsWith('/ssv-search/state')) {
    counters.state += 1;
    return { ok: true, text: async () => JSON.stringify({ subagent: [], archived: [] }) };
  }
  if (String(url).startsWith('/ssv-search/events')) {
    counters.events += 1;
    const q = new URL(url, 'http://x').searchParams;
    counters.lastTools = q.get('tools');
    return {
      ok: true,
      text: async () => JSON.stringify({
        hits: [{ sessionId: 's1', seq: 7, type: 'assistant/message', snippet: 'alpha 的命中', time: 1000 }],
        counts: { s1: 1 },
      }),
    };
  }
  return { ok: false, status: 404, text: async () => '' };
};

const captured = { slots: [] };
global.window = {
  __ModuleLoader__: { load: (mod) => { captured.modules = [mod]; } },
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  getSelection: () => null,
  innerHeight: 900,
  fetch: fetchImpl,
};
global.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
  createTreeWalker: () => ({ nextNode: () => false }),
  createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [] }),
  createElement: () => ({ style: {}, dataset: {}, appendChild() {}, textContent: '' }),
  createDocumentFragment: () => ({ appendChild() {} }),
  addEventListener: () => {},
  removeEventListener: () => {},
  body: { nodeType: 1 },
  hidden: false,
};

const src = readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8');
const requireStub = (name) => (name === 'react' ? React : {});
// eslint-disable-next-line no-eval
eval(src);
const mod = captured.modules[0];
const plugin = mod.factory(requireStub);
const ctx = {
  slots: {
    inject: (name, cb) => { captured.slots.push({ name, cb }); },
    register: (opts, comp) => ({ slot: opts.name, opts, comp }),
  },
  locale: { register: () => {}, bind: () => (k, a) => (a && a.count !== undefined ? `${k}:${a.count}` : k) },
  effect: (fn) => { fn(); },
  layout: { selectPanel: () => {} },
  sessions: { using: () => Promise.resolve(), list: { getSnapshot: () => ({ ids: [], byId: {} }) } },
  uiWorkspace: { openSession: () => {} },
};
plugin.apply(ctx);
const mainReg = captured.slots.find((s) => s.name === 'main').cb();
const SearchPanel = mainReg.comp;
const t = (k, a) => (a && a.count !== undefined ? `${k}:${a.count}` : k);
const props = {
  search: searchImpl,
  listSnapshot: () => ({ ids: [], byId: {} }),
  currentSessionId: () => undefined,
  sessionTitle: (id) => '会话 ' + id,
  sessionTime: () => 1000,
  openSession: () => {},
  close: () => {},
  revealHit: () => {},
  t,
};

(async () => {
  // ---- A) 搜索一次 → 卸载（点进会话）→ 重新挂载（回搜索页）：还原查询与结果，0 次网络请求
  const inst1 = mount(SearchPanel, props);
  check('初始输入框为空', inputValue(inst1) === '', JSON.stringify(inputValue(inst1)));
  pressEnter(inst1, 'alpha');
  await sleep(280);
  rerender(inst1);
  check('第一次搜索走网关 1 次', counters.search === 1, String(counters.search));
  check('逐条命中路由 1 次', counters.events === 1, String(counters.events));
  check('结果列表有 s1', hasRow(inst1, 's1'));
  check('命中数显示 1 处', findByClass(inst1.tree, 'ssv-rowCount').some((n) => textOf(n) === 'hits:1'), JSON.stringify(findByClass(inst1.tree, 'ssv-rowCount').map(textOf)));
  unmount(inst1);

  const before = { ...counters };
  const inst2 = mount(SearchPanel, props);
  check('重挂载输入框还原为 alpha', inputValue(inst2) === 'alpha', JSON.stringify(inputValue(inst2)));
  check('重挂载立刻有结果（无需等待）', hasRow(inst2, 's1'));
  check('重挂载后搜索调用 0 次', counters.search === before.search, String(counters.search));
  check('重挂载后命中路由 0 次', counters.events === before.events, String(counters.events));
  await sleep(300);
  rerender(inst2);
  check('重挂载等过 200ms 去抖后仍 0 次搜索', counters.search === before.search, String(counters.search));
  check('重挂载等过 200ms 去抖后仍 0 次命中路由', counters.events === before.events, String(counters.events));
  check('结果仍在', hasRow(inst2, 's1'));

  // ---- B) 清空关键词 → 记住"空查询"，再挂载不会还原旧词
  pressEnter(inst2, '');
  await sleep(260);
  rerender(inst2);
  check('清空后列表清空', findByClass(inst2.tree, 'ssv-rowWrap').length === 0);
  const beforeEmpty = counters.search;
  unmount(inst2);
  const inst3 = mount(SearchPanel, props);
  check('清空后重挂载输入框为空', inputValue(inst3) === '', JSON.stringify(inputValue(inst3)));
  check('清空后重挂载没有旧结果', findByClass(inst3.tree, 'ssv-rowWrap').length === 0);
  await sleep(260);
  check('空查询不触发搜索', counters.search === beforeEmpty, String(counters.search));

  // ---- C) 再输入同一个词：命中短时缓存，0 次网络请求，结果立刻回来
  pressEnter(inst3, 'alpha');
  await sleep(260);
  rerender(inst3);
  check('输入缓存过的词走缓存，结果回来', hasRow(inst3, 's1'));
  check('缓存命中不再走网关', counters.search === beforeEmpty, String(counters.search));
  check('缓存命中不再打命中路由', counters.events === before.events, String(counters.events));
  check('缓存命中后结果仍在', hasRow(inst3, 's1'));

  // ---- D) 开关变化 → 缓存键不同 → 重新检索（不会被旧结果误用）
  const toolsBox = findByClass(inst3.tree, 'ssv-prefs')[0].children
    .flatMap((lbl) => (lbl && lbl.children ? lbl.children : []))
    .find((c) => c && c.props && c.props.type === 'checkbox');
  check('找得到「含工具输出」开关', !!toolsBox);
  toolsBox.props.onChange({ target: { checked: true } });
  renderInstance(inst3);
  await sleep(280);
  rerender(inst3);
  check('开关变化后重新搜索', counters.search === beforeEmpty + 1, String(counters.search));
  check('重新搜索带上 tools=1', counters.lastTools === '1', String(counters.lastTools));
  unmount(inst3);

  // ---- E) 超过 TTL（5 分钟）→ 缓存失效，重新挂载后重新检索
  const realNow = Date.now;
  const saved = realNow();
  Date.now = () => saved + 6 * 60 * 1000;
  const beforeStale = counters.search;
  const inst4 = mount(SearchPanel, props); // 当前偏好 tools=1，对应上面 D 写入的缓存（已过期）
  check('TTL 过期后仍还原查询词', inputValue(inst4) === 'alpha', JSON.stringify(inputValue(inst4)));
  check('TTL 过期后不立刻显示旧结果', !hasRow(inst4, 's1'));
  await sleep(280);
  rerender(inst4);
  check('TTL 过期后重新搜索', counters.search === beforeStale + 1, String(counters.search));
  check('重新搜索后结果回来', hasRow(inst4, 's1'));
  Date.now = realNow;
  unmount(inst4);

  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed += 1;
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
  }
  console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
