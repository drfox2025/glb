import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

function createUnifiedWidgetDom(href = 'https://gemini.google.com/u/2/app/621a5c3aa37678eb') {
  const byId = new Map();
  const docListeners = new Map();

  function parseCss(el, cssText) {
    for (const part of String(cssText || '').split(';')) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const rawProp = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      const camel = rawProp.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      el.style[camel] = val;
    }
  }

  function findByIdInTree(node, targetId) {
    if (!node) return null;
    if (node.id === targetId) return node;
    for (const ch of (node.children || [])) {
      const hit = findByIdInTree(ch, targetId);
      if (hit) return hit;
    }
    return null;
  }

  function makeEl(tag, text = '', attrs = {}, registerGlobal = true) {
    const listeners = new Map();
    const styleObj = {};
    let _id = attrs.id || '';
    const classSet = new Set(String(attrs.className || '').split(/\s+/).filter(Boolean));
    const el = {
      nodeType: 1,
      tagName: String(tag || 'DIV').toUpperCase(),
      textContent: text,
      innerText: text,
      value: attrs.value || '',
      options: [],
      children: [],
      childNodes: [],
      parentElement: null,
      shadowRoot: null,
      ownerShadow: null,
      onclick: null,
      title: '',
      isConnected: true,
      _attrs: new Map(Object.entries(attrs)),
      style: new Proxy(styleObj, {
        set(target, prop, val) {
          if (prop === 'cssText') parseCss({ style: target }, val);
          else target[prop] = val;
          return true;
        }
      }),
      get firstChild() { return this.children[0] || null; },
      get id() { return _id; },
      set id(v) {
        if (registerGlobal && _id && byId.get(_id) === this) byId.delete(_id);
        _id = String(v || '');
        if (registerGlobal && _id && !this.ownerShadow) byId.set(_id, this);
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classSet.add(c)),
        remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
        toggle: (c, force) => {
          const next = force !== undefined ? Boolean(force) : !classSet.has(c);
          if (next) classSet.add(c); else classSet.delete(c);
          return next;
        },
        contains: (c) => classSet.has(c)
      },
      setAttribute(k, v) { this._attrs.set(k, String(v)); if (k === 'id') this.id = v; },
      getAttribute(k) { return k === 'id' ? _id : (this._attrs.get(k) ?? null); },
      hasAttribute(k) { return k === 'id' ? Boolean(_id) : this._attrs.has(k); },
      removeAttribute(k) { this._attrs.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        if (!listeners.has(type)) return;
        listeners.set(type, listeners.get(type).filter((x) => x !== fn));
      },
      dispatchEvent(ev) {
        ev.target = ev.target || this;
        let stopped = false;
        ev.stopPropagation = () => { stopped = true; };
        ev.preventDefault = () => {};
        for (const fn of (listeners.get(ev.type) || [])) fn(ev);
        if (ev.type === 'click' && typeof this.onclick === 'function') this.onclick(ev);
        if (!stopped && ev.bubbles) {
          if (this.parentElement) this.parentElement.dispatchEvent(ev);
          else if (!this.ownerShadow) {
            for (const fn of (docListeners.get(ev.type) || [])) fn(ev);
          }
        }
        return true;
      },
      click() {
        this.dispatchEvent({ type: 'click', button: 0, bubbles: true });
      },
      markShadowRecursive(sr) {
        this.ownerShadow = sr;
        if (_id && byId.get(_id) === this) byId.delete(_id);
        for (const ch of this.children) ch.markShadowRecursive?.(sr);
      },
      appendChild(c) {
        if (c && typeof c === 'object') {
          c.parentElement = this;
          if (this.ownerShadow) c.markShadowRecursive?.(this.ownerShadow);
          this.children.push(c);
          this.childNodes.push(c);
          if (this.tagName === 'SELECT' && c.tagName === 'OPTION') {
            this.options.push(c);
            if (!this.value) this.value = c.value;
          }
        }
        return c;
      },
      removeChild(c) {
        this.children = this.children.filter((x) => x !== c);
        this.childNodes = this.children;
        if (this.tagName === 'SELECT') this.options = this.options.filter((x) => x !== c);
        return c;
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.childNodes = [];
        if (this.tagName === 'SELECT') { this.options = []; this.value = ''; }
        nodes.forEach((n) => this.appendChild(n));
      },
      append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
      remove() {
        this.isConnected = false;
        if (_id && byId.get(_id) === this) byId.delete(_id);
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
        }
      },
      attachShadow() {
        const sr = {
          activeElement: null,
          children: [],
          appendChild(child) {
            child.parentElement = null;
            child.markShadowRecursive?.(sr);
            this.children.push(child);
            return child;
          },
          getElementById(id) {
            for (const ch of this.children) {
              const found = findByIdInTree(ch, id);
              if (found) return found;
            }
            return null;
          },
          querySelectorAll: () => [],
          addEventListener(type, fn) { el.addEventListener(type, fn); }
        };
        this.shadowRoot = sr;
        return sr;
      },
      getBoundingClientRect() {
        const w = parseInt(this.style.width, 10) || 56;
        const h = parseInt(this.style.minHeight || this.style.height, 10) || 58;
        const rightGap = parseInt(this.style.right, 10) || 8;
        const top = parseInt(this.style.top, 10) || 670;
        const right = 1280 - rightGap;
        return { width: w, height: h, top, bottom: top + h, left: right - w, right };
      },
      getClientRects() { return [this.getBoundingClientRect()]; },
      matches() { return false; },
      closest() { return null; },
      querySelectorAll() { return []; },
      querySelector() { return null; }
    };
    if (registerGlobal && _id) byId.set(_id, el);
    return el;
  }

  const body = makeEl('BODY');
  const stale = makeEl('DIV', 'stale', { id: 'glb-tm-shadow-host' });
  body.appendChild(stale);
  const editor = makeEl('DIV', '', { className: 'ql-editor' });
  body.appendChild(editor);

  const u = new URL(href);
  const pillCalls = [];
  let confirmCalls = 0;

  const documentObj = {
    body,
    documentElement: body,
    title: 'Computer MCP skills - Gemini',
    visibilityState: 'visible',
    hidden: false,
    hasFocus: () => true,
    createElement: (t) => makeEl(t),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatchEvent(ev) {
      for (const fn of (docListeners.get(ev.type) || [])) fn(ev);
    }
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    WeakSet,
    WeakMap,
    Map,
    Set,
    Promise,
    Math,
    Date,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    Uint8Array,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    performance: { now: () => Date.now() },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    AbortController,
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.get(k) ?? null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); }
    },
    location: {
      href: u.toString(),
      protocol: u.protocol,
      hostname: u.hostname,
      origin: u.origin,
      pathname: u.pathname
    },
    confirm: () => { confirmCalls++; return true; },
    getComputedStyle: (el) => ({
      display: el?.style?.display || 'block',
      visibility: 'visible',
      opacity: '1',
      borderRadius: el?.style?.borderRadius || '13px'
    }),
    fetch: async (rawUrl, opts = {}) => {
      const urlStr = String(rawUrl);
      if (urlStr.includes('/nudge')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            seq: 2,
            activeWorkspace: 'sunstone25d',
            workspaceRoots: { mcp: 'C:\\Projects\\glb', sunstone25d: 'C:\\Projects\\sunstone25d' },
            conversationBinding: { workspace: 'sunstone25d', mode: 'read_only' },
            latestUndoableTurn: { turnId: 'turn-42', summary: 'Updated shader' }
          })
        };
      }
      const bodyObj = opts.body ? JSON.parse(opts.body) : {};
      pillCalls.push({ url: urlStr, body: bodyObj });
      if (urlStr.endsWith('/bind')) return { ok: true, json: async () => ({ ok: true, binding: { workspace: bodyObj.workspace, mode: bodyObj.mode } }) };
      if (urlStr.endsWith('/steer')) return { ok: true, json: async () => ({ ok: true }) };
      if (urlStr.endsWith('/undo')) return { ok: true, json: async () => ({ ok: true, undoneTurnId: 'turn-42', restored: ['a.js'], trashed: [] }) };
      if (urlStr.endsWith('/rebind')) return { ok: true, json: async () => ({ ok: true, reboundCount: 2, activeOrigin: '127.0.0.1:8788' }) };
      return { ok: true, json: async () => ({ ok: true }) };
    },
    document: documentObj
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox.window;
  sandbox.window.innerWidth = 1280;
  sandbox.window.innerHeight = 800;
  sandbox.globalThis = sandbox;

  return { sandbox, byId, pillCalls, getConfirmCalls: () => confirmCalls };
}

