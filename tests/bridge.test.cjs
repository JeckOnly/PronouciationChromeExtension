const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const core = require('../extension/core.js');

function pageBridge(responses, tracks = [{ languageCode: 'en', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?v=test&lang=en' }]) {
  const posted = [], listeners = {}, fetched = [];
  const window = {
    PracticeCore: core,
    ytInitialData: { getTranscriptEndpoint: { params: 'fixture' } },
    ytcfg: { get: () => ({ client: { clientName: 'WEB' } }) },
    postMessage: (data) => posted.push(data),
    addEventListener: (name, fn) => { listeners[name] = fn; },
    fetch: async (url) => {
      fetched.push(String(url));
      const data = responses.shift();
      return { ok: true, text: async () => typeof data === 'string' ? data : JSON.stringify(data), json: async () => data };
    },
  };
  const response = { videoDetails: { videoId: 'test' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } };
  const document = { title: 'Fixture - YouTube', getElementById: () => ({ getPlayerResponse: () => response }), querySelector: () => null, addEventListener() {} };
  const sandbox = { window, document, location: { href: 'https://www.youtube.com/watch?v=test', origin: 'https://www.youtube.com' }, URL, AbortSignal,
    DOMParser: class { parseFromString() { return { querySelector: () => null, querySelectorAll: () => [] }; } },
    XMLHttpRequest: class { open() {} },
  };
  vm.runInNewContext(fs.readFileSync('extension/youtube-main.js', 'utf8'), sandbox);
  const load = () => listeners.message({ source: window, origin: 'https://www.youtube.com', data: { channel: 'pronunciada-youtube-v1', direction: 'to-page', type: 'load' } });
  return { posted, fetched, load, response };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
test('page adapter loads English JSON3 and reuses the same-video cache', async () => {
  const bridge = pageBridge([{ events: [{ tStartMs: 100, dDurationMs: 1500, segs: [{ utf8: 'Hello.' }] }] }]);
  bridge.load(); await flush(); bridge.load(); await flush();
  assert.equal(bridge.posted[0].cues[0].start, .1);
  assert.equal(bridge.posted[0].cues[0].end, 1.6);
  assert.equal(bridge.fetched.length, 1);
});
test('empty timedtext falls back to transcript millisecond boundaries', async () => {
  const bridge = pageBridge(['', { transcriptSegmentRenderer: { startMs: '5100', endMs: '11300', snippet: { runs: [{ text: 'A complete phrase.' }] } } }]);
  bridge.load(); await flush();
  assert.equal(bridge.fetched.length, 2);
  assert.equal(bridge.posted[0].cues[0].text, 'A complete phrase.');
  assert.equal(bridge.posted[0].cues[0].end, 11.3);
});
test('foreign-language captions and stale player responses are rejected', async () => {
  const foreign = pageBridge([], [{ languageCode: 'es' }]); foreign.load(); await flush();
  assert.equal(foreign.posted[0].type, 'error');
  const stale = pageBridge([]); stale.response.videoDetails.videoId = 'previous'; stale.load(); await flush();
  assert.equal(stale.posted[0].type, 'error'); assert.equal(stale.fetched.length, 0);
});
test('content adapter seeks the video and confirms pause before microphone use', () => {
  const listeners = {}, output = [];
  const video = { currentTime: 0, play: () => Promise.resolve(), pause() { this.paused = true; } };
  const port = { name: 'pronunciada-panel', postMessage: (data) => output.push(data), onDisconnect: { addListener() {} }, onMessage: { addListener: fn => { listeners.command = fn; } } };
  const sandbox = { window: { addEventListener() {}, postMessage() {} }, location: { href: 'https://www.youtube.com/watch?v=test' }, URL,
    document: { querySelector: () => video, addEventListener: (name, fn) => { listeners[name] = fn; } },
    chrome: { runtime: { onConnect: { addListener: fn => { listeners.connect = fn; } } } }, setInterval: fn => { listeners.tick = fn; } };
  vm.runInNewContext(fs.readFileSync('extension/content.js', 'utf8'), sandbox);
  listeners.connect(port);
  listeners.command({ type: 'seek', time: 12.34 }); assert.equal(video.currentTime, 12.34);
  listeners.command({ type: 'seek', time: NaN }); assert.equal(video.currentTime, 12.34);
  listeners.command({ type: 'pause', requestId: 'mic' }); assert.equal(video.paused, true);
  assert.equal(output[0].type, 'paused'); assert.equal(output[0].ok, true);
  listeners.tick(); assert.equal(output[1].time, 12.34);
});
