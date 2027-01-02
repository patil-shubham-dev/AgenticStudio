// Small deterministic DOM/clock harness for animation lifecycle tests. It implements only the
// browser surface React's client renderer and the animation hosts read (elements, attributes,
// dataset, events, observers, timers, rAF, matchMedia, canvas contexts), leaving WebGL/canvas
// backend behaviour to the caller's getContext hook.

export function createControlledDom(options = {}) {
  let now = 0, nextId = 0;
  const timers = new Map(), frames = new Map(), observers = new Set(), resizeObservers = new Set();
  const mediaQueries = new Map();

  function notifyMutation(target, attributeName, oldValue) {
    for (const observer of [...observers]) {
      if (!observer.targets.has(target)) continue;
      const config = observer.targets.get(target);
      if (config.attributes === false && !attributeName) continue;
      if (attributeName && Array.isArray(config.attributeFilter) && !config.attributeFilter.includes(attributeName)) continue;
      observer.callback([{ type: 'attributes', attributeName, oldValue, target }], observer);
    }
  }

  class EventTargetMixin {}
  const eventMixin = {
    addEventListener(type, fn, opts = false) {
      if (!fn) return;
      const list = (this.__listeners ??= new Map());
      if (!list.has(type)) list.set(type, []);
      list.get(type).push({ fn, once: typeof opts === 'object' && !!opts.once });
    },
    removeEventListener(type, fn) {
      const list = this.__listeners?.get(type);
      if (!list) return;
      this.__listeners.set(type, list.filter((entry) => entry.fn !== fn));
    },
    dispatchEvent(event) {
      event.target ??= this;
      event.currentTarget = this;
      const list = [...(this.__listeners?.get(event.type) ?? [])];
      for (const entry of list) {
        if (entry.once) this.removeEventListener(event.type, entry.fn);
        entry.fn.call(this, event);
      }
      return !event.defaultPrevented;
    },
  };

  class Element extends EventTargetMixin {
    constructor(tag) {
      super();
      Object.assign(this, {
        tagName: String(tag).toUpperCase(), nodeName: String(tag).toUpperCase(), localName: String(tag),
        nodeType: 1, namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: document,
        childNodes: [], parentNode: null, attributes: new Map(),
      });
      const element = this;
      this.style = {
        setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; },
        transition: '', transitionDuration: '', opacity: '', visibility: '', transform: '',
        left: '', top: '', width: '', height: '', backgroundImage: '',
      };
      this.dataset = new Proxy({}, {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined;
          return element.getAttribute(`data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`) ?? undefined;
        },
        set(_target, prop, value) {
          element.setAttribute(`data-${String(prop).replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`, String(value));
          return true;
        },
        deleteProperty(_target, prop) {
          element.removeAttribute(`data-${String(prop).replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`);
          return true;
        },
      });
    }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get firstChild() { return this.childNodes[0] ?? null; }
    get nextSibling() { const list = this.parentNode?.childNodes; return list ? list[list.indexOf(this) + 1] ?? null : null; }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(value) { this.setAttribute('class', value); }
    get textContent() { return ''; }
    set textContent(_value) { this.childNodes = []; }
    setAttribute(k, v) {
      const old = this.getAttribute(k);
      this.attributes.set(k, String(v));
      notifyMutation(this, k, old);
      if (typeof options.onAttribute === 'function') options.onAttribute(this, k, old, String(v));
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { const old = this.getAttribute(k); this.attributes.delete(k); notifyMutation(this, k, old); }
    appendChild(child) {
      child.parentNode?.removeChild(child);
      this.childNodes.push(child);
      child.parentNode = this;
      if (child.nodeType === 3) child.ownerDocument = this.ownerDocument;
      return child;
    }
    append(...children) { children.forEach((child) => this.appendChild(child)); }
    insertBefore(child, ref) {
      child.parentNode?.removeChild(child);
      const index = ref ? this.childNodes.indexOf(ref) : -1;
      if (index < 0) this.childNodes.push(child); else this.childNodes.splice(index, 0, child);
      child.parentNode = this;
      return child;
    }
    removeChild(child) {
      const index = this.childNodes.indexOf(child);
      if (index >= 0) this.childNodes.splice(index, 1);
      child.parentNode = null;
      return child;
    }
    remove() { this.parentNode?.removeChild(this); }
    contains(node) { for (let x = node; x; x = x.parentNode) if (x === this) return true; return false; }
    closest() { return null; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
    getContext(type, attrs) { return options.getContext?.(this, type, attrs) ?? null; }
    animate(keyframes, timing) {
      return options.animate?.(this, keyframes, timing) ?? { finished: Promise.resolve(), cancel() {}, play() {}, pause() {}, playState: 'running', currentTime: 0 };
    }
  }
  Object.assign(Element.prototype, eventMixin);

  class ResizeObserver {
    constructor(callback) { this.callback = callback; this.targets = new Map(); this.disconnected = false; resizeObservers.add(this); }
    observe(target, config) { this.targets.set(target, config); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); this.disconnected = true; resizeObservers.delete(this); }
    trigger(target, entry) { if (this.targets.has(target)) this.callback([entry], this); }
  }
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.targets = new Map(); observers.add(this); }
    observe(target, config) { this.targets.set(target, config); }
    disconnect() { this.targets.clear(); observers.delete(this); }
  }
  class ResizeObserverEntry {
    get devicePixelContentBoxSize() { return []; }
  }

  const document = Object.assign(Object.create(eventMixin), {
    nodeType: 9, nodeName: '#document', hidden: false, activeElement: null, readyState: 'complete',
  });
  document.fonts = { load: () => Promise.resolve([]) };
  document.documentElement = new Element('html');
  document.head = document.documentElement.appendChild(new Element('head'));
  document.body = document.documentElement.appendChild(new Element('body'));
  document.createElement = (tag) => new Element(tag);
  document.createTextNode = (value) => ({ nodeType: 3, nodeName: '#text', textContent: value, ownerDocument: document, parentNode: null });
  document.createComment = (value) => ({ nodeType: 8, nodeName: '#comment', textContent: value, ownerDocument: document, parentNode: null });

  const media = (query) => {
    if (!mediaQueries.has(query)) {
      const listeners = new Set();
      mediaQueries.set(query, {
        media: query, matches: false,
        addEventListener(_type, fn) { listeners.add(fn); },
        removeEventListener(_type, fn) { listeners.delete(fn); },
        listeners,
        set(next) { this.matches = next; for (const fn of [...listeners]) fn({ type: 'change', matches: next, media: query }); },
      });
    }
    return mediaQueries.get(query);
  };

  const storage = new Map();
  const window = Object.assign(Object.create(eventMixin), {
    focused: true, document, devicePixelRatio: 2, HTMLIFrameElement: class {},
    ResizeObserver, MutationObserver, ResizeObserverEntry,
    performance: { now: () => now },
    setTimeout(fn, ms = 0) { const id = ++nextId; timers.set(id, { at: now + Math.max(0, ms), fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { const id = ++nextId; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    matchMedia: options.matchMedia ?? media,
    getComputedStyle: () => options.computedStyle ?? { fontFamily: 'ui-monospace', color: 'rgb(137, 135, 129)', colorScheme: 'light' },
    crypto: { getRandomValues(array) { array[0] = 0x2468ace; return array; } },
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    location: { href: 'http://localhost/' },
  });
  document.defaultView = window;
  document.hasFocus = () => window.focused;
  const pixelRatio = () => window.devicePixelRatio;

  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      const timer = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!timer || timer[1].at > end) break;
      now = timer[1].at; timers.delete(timer[0]); timer[1].fn();
    }
    now = end;
  };
  const flushFrames = async (timestamp = now) => {
    const callbacks = [...frames.entries()];
    frames.clear();
    for (const [, fn] of callbacks) fn(timestamp);
  };
  return {
    window, document, media, timers, frames, observers, resizeObservers, advance, flushFrames,
    get now() { return now; },
    set now(value) { now = value; },
    listenerCount(target, type) { return target.__listeners?.get(type)?.length ?? 0; },
  };
}

export async function withGlobals(env, run) {
  const saved = ['window', 'document', 'localStorage', 'MutationObserver', 'ResizeObserver', 'ResizeObserverEntry']
    .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const [name, value] of [
    ['window', env.window], ['document', env.document], ['localStorage', env.window.localStorage],
    ['MutationObserver', env.window.MutationObserver], ['ResizeObserver', env.window.ResizeObserver],
    ['ResizeObserverEntry', env.window.ResizeObserverEntry],
  ]) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try { return await run(); }
  finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  }
}
