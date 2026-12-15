const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { panel } = require('./panel-fixture.cjs');

function practice(overrides = {}) {
  const page = panel(overrides);
  page.receive({ type: 'captions', videoId: 'demo', cues: [{ start: 0, end: 3, text: 'A blue boat.' }] });
  const row = vm.runInContext('rows[0]', page);
  row.expand.onclick();
  const result = {
    prob: .75, scores: { accuracy: .78, fluency: .86, prosodic: .79, total: .73 }, completeness: 1,
    words: [
      { text: 'A', prob: .65, score: .4, clip_start: .05, clip_end: .48, clip_words: [0, 1] },
      { text: 'blue', prob: .98, omitted: false, clip_start: .21, clip_end: .48 },
      { text: 'boat', prob: .09, score: .82, start: .6, end: .81, clip_start: .51, clip_end: .96,
        phones: [{ ipa: 'b', prob: .88 }, { ipa: 'oʊ', prob: .26 }, { ipa: 't', prob: .6 }] },
    ],
  };
  const audio = { duration: 1 };
  page.showResult(row, result, audio);
  return { page, row, result, audio };
}

test('subscores, word selection and target sound use the proper scales', () => {
  const { row, page, result } = practice();
  const metrics = row.details.children[1];
  assert.equal(row.expand.textContent, '75');
  assert.deepEqual(metrics.children.map(el => el.children.map(c => c.textContent)),
    [['准确度', '78'], ['流利度', '86'], ['韵律', '79'], ['完整度', '100']]);
  assert.equal(row.wordButtons[2].attributes['aria-pressed'], 'true');
  assert.equal(row.wordButtons[2].children[1].textContent, '9');
  assert.equal(row.wordDetail.children.at(-1).children[0].textContent, '重点练习 /oʊ/');
  assert.equal(page.weakestIndex([{ prob: 0, omitted: true }, { prob: null }, { prob: .5 }, { prob: .5 }]), 2);
  assert.equal(page.weakestIndex([{ prob: null }, { prob: 0 }]), 1);
  assert.equal(page.weakestIndex([{ prob: 0, omitted: true }]), -1);
  page.showResult(row, { ...result, scores: { accuracy: 0 }, fluency: .88, completeness: null });
  assert.deepEqual(row.details.children[1].children.map(el => el.children[1].textContent), ['0', '88', '—', '—']);
});

test('unavailable or omitted clips never fall back to rough scoring spans or old audio', () => {
  const { page, row, result, audio } = practice();
  result.words[2].omitted = true;
  page.showResult(row, result, audio);
  assert.equal(row.wordButtons[0].attributes['aria-pressed'], 'true');
  assert.match(row.replay.title, /A blue/);
  row.wordButtons[2].onclick();
  assert.equal(row.replay, null);
  assert.equal(row.wordDetail.children.length, 1);
  assert.equal(page.playbackRange({ clip_start: -.1, clip_end: 1 }, audio), null);
  assert.equal(page.playbackRange({ clip_start: .4, clip_end: .4 }, audio), null);
  assert.equal(page.playbackRange({ clip_start: 2, clip_end: 3 }, audio), null);
  assert.equal(page.playbackRange({ clip_start: null, clip_end: .4 }, audio), null);
  assert.equal(page.playbackRange({ clip_start: .4, clip_end: 1.001 }, audio)[1], 1);
  page.showResult(row, { prob: .9, words: [{ text: 'boat', start: .6, end: .81, prob: .8 }] }, audio);
  assert.equal(row.replay, null);
  assert.equal(row.recording, null);
});

test('word replay uses the matching take and precise offset, stops on switch, collapse and navigation', async () => {
  const sources = [];
  class AudioContext {
    resume() {}
    close() { this.closed = true; }
    createBufferSource() {
      const src = {
        context: this, connect() {}, disconnect() {},
        start(...args) { this.args = args; }, stop() { this.stopped = true; },
      };
      sources.push(src);
      return src;
    }
  }
  const { row, page, audio, result } = practice({ AudioContext });
  await row.replay.onclick();
  assert.equal(sources[0].buffer, audio);
  assert.deepEqual(sources[0].args, [0, .51, .96 - .51]);
  assert.equal(row.replay.attributes['aria-pressed'], 'true');
  row.wordButtons[0].onclick();
  assert.ok(sources[0].stopped && sources[0].context.closed);
  await row.replay.onclick();
  assert.deepEqual(sources[1].args, [0, .05, .48 - .05]);
  sources[1].onended();
  assert.equal(row.replay.textContent, '听自己');
  const replacement = { duration: 2 };
  page.showResult(row, result, replacement);
  await row.replay.onclick();
  assert.equal(sources[2].buffer, replacement);
  row.expand.onclick();
  assert.ok(sources[2].stopped);
  row.expand.onclick();
  await row.replay.onclick();
  page.reset('other');
  assert.ok(sources[3].stopped && sources[3].context.closed);
  assert.equal(vm.runInContext('rows.length', page), 0);
});

test('a pending preview cannot start after another word is selected', async () => {
  let resume, started = false;
  const { row } = practice({ AudioContext: class {
    resume() { return new Promise(resolve => { resume = resolve; }); }
    close() {}
    createBufferSource() { started = true; }
  } });
  const pending = row.replay.onclick();
  row.wordButtons[1].onclick();
  resume();
  await pending;
  assert.equal(started, false);
  assert.equal(row.replay.attributes['aria-pressed'], 'false');
});

test('a silent retry preserves the last score and playable take', async () => {
  const { page, row, audio, result } = practice({
    setTimeout, clearInterval, Blob, URLSearchParams, AbortController,
    fetch: async () => ({ ok: true, json: async () => ({ status: 'ok', prob: 0, words: [], audio: { issues: ['not_heard'] } }) }),
  });
  page.decodeRecording = async () => ({ getChannelData: () => new Float32Array(8000) });
  const session = { row, recorder: {}, stream: { getTracks: () => [] } };
  page.session = session;
  vm.runInContext('attempt = session', page);
  await page.finishRecording(session, []);
  assert.equal(row.result, result);
  assert.equal(row.recording, audio);
  assert.equal(row.replay.disabled, false);
  assert.match(page.document.getElementById('status').textContent, /未识别到/);
});
