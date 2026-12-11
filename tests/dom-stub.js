/**
 * Minimal zero-dependency DOM stub for testing and benchmarking
 * HospitalBookingDashboard in Node.js without jsdom or external libraries.
 */

class MockClassList {
  constructor(el) {
    this.el = el;
    this._set = new Set();
  }

  _syncFromString(str) {
    this._set.clear();
    if (!str) return;
    const parts = String(str).trim().split(/\s+/);
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i]) this._set.add(parts[i]);
    }
  }

  add(...tokens) {
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i]) this._set.add(tokens[i]);
    }
    this.el._className = Array.from(this._set).join(' ');
  }

  remove(...tokens) {
    for (let i = 0; i < tokens.length; i += 1) {
      this._set.delete(tokens[i]);
    }
    this.el._className = Array.from(this._set).join(' ');
  }

  contains(token) {
    return this._set.has(token);
  }

  toggle(token, force) {
    if (force === true) {
      this.add(token);
      return true;
    }
    if (force === false) {
      this.remove(token);
      return false;
    }
    if (this._set.has(token)) {
      this.remove(token);
      return false;
    }
    this.add(token);
    return true;
  }
}

export class MockFragment {
  constructor() {
    this.nodeType = 11;
    this.children = [];
  }

  appendChild(child) {
    if (child && child.nodeType === 11) {
      for (let i = 0; i < child.children.length; i += 1) {
        this.children.push(child.children[i]);
      }
      child.children = [];
      return child;
    }
    this.children.push(child);
    return child;
  }
}

export class MockElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1;
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = Object.create(null);
    this.dataset = Object.create(null);
    this.style = Object.create(null);
    this.listeners = Object.create(null);
    this._className = '';
    this.classList = new MockClassList(this);
    this._textContent = '';
    this.value = '';
    this.disabled = false;
    this.selected = false;
    this.tabIndex = ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(this.tagName) ? 0 : -1;
    this.id = '';
    this.type = '';
    this.name = '';
    this.placeholder = '';
    this.required = false;
    this.noValidate = false;
    this.rows = 0;
  }

  get className() {
    return this._className;
  }

  set className(val) {
    this._className = String(val || '');
    this.classList._syncFromString(this._className);
  }

  get textContent() {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(val) {
    this.children = [];
    this._textContent = val === null || val === undefined ? '' : String(val);
  }

  appendChild(child) {
    if (child && child.nodeType === 11) {
      for (let i = 0; i < child.children.length; i += 1) {
        this.children.push(child.children[i]);
      }
      child.children = [];
      return child;
    }
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    return child;
  }

  setAttribute(key, value) {
    this.attributes[key] = String(value);
  }

  getAttribute(key) {
    return Object.prototype.hasOwnProperty.call(this.attributes, key)
      ? this.attributes[key]
      : null;
  }

  removeAttribute(key) {
    delete this.attributes[key];
  }

  addEventListener(type, fn) {
    if (!this.listeners[type]) {
      this.listeners[type] = [];
    }
    this.listeners[type].push(fn);
  }

  dispatchEvent(event) {
    const ev = event && typeof event === 'object' ? { currentTarget: this, target: this, ...event } : event;
    const list = this.listeners[ev.type] || [];
    for (let i = 0; i < list.length; i += 1) {
      list[i](ev);
    }
  }

  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  reset() {
    this.value = '';
  }

  querySelectorAll(selector) {
    const matches = [];
    const walk = (node) => {
      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i];
        if (selector.startsWith('.')) {
          if (child.classList && child.classList.contains(selector.slice(1))) {
            matches.push(child);
          }
        } else if (child.tagName === selector.toUpperCase()) {
          matches.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return matches;
  }
}

export class MockDocument {
  constructor() {
    this.body = new MockElement('body', this);
    this.activeElement = this.body;
    this.listeners = Object.create(null);
  }

  createElement(tag) {
    return new MockElement(tag, this);
  }

  createDocumentFragment() {
    return new MockFragment();
  }

  addEventListener(type, fn) {
    if (!this.listeners[type]) {
      this.listeners[type] = [];
    }
    this.listeners[type].push(fn);
  }

  removeEventListener(type, fn) {
    if (!this.listeners[type]) return;
    this.listeners[type] = this.listeners[type].filter((item) => item !== fn);
  }

  dispatchEvent(event) {
    const list = this.listeners[event.type] || [];
    for (let i = 0; i < list.length; i += 1) {
      list[i](event);
    }
  }
}