test('Unified Bottom-Right Control (Trusted-Types DOM): eliminates #glb-tm-shadow-host and merges Bind, Safety Mode, Steer, Undo, Rebind & Auto-Pilot into #gemini-autopilot-badge', async () => {
  const src = await fs.readFile(path.resolve('chrome-extension/content.js'), 'utf8');
  assert.ok(!src.includes("host.id = 'glb-tm-shadow-host'"), 'content.js must not create separate #glb-tm-shadow-host widget');
  assert.ok(!src.includes(['.inner', 'HTML'].join('')), 'content.js must remain 100% Trusted-Types safe');
  assert.ok(src.includes('#1D4ED8') || src.includes('#1d4ed8'), 'Primary buttons must use #1D4ED8 accessible blue');

  const env = createUnifiedWidgetDom();
  vm.runInNewContext(src, env.sandbox, { filename: 'chrome-extension/content.js' });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(env.byId.get('glb-tm-shadow-host') ?? null, null, 'Stale second widget must be removed on boot');

  const badge = env.byId.get('gemini-autopilot-badge');
  const pop = env.byId.get('gemini-autopilot-popover');
  assert.ok(badge, '#gemini-autopilot-badge must exist');
  assert.ok(pop, '#gemini-autopilot-popover must exist');
  assert.equal(pop.style.display, 'none', 'Popover must start hidden so only 1 button is visible');

  const rect = badge.getBoundingClientRect();
  assert.ok(rect.width >= 48 && rect.width <= 62, `Resting badge width=${rect.width}`);
  assert.ok(rect.height >= 48 && rect.height <= 68, `Resting badge height=${rect.height}`);

  badge.click();
  assert.equal(env.getConfirmCalls(), 0, 'Badge click must toggle popover without confirm() popup');
  assert.equal(pop.style.display, 'block', 'Popover must open on badge click');

  const sr = pop.shadowRoot;
  assert.ok(sr, 'Popover must use isolated Shadow DOM');
  assert.match(sr.getElementById('lbl')?.textContent || '', /sunstone25d/i);
  assert.equal(sr.getElementById('wsSel')?.value, 'sunstone25d');
  assert.equal(sr.getElementById('modeSel')?.value, 'read_only');

  sr.getElementById('apToggleBtn').click();
  assert.equal(env.byId.get('gemini-autopilot-status')?.textContent, '⏸');
  assert.equal(env.byId.get('gemini-autopilot-force')?.textContent, '▶ ON');
  sr.getElementById('apToggleBtn').click();
  assert.equal(env.byId.get('gemini-autopilot-status')?.textContent, 'AP');

  let leakedKeydown = false;
  env.sandbox.document.addEventListener('keydown', () => { leakedKeydown = true; });

  sr.getElementById('modeSel').value = 'inherit';
  sr.getElementById('bindBtn').click();

  const steerInp = sr.getElementById('steerInp');
  steerInp.value = 'Merge floating controls cleanly';
  steerInp.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });

  sr.getElementById('undoBtn').click();
  sr.getElementById('rebindBtn').click();

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(leakedKeydown, false, 'Keystrokes in steer input must not bubble out to host Gemini page');
  const calledUrls = env.pillCalls.map((c) => c.url);
  assert.ok(calledUrls.some((u) => u.endsWith('/api/autopilot/bind')));
  assert.ok(calledUrls.some((u) => u.endsWith('/api/autopilot/steer')));
  assert.ok(calledUrls.some((u) => u.endsWith('/api/autopilot/undo')));
  assert.ok(calledUrls.some((u) => u.endsWith('/api/autopilot/rebind')));

  // Pressing Escape closes the open popover cleanly
  env.sandbox.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(pop.style.display, 'none', 'Escape must close open unified popover');
  assert.equal(badge.getAttribute('aria-expanded'), 'false');

  // Re-open and click outside to dismiss
  badge.click();
  assert.equal(pop.style.display, 'block');
  env.sandbox.document.dispatchEvent({ type: 'pointerdown', target: env.sandbox.document.body, composedPath: () => [env.sandbox.document.body] });
  assert.equal(pop.style.display, 'none', 'Outside pointerdown must close open unified popover');

  // Hot-upgrade stop(..., true) must tear down both badge and popover cleanly
  env.sandbox.window._geminiAutoPilotController.stop('Upgrade test', true);
  assert.equal(env.byId.get('gemini-autopilot-badge') ?? null, null);
  assert.equal(env.byId.get('gemini-autopilot-popover') ?? null, null);
});
