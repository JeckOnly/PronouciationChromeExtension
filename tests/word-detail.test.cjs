const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Minimal DOM for the result renderer; exercises the same function called after scoring.
function element(tag = 'div') {
  return {
    tag, children: [], attributes: {}, style: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
}
function render(word) {
  const nodes = new Map();
  const sandbox = {
    PracticeCore: require('../extension/core.js'),
    document: { createElement: element, getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); } },
    window: { addEventListener() {} },
    chrome: { tabs: { onActivated: { addListener() {} }, onUpdated: { addListener() {} }, query: async () => [] } },
    fetch: async () => ({ ok: true, json: async () => ({ status: 'ok' }) }),
    AbortSignal,
  };
  vm.runInNewContext(fs.readFileSync('extension/panel.js', 'utf8'), sandbox);
  const row = { result: { words: [word] }, wordButtons: [element('button')], wordDetail: element() };
  sandbox.showWord(row, 0);
  return row.wordDetail;
}
function find(node, className) {
  if (node.className?.split(' ').includes(className)) return node;
  for (const child of node.children || []) { const match = find(child, className); if (match) return match; }
}
test('expected main and secondary stress attach to the correct syllable, with unknown retained', () => {
  const detail = render({ text: 'illustrator', prob: .92, stress_prob: .85,
    syllables: [1, 0, 2, null].map(stress_expected => ({ text: '', stress_expected })), phones: [] });
  const syllables = find(detail, 'syllables').children;
  assert.equal(syllables[0].children[0].textContent, 'ˈ音节 1');
  assert.equal(syllables[0].children[1].textContent, '主重音');
  assert.equal(syllables[1].children[1].textContent, '无重音');
  assert.equal(syllables[2].children[0].textContent, 'ˌ音节 3');
  assert.equal(syllables[3].children[1].textContent, '重音未知');
});
test('chart preserves phone order and score bands, distinguishes missing score from zero', () => {
  const detail = render({ text: 'test', prob: .7, phones: [
    { ipa: 't', prob: 1 }, { ipa: 'ɛ', prob: .65 }, { ipa: 's', prob: 0 }, { ipa: 't', prob: null },
  ] });
  const columns = find(detail, 'phone-chart').children;
  assert.deepEqual(columns.map(column => column.children[2].textContent), ['t', 'ɛ', 's', 't']);
  assert.deepEqual(columns.map(column => column.children[0].textContent), ['100', '65', '0', '—']);
  assert.deepEqual(columns.map(column => column.children[1].children[0].style.height), ['100%', '65%', '0%', '0%']);
  assert.equal(columns[2].children[1].className, 'phone-track');
  assert.equal(columns[3].children[1].className, 'phone-track unscored');
  assert.equal(columns[3].attributes['aria-label'], 't，未评分');
  assert.equal(columns[1].className, 'phone-column medium');
});
