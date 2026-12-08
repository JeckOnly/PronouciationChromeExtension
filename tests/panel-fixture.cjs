const fs = require('node:fs');
const vm = require('node:vm');

function element(tag = 'div') {
  return {
    tag, children: [], attributes: {}, style: {}, classList: { toggle() {} },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
}

function panel(overrides = {}) {
  const nodes = new Map();
  const sandbox = {
    PracticeCore: require('../extension/core.js'),
    document: { createElement: element, getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); } },
    window: { addEventListener() {} },
    chrome: { tabs: { onActivated: { addListener() {} }, onUpdated: { addListener() {} }, query: async () => [] } },
    fetch: async () => ({ ok: true, json: async () => ({ status: 'ok' }) }),
    AbortSignal, clearTimeout, ...overrides,
  };
  vm.runInNewContext(fs.readFileSync('extension/panel.js', 'utf8'), sandbox);
  return sandbox;
}

module.exports = { element, panel };
