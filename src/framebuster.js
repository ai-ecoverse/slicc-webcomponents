const PREFIX = 'slicc-framebuster:';
const VERSION = 1;
const KINDS = new Set(['element', 'page', 'text', 'virtual']);
const SCHEMES = new Set(['http:', 'https:']);
const encoder = new TextEncoder();

export const TAG = 'slicc-framebuster';
export const SANDBOX = 'allow-scripts allow-same-origin allow-forms';
export const NAME_PREFIX = 'slicc-framebuster-';
export const MARK = 'data-slicc-framebuster';
export const FIXED = Object.freeze([
  'allow',
  'allowfullscreen',
  'allowpaymentrequest',
  'name',
  'referrerpolicy',
  'sandbox',
  'src',
  'srcdoc',
  'style',
  'title',
]);
export const MESSAGES = Object.freeze({
  hello: `${PREFIX}hello`,
  batch: `${PREFIX}batch`,
  pins: `${PREFIX}pins`,
});
export const EVENTS = Object.freeze({
  load: 'slicc-framebuster-load',
  annotations: 'slicc-framebuster-annotations',
  refused: 'slicc-framebuster-refused',
});
export const LIMITS = Object.freeze({
  annotations: 200,
  annotationBytes: 65_536,
  batchChars: 1_000_000,
  chars: 2_000_000,
  depth: 16,
  id: 64,
  interval: 500,
  nesting: 1024,
  nodes: 200_000,
});

const isPlainObject = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

