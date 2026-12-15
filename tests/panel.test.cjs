const test = require('node:test');
const assert = require('node:assert/strict');
const { panel } = require('./panel-fixture.cjs');

function showCues(page) {
  page.receive({ type: 'captions', videoId: 'test', source: 'test', cues: [
    { start: 0.5, end: 1.75, text: 'First.' }, { start: 5, end: 75.5, text: 'Second.' },
  ] });
  return page.document.getElementById('list').children.map(article => {
    const [line, details] = article.children;
    const [play, sentence, record, toggle] = line.children;
    return { play, sentence, record, toggle, details };
  });
}

test('playing or expanding another row closes the previous details, while replaying the same row keeps them open', () => {
  const page = panel();
  const commands = [];
  page.send = message => commands.push(message);
  const [a, b] = showCues(page);
  a.play.onclick();
  assert.deepEqual({ ...commands.at(-1) }, { type: 'seek', videoId: 'test', time: 0, end: 1.75 });
  for (const play of [b.play, b.sentence]) {
    a.toggle.onclick();
    play.onclick();
    assert.equal(a.details.hidden, true);
    assert.equal(a.toggle.attributes['aria-expanded'], 'false');
    assert.equal(b.details.hidden, true);
    assert.deepEqual({ ...commands.at(-1) }, { type: 'seek', videoId: 'test', time: 4, end: 75.5 });
  }
  a.toggle.onclick();
  b.toggle.onclick();
  b.play.onclick();
  assert.equal(a.details.hidden, true);
  assert.equal(b.details.hidden, false);
  assert.equal(b.toggle.attributes['aria-expanded'], 'true');
  b.toggle.onclick();
  assert.equal(b.details.hidden, true);
});

for (const manual of [false, true]) {
  test(manual ? 'early stop submits once and reveals the current score' : 'recording stops at cue duration plus two seconds and a late score respects the newly expanded row', async () => {
    const timers = new Map();
    let stopped = 0, tracksReleased = 0, scored = 0, finished;
    const page = panel({
      setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout(fn) { timers.delete(fn); },
      setInterval() {}, clearInterval() {}, Blob, URLSearchParams, AbortController,
      crypto: { randomUUID: () => 'mic' },
      navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { tracksReleased++; } }] }) } },
      MediaRecorder: class {
        start() { this.state = 'recording'; }
        stop() { stopped++; this.state = 'inactive'; finished = this.onstop(); }
      },
      fetch: async url => {
        if (url.endsWith('/healthz')) return { ok: true, json: async () => ({ status: 'ok' }) };
        scored++;
        return { ok: true, json: async () => ({ prob: 1, words: [] }) };
      },
    });
    page.decodeRecording = async () => ({ getChannelData: () => new Float32Array(8000) });
    page.send = message => {
      assert.equal(message.type, 'pause');
      page.receive({ type: 'paused', requestId: message.requestId, ok: true });
    };
    const [first, second] = showCues(page);
    const [target, other] = manual ? [first, second] : [second, first];
    other.toggle.onclick();
    await target.record.onclick();
    assert.equal(other.details.hidden, true);
    assert.equal(target.record.textContent, '结束');
    const [[deadline, duration]] = timers;
    assert.equal(duration, manual ? 3250 : 72500);
    if (manual) await target.record.onclick();
    else { deadline(); other.toggle.onclick(); }
    await finished;
    deadline(); // A queued deadline after stopping must have no effect.
    assert.equal(stopped, 1);
    assert.equal(tracksReleased, 1);
    assert.equal(scored, 1);
    assert.equal(timers.size, 0);
    assert.equal(target.record.textContent, '录音');
    assert.equal(target.details.children[0].className, 'score-summary');
    assert.equal(target.details.hidden, !manual);
    assert.equal(other.details.hidden, manual);
  });
}
