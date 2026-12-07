const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCues, parseJson3, parseTranscript, currentCue, grade, wav16 } = require('../extension/core.js');

test('JSON3 preserves source cue timing and ignores empty window events', () => {
  const cues = parseJson3({ events: [
    { tStartMs: 1000, dDurationMs: 1800, segs: [{ utf8: 'I ' }, { utf8: 'agree.' }] },
    { tStartMs: 2000, segs: [{ utf8: '\n' }] },
    { tStartMs: 3300, dDurationMs: 1100, segs: [{ utf8: 'Let’s go.' }] },
  ] });
  assert.deepEqual(cues, [{ id: '0', start: 1, end: 2.8, text: 'I agree.' }, { id: '1', start: 3.3, end: 4.4, text: 'Let’s go.' }]);
  assert.equal(currentCue(cues, 0.9), -1);
  assert.equal(currentCue(cues, 1), 0);
  assert.equal(currentCue(cues, 2.9), -1);
  assert.equal(currentCue(cues, 3.5), 1);
  assert.equal(currentCue(cues, 4.4), -1);
});
test('transcript reads millisecond boundaries and text runs', () => {
  const data = { actions: [{ panel: { transcriptSegmentRenderer: { startMs: '121234', endMs: '124567', snippet: { runs: [{ text: 'Hello ' }, { text: 'there.' }] } } } }] };
  assert.deepEqual(parseTranscript(data), [{ id: '0', start: 121.234, end: 124.567, text: 'Hello there.' }]);
});
test('normalization drops invalid times and merges only overlapping duplicates', () => {
  const result = normalizeCues([{ start: NaN, text: 'bad' }, { start: 0, end: 2, text: 'Yes.' }, { start: 1, end: 3, text: 'Yes.' }, { start: 5, text: 'Yes.' }, { start: 7, end: 8, text: 'Done.' }]);
  assert.deepEqual(result.map((c) => [c.start, c.end]), [[0, 3], [5, 7], [7, 8]]);
});
test('color bands follow Pronunciada and keep missing scores unknown', () => {
  assert.deepEqual([0, .49, .5, .79, .8, 1, null].map(grade), ['poor', 'poor', 'medium', 'medium', 'good', 'good', 'unknown']);
});
test('recorded PCM becomes little-endian, mono 16 kHz WAV with clipping', () => {
  const buffer = wav16(Float32Array.from([-2, 0, 0.5, 2]));
  const view = new DataView(buffer);
  assert.equal(Buffer.from(buffer).subarray(0, 4).toString(), 'RIFF');
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(40, true), 8);
  assert.deepEqual([44, 46, 48, 50].map((offset) => view.getInt16(offset, true)), [-32768, 0, 16383, 32767]);
});