function copy(value, depth, budget) {
  budget.nodes += 1;
  if (budget.nodes > LIMITS.nodes) return undefined;
  if (typeof value === 'string') {
    budget.chars += value.length;
    return budget.chars > LIMITS.chars ? undefined : value;
  }
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object' || depth >= LIMITS.depth || budget.seen.has(value))
    return undefined;
  budget.seen.add(value);
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const inner = copy(item, depth + 1, budget);
      if (inner === undefined) return undefined;
      out.push(inner);
    }
    return out;
  }
  if (!isPlainObject(value)) return undefined;
  const out = {};
  for (const key of Object.keys(value)) {
    budget.chars += key.length;
    if (budget.chars > LIMITS.chars) return undefined;
    const inner = copy(value[key], depth + 1, budget);
    if (inner === undefined) return undefined;
    Object.defineProperty(out, key, {
      value: inner,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function plain(value) {
  return copy(value, 0, { nodes: 0, chars: 0, seen: new Set() });
}

export function acceptAnnotation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (typeof value.id !== 'string' || value.id.length === 0 || value.id.length > LIMITS.id)
    return undefined;
  if (!KINDS.has(value.kind)) return undefined;
  if (encoder.encode(JSON.stringify(value)).length > LIMITS.annotationBytes) return undefined;
  return value;
}

export function acceptAnnotations(value) {
  const copy = plain(value);
  if (!Array.isArray(copy) || copy.length > LIMITS.annotations) return undefined;
  if (JSON.stringify(copy).length > LIMITS.batchChars) return undefined;
  return copy.every((item) => acceptAnnotation(item)) ? copy : undefined;
}

export function acceptMessage(data) {
  if (!isPlainObject(data) || data.v !== VERSION) return undefined;
  if (data.type === MESSAGES.hello) return { type: MESSAGES.hello };
  if (data.type !== MESSAGES.batch) return undefined;
  const annotations = acceptAnnotations(data.annotations);
  return annotations && annotations.length > 0 ? { type: MESSAGES.batch, annotations } : undefined;
}

export function resolveAllowed(answer, request) {
  const wanted = isPlainObject(answer) ? answer : {};
  let url = request.url;
  if (wanted.src !== undefined) {
    if (typeof wanted.src !== 'string') return undefined;
    const parsed = parseSource(wanted.src, request.url, []);
    if (parsed.origin !== request.origin) return undefined;
    url = parsed.url;
  }
  const attributes = [];
  if (isPlainObject(wanted.attributes)) {
    for (const [name, value] of Object.entries(wanted.attributes)) {
      const lower = name.toLowerCase();
      const fixed = FIXED.includes(lower) || lower.startsWith('on') || lower === MARK;
      if (/^[a-z][a-z0-9-]*$/.test(lower) && !fixed && typeof value === 'string') {
        attributes.push([lower, value]);
      }
    }
  }
  return { url, attributes };
}

export function own(origin, ancestors = []) {
  return [origin, ...Array.from(ancestors)];
}

export function parseSource(value, base, forbidden) {
  let url;
  try {
    url = new URL(String(value), base);
  } catch {
    return { reason: 'invalid-url' };
  }
  if (!SCHEMES.has(url.protocol) || url.username || url.password) return { reason: 'invalid-url' };
  if (forbidden.includes(url.origin)) return { reason: 'same-origin' };
  return { url: url.href, origin: url.origin };
}

const owners = new WeakMap();

const unknown = Object.freeze({ element: null, direct: false });

export function ownerOf(source, lookup = owners) {
  let current = source;
  for (let depth = 0; depth < LIMITS.nesting; depth += 1) {
    if (!current) return null;
    const found = lookup.get(current);
    if (found) return { element: found, direct: depth === 0 };
    let parent;
    try {
      parent = current.parent;
    } catch {
      return unknown;
    }
    if (parent === current) return null;
    current = parent;
  }
  return unknown;
}

const receivers = new WeakMap();

export function guard(event) {
  const found = ownerOf(event.source);
  if (!found) return false;
  event.stopImmediatePropagation();
  if (!found.element) return true;
  const receive = receivers.get(found.element);
  if (found.direct && receive) receive(event);
  else found.element.dropped += 1;
  return true;
}

const Base = globalThis.HTMLElement ?? Object;

export class SliccFramebuster extends Base {
  static observedAttributes = ['src', 'label'];

  #root;
  #frame = null;
  #request = null;
  #allowed = null;
  #generation = 0;
  #pins = [];
  #last = -Infinity;
  #host = null;
  #assisted = false;
  #live = false;

  dropped = 0;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent =
      ':host{display:block;position:relative;min-height:150px}:host([hidden]){display:none}iframe{display:block;border:0;width:100%;height:100%;position:absolute;inset:0}';
    this.#root.append(style);
    receivers.set(this, (event) => this.#receive(event));
  }

  get src() {
    return this.getAttribute('src') ?? '';
  }

  set src(value) {
    this.setAttribute('src', value);
  }

  get label() {
    return this.getAttribute('label') ?? '';
  }

  set label(value) {
    this.setAttribute('label', value);
  }

  get host() {
    return this.#host;
  }

  set host(value) {
    this.#host = value ?? null;
  }

  get frameId() {
    return this.#request?.id ?? '';
  }

  get frameName() {
    return this.#request?.frameName ?? '';
  }

  get assisted() {
    return this.#assisted;
  }

  get annotations() {
    return structuredClone(this.#pins);
  }

  connectedCallback() {
    if (this.#live) return;
    this.#live = true;
    this.#load();
  }

  disconnectedCallback() {
    this.#live = false;
    this.#generation += 1;
    this.#teardown();
  }

  attributeChangedCallback(name, before, after) {
    if (before === after) return;
    if (name === 'label') {
      this.#frame?.setAttribute('title', this.label);
      return;
    }
    if (!this.isConnected) return;
    this.#live = true;
    this.#load();
  }

  show(annotations) {
    const accepted = acceptAnnotations(annotations);
    if (!accepted) throw new TypeError('show() takes an array of annotations');
    this.#pins = accepted;
    this.#post();
  }

  #load() {
    this.#generation += 1;
    const generation = this.#generation;
    this.#teardown();
    if (!this.hasAttribute('src')) return;
    const id = crypto.randomUUID();
    const frameName = `${NAME_PREFIX}${id}`;
    const parsed = parseSource(
      this.src,
      document.baseURI,
      own(location.origin, location.ancestorOrigins)
    );
    if (!parsed.url) {
      this.#refuse({ id, frameName, url: this.src }, parsed.reason);
      return;
    }
    const request = { id, frameName, url: parsed.url, origin: parsed.origin };
    this.#request = request;
    const host = this.#host;
    if (!host) {
      this.#mount(request, { url: request.url, attributes: [] });
      return;
    }
    const pending = Promise.resolve().then(() => host.allow({ ...request }));
    this.#allowed = { host, request, pending };
    pending.then(
      (answer) => {
        if (generation !== this.#generation) return;
        const resolved = resolveAllowed(answer, request);
        if (!resolved) {
          this.#refuse(request, 'host-refused');
          return;
        }
        this.#assisted = true;
        this.#mount(request, resolved);
      },
      () => {
        if (generation === this.#generation) this.#refuse(request, 'host-refused');
      }
    );
  }

  #mount(request, resolved) {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', SANDBOX);
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('name', request.frameName);
    frame.setAttribute('title', this.label);
    for (const [name, value] of resolved.attributes) frame.setAttribute(name, value);
    if (this.#assisted) frame.setAttribute(MARK, '');
    frame.setAttribute('src', resolved.url);
    frame.addEventListener('load', () => this.#loaded(frame, request));
    this.#frame = frame;
    this.#root.append(frame);
    if (frame.contentWindow) owners.set(frame.contentWindow, this);
  }

  #loaded(frame, request) {
    if (frame !== this.#frame) return;
    if (frame.contentDocument) {
      this.#refuse(request, 'same-origin-document');
      return;
    }
    this.#emit(EVENTS.load, { ...request, assisted: this.#assisted });
    this.#post();
  }

  #receive(event) {
    const request = this.#request;
    const frame = this.#frame;
    const fresh = frame && event.source === frame.contentWindow;
    const message = fresh && event.origin === request.origin ? acceptMessage(event.data) : null;
    for (const port of event.ports) port.close();
    if (!message || event.ports.length > 0) {
      this.dropped += 1;
      return;
    }
    if (message.type === MESSAGES.hello) {
      this.#post();
      return;
    }
    const now = performance.now();
    if (now - this.#last < LIMITS.interval) {
      this.dropped += 1;
      return;
    }
    this.#last = now;
    this.#emit(EVENTS.annotations, { ...request, annotations: message.annotations });
  }

  #post() {
    const target = this.#frame?.contentWindow;
    if (!target) return;
    const message = { type: MESSAGES.pins, v: VERSION, annotations: structuredClone(this.#pins) };
    target.postMessage(message, this.#request.origin);
  }

  #refuse(request, reason) {
    this.#teardown();
    this.#emit(EVENTS.refused, {
      id: request.id,
      frameName: request.frameName,
      url: request.url,
      reason,
    });
  }

  #teardown() {
    const allowed = this.#allowed;
    this.#allowed = null;
    this.#request = null;
    this.#assisted = false;
    this.#frame?.remove();
    this.#frame = null;
    if (!allowed) return;
    const release = () => allowed.host.release?.({ ...allowed.request });
    allowed.pending.then(release, release).catch(() => {});
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { bubbles: true, detail }));
  }
}

if (globalThis.window && globalThis.customElements) {
  window.addEventListener('message', guard, true);
  if (!customElements.get(TAG)) customElements.define(TAG, SliccFramebuster);
}
