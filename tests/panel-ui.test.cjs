const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { panel } = require('./panel-fixture.cjs');

function load(page) {
  page.receive({
    type: 'captions', videoId: 'abcdefghijk', title: 'Practice', source: '英文字幕', duration: 3662,
    cues: [{ start: 4, end: 6, text: 'The river.' }, { start: 9, end: 11, text: 'Hello.' }],
  });
  return page.document.getElementById('list').children;
}

test('video metadata and practice progress reset on navigation and count each cue once', () => {
  const page = panel();
  const get = id => page.document.getElementById(id);
  const [first, second] = load(page);
  assert.equal(get('source').textContent, '英文字幕 · 2 句 · 1:01:02');
  assert.equal(get('thumbnail').src, 'https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg');
  assert.equal(first.children[0].children[0].textContent, '00:04');
  assert.equal(get('progress').textContent, '已练 0 / 2');
  const rows = vm.runInContext('rows', page);
  const score = (index, prob) => page.showResult(rows[index], { prob, words: [] });
  score(0, .55);
  score(0, .91);
  assert.equal(first.children[0].children[3].textContent, '91');
  assert.equal(get('progress').textContent, '已练 1 / 2');
  score(1, 0);
  assert.equal(second.children[0].children[3].textContent, '0');
  assert.equal(get('meter').value, 2);
  load(page);
  assert.equal(get('meter').value, 2);
  page.receive({ type: 'captions', videoId: 'other', cues: [{ start: 0, text: 'Other.' }] });
  assert.equal(get('progress').textContent, '已练 0 / 1');
  assert.equal(get('thumbnail').hidden, true);
});

test('expanded score highlights a weak word, preserves punctuation and exposes timed syllables', () => {
  const page = panel();
  const [article] = load(page);
  const [line, details] = article.children;
  const toggle = line.children[3];
  toggle.onclick();
  page.showResult(vm.runInContext('rows[0]', page), {
    prob: .8, words: [
      { text: 'the', prob: .95 },
      { text: 'river', prob: .65, syllables: [
        { start: 0, end: .3, stress_expected: 1 }, { start: .3, end: .6, stress_expected: 0 },
      ], phones: [
        { ipa: 'ɹ', start: 0, prob: .5 }, { ipa: 'ɪ', start: .15, prob: .88 },
        { ipa: 'v', start: .3, prob: .6 }, { ipa: 'ɚ', start: .42, prob: .9 },
      ] },
    ],
  });
  const [, words, detail] = details.children;
  assert.equal(words.children[0].children[0].textContent, 'The');
  assert.equal(words.children[1].children[0].textContent, 'river.');
  assert.equal(words.children[1].attributes['aria-pressed'], 'true');
  const syllables = detail.children[0].children[1].children;
  assert.deepEqual(syllables.map(item => item.children[0].textContent), ['ˈɹɪ', 'vɚ']);
  words.children[0].onclick();
  assert.equal(detail.children[0].children[0].textContent, 'the');
  toggle.onclick();
  assert.equal(details.hidden, true);
  assert.equal(toggle.textContent, '80');
  toggle.onclick();
  assert.equal(words.children[0].attributes['aria-pressed'], 'true');
});

test('word playback chooses a local English voice and never falls back to an online voice', () => {
  const spoken = [];
  const voices = [{ lang: 'en-US', localService: false }, { lang: 'zh-CN', localService: true }];
  const page = panel({
    window: {
      addEventListener() {},
      speechSynthesis: { getVoices: () => voices, cancel() {}, speak: speech => spoken.push(speech) },
    },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  });
  page.pronounce('river');
  assert.equal(spoken.length, 0);
  voices.push({ lang: 'en-GB', localService: true });
  page.pronounce('river');
  assert.equal(spoken[0].text, 'river');
  assert.equal(spoken[0].voice, voices[2]);
});
