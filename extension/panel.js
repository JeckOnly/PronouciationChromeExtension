const { normalizeCues, currentCue, grade, percent, wav16 } = PracticeCore;
const API = 'http://127.0.0.1:8765';
const $ = (id) => document.getElementById(id);
let port = null, tabId = null, videoId = null, generation = 0;
let cues = [], rows = [], active = -1, attempt = null, controller = null;
let selectedRow = null;
let lastScroll = 0, loadTimer = null, reconnectTimer = null;
let windowId = null;
const pendingPauses = new Map();
let playback = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function status(message, announceOnly = false) {
  $('status').textContent = message;
  $('status').classList.toggle('sr-only', announceOnly);
}
function stamp(seconds) {
  const pad = (n) => String(Math.floor(n)).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ':' : '') + pad(seconds / 60 % 60) + ':' + pad(seconds % 60);
}
function showVideo(message) {
  const title = message.title || 'YouTube 跟读';
  $('video-title').textContent = title;
  $('video-title').title = title;
  const duration = Number.isFinite(message.duration) && message.duration > 0 ? ' · ' + stamp(message.duration) : '';
  $('source').textContent = `${message.source || '英文字幕'} · ${cues.length} 句${duration}`;
  const thumb = $('thumbnail');
  thumb.hidden = typeof message.videoId !== 'string' || !/^[\w-]{11}$/.test(message.videoId);
  if (!thumb.hidden) {
    thumb.onerror = () => { thumb.hidden = true; };
    thumb.src = `https://i.ytimg.com/vi/${message.videoId}/mqdefault.jpg`;
  }
  $('video').hidden = false;
}
function updateProgress() {
  const count = rows.filter(row => row.result).length;
  $('summary').hidden = !rows.length;
  $('progress').textContent = `已练 ${count} / ${rows.length}`;
  $('meter').max = rows.length || 1;
  $('meter').value = count;
}
function send(message) {
  if (!port) throw new Error('请刷新 YouTube 页面后重新打开插件。');
  port.postMessage(message);
}
function cancelAttempt() {
  if (!attempt) return;
  attempt.cancelled = true;
  clearTimeout(attempt.timer);
  clearInterval(attempt.clock);
  if (attempt.recorder?.state === 'recording') attempt.recorder.stop();
  attempt.stream?.getTracks().forEach((track) => track.stop());
  attempt = null;
  controller?.abort();
}
function reset(id) {
  generation++;
  cancelAttempt();
  stopPreview();
  videoId = id;
  cues = []; rows = []; active = -1; selectedRow = null;
  $('list').replaceChildren(); $('empty').hidden = false;
  $('video').hidden = $('permission').hidden = true;
  syncButtons();
  updateProgress();
}

let healthRequest = null;
function health() {
  if (!healthRequest) healthRequest = checkHealth().finally(() => { healthRequest = null; });
  return healthRequest;
}

async function checkHealth() {
  const button = $('connection');
  button.textContent = '正在连接评分服务…';
  button.className = 'quiet';
  try {
    // macOS queues this first request while it starts Python and loads the model.
    const r = await fetch(`${API}/healthz`, { cache: 'no-store', signal: AbortSignal.timeout(60000) });
    if (!r.ok || (await r.json()).status !== 'ok') throw new Error();
    button.textContent = '本机评分已连接'; button.className = 'quiet ready';
    button.title = '点击重新连接本机评分服务';
    return true;
  } catch (error) {
    button.textContent = '评分服务未连接'; button.className = 'quiet error';
    button.title = error.name === 'TimeoutError'
      ? '评分服务启动超时，点击重试。若多次超时，请查看项目 .cache/autostart.log。'
      : '点击重试。macOS 首次使用请在项目目录运行 bash start-server.command --install-autostart；手动启动可运行 bash start-server.command。';
    return false;
  }
}

function pronounce(text) {
  stopPreview();
  const synth = window.speechSynthesis;
  const voices = synth?.getVoices().filter(voice => voice.localService && /^en(-|$)/i.test(voice.lang));
  if (!voices?.length) return status('没有可用的本机英语语音，请在系统设置中安装英语语音。');
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voices.find(voice => voice.lang === 'en-US') || voices[0];
  utterance.lang = utterance.voice.lang;
  utterance.onerror = event => {
    if (!['canceled', 'interrupted'].includes(event.error)) status('单词朗读失败，请检查系统英语语音。');
  };
  status('');
  synth.speak(utterance);
}

function stopPreview() {
  window.speechSynthesis?.cancel();
  if (!playback) return;
  const { source, context, button } = playback;
  playback = null;
  if (source) {
    source.onended = null;
    source.stop();
    source.disconnect();
  }
  void context.close();
  button.setAttribute('aria-pressed', 'false');
  button.textContent = '听自己';
}

async function playWord(row, button, start, end) {
  if (attempt) return;
  const wasPlaying = playback?.button === button;
  stopPreview();
  if (wasPlaying) return;
  let context;
  try {
    context = new AudioContext();
    playback = { context, button };
    button.setAttribute('aria-pressed', 'true');
    button.textContent = '停止';
    await Promise.all([context.resume(), port && pauseVideo()]);
    // Another click, a new recording or navigation may have cancelled this preview.
    if (playback?.context !== context) return;
    const source = context.createBufferSource();
    source.buffer = row.recording;
    source.connect(context.destination);
    source.onended = () => { if (playback?.source === source) stopPreview(); };
    source.start(0, start, end - start);
    playback.source = source;
  } catch {
    if (playback?.context !== context) return;
    stopPreview();
    status('录音回放失败，请重新选择单词再试。');
  }
}

function weakestIndex(items) {
  let best = -1;
  items.forEach((item, i) => {
    if (!item.omitted && Number.isFinite(item.prob) && (best === -1 || item.prob < items[best].prob)) best = i;
  });
  return best;
}

function playbackRange(word, recording) {
  const { clip_start: start, clip_end: end } = word;
  if (!recording || word.omitted || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  const stop = Math.min(end, recording.duration);
  return start >= 0 && start < stop ? [start, stop] : null;
}

function addReplay(row, index, heading) {
  const word = row.result.words[index];
  const range = playbackRange(word, row.recording);
  row.replay = null;
  if (!range) {
    if (row.recording && !word.omitted) heading.append(el('span', 'clip-note', '未定位到录音'));
    return;
  }
  const [first, last] = word.clip_words || [index, index];
  const phrase = row.result.words.slice(first, last + 1).map(w => w.text).join(' ');
  const replay = el('button', 'replay', '听自己');
  replay.setAttribute('aria-label', '回放我的录音 ' + phrase);
  replay.setAttribute('aria-pressed', 'false');
  replay.title = '回放我的录音 · ' + phrase;
  replay.disabled = Boolean(attempt);
  replay.onclick = () => playWord(row, replay, ...range);
  heading.append(replay);
  row.replay = replay;
  if (first !== last) row.wordDetail.append(el('p', 'clip-note', '短词连同相邻词播放 · ' + phrase));
}

// Describe the target sound without guessing which sound the learner actually made.
const phoneHints = {
  'i': '舌前部抬高，嘴角向两侧舒展。', 'ɪ': '舌前部稍抬，嘴唇放松，发音短促。',
  'ɛ': '嘴微张，舌前部稍抬。', 'æ': '下巴放低，舌头靠前，嘴角稍展开。',
  'ə': '舌头和嘴唇放松，轻轻带过。', 'ɜ˞': '舌身稍向后收，舌尖不碰上腭。',
  'ɑ': '张开嘴，舌身放低并稍向后收。', 'ɔ': '嘴唇拢圆，舌后部稍抬。',
  'ʊ': '嘴唇稍圆，舌后部放松。', 'u': '舌后部抬高，嘴唇收圆。',
  'eɪ': '从半开的口形滑向 /ɪ/。', 'aɪ': '从张口滑向 /ɪ/，下巴逐渐抬起。',
  'oʊ': '嘴唇逐渐收圆，滑向 /ʊ/。', 'aʊ': '从张口滑向 /ʊ/，嘴唇收圆。',
  'ɔɪ': '从圆唇的 /ɔ/ 滑向 /ɪ/。',
  'p': '双唇闭合后放开，声带不振动。', 'b': '双唇闭合后放开，带上声带振动。',
  't': '舌尖轻抵上齿龈再放开，声带不振动。', 'd': '舌尖轻抵上齿龈再放开，带上声带振动。',
  'k': '舌后部抵住软腭再放开，声带不振动。', 'g': '舌后部抵住软腭再放开，带上声带振动。',
  'f': '上齿轻触下唇，让气流从缝隙吹出。', 'v': '上齿轻触下唇，送气时振动声带。',
  'θ': '舌尖轻放在上下齿间，向外送气。', 'ð': '舌尖轻放在上下齿间，送气时振动声带。',
  's': '舌尖靠近上齿龈，让气流从窄缝吹出。', 'z': '保持 /s/ 的口形，同时振动声带。',
  'ʃ': '嘴唇稍向前拢，舌头靠近上齿龈后方送气。', 'ʒ': '保持 /ʃ/ 的口形，同时振动声带。',
  'tʃ': '舌尖抵住上齿龈后方，再接 /ʃ/。', 'dʒ': '舌尖抵住上齿龈后方，再接 /ʒ/。',
  'h': '喉咙放松，轻轻呼气。', 'j': '舌前部抬高，快速滑向后面的元音。',
  'w': '嘴唇先收圆，再快速放开。', 'ɹ': '舌身稍后收，舌尖不碰上腭。',
  'l': '舌尖抵住上齿龈，让气流从舌头两侧通过。', 'l̴': '舌后部抬起，气流从舌头两侧通过。',
  'm': '双唇闭合，让气流从鼻腔通过。', 'n': '舌尖抵住上齿龈，让气流从鼻腔通过。',
  'ŋ': '舌后部抵住软腭，让气流从鼻腔通过。',
};

function showWord(row, index) {
  stopPreview();
  const word = row.result.words[index];
  row.wordButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
  const detail = row.wordDetail;
  const heading = el('div', 'word-heading');
  const listen = el('button', 'pronounce', word.text);
  listen.lang = 'en';
  listen.title = '用本机英语语音朗读单词';
  listen.setAttribute('aria-label', '朗读 ' + word.text);
  listen.onclick = () => { if (!attempt) pronounce(word.text); };
  heading.append(listen);
  detail.replaceChildren(heading);
  if (word.omitted) heading.append(el('span', 'poor', '未读出'));
  if (word.syllables?.length) {
    const syllables = el('div', 'syllables');
    syllables.setAttribute('aria-label', '音节与预期重音');
    word.syllables.forEach((syllable, i) => {
      const stress = {
        0: { mark: '', label: '无重音', className: '' },
        1: { mark: 'ˈ', label: '主重音', className: 'primary-stress' },
        2: { mark: 'ˌ', label: '次重音', className: 'secondary-stress' },
      }[syllable.stress_expected] || { mark: '', label: '重音未知', className: '' };
      // Some backends return only timing for each syllable, with IPA on the aligned phones.
      const name = syllable.text || word.phones?.filter(phone =>
        Number.isFinite(phone.start) && phone.start >= syllable.start && phone.start < syllable.end
      ).map(phone => phone.ipa).join('') || `音节 ${i + 1}`;
      const item = el('span', `syllable ${stress.className}`);
      item.title = `${name} · 预期${stress.label}`;
      item.append(el('span', 'syllable-name', `${stress.mark}${name}`), el('small', 'sr-only', stress.label));
      syllables.append(item);
    });
    heading.append(syllables);
  }
  if (Number.isFinite(word.stress_prob)) {
    heading.append(el('span', 'stress ' + grade(word.stress_prob), '重音 ' + percent(word.stress_prob)));
  }
  addReplay(row, index, heading);
  if (word.omitted) return;
  if (!word.phones?.length) { detail.append(el('p', '', '这次没有返回音素评分。')); return; }
  const weakest = word.phones[weakestIndex(word.phones)];
  const focus = weakest?.prob < 0.8 ? weakest : null;
  const chart = el('div', 'phone-chart');
  chart.setAttribute('role', 'list');
  chart.setAttribute('aria-label', '音素评分，每项满分 100');
  for (const phone of word.phones) {
    const scored = Number.isFinite(phone.prob);
    const item = el('div', `phone-column ${grade(phone.prob)}`);
    item.classList.toggle('focus-phone', phone === focus);
    item.setAttribute('role', 'listitem');
    const description = `${phone.ipa}，${scored ? `${percent(phone.prob)} / 100` : '未评分'}`;
    item.setAttribute('aria-label', description);
    item.title = description;
    const track = el('span', `phone-track${scored ? '' : ' unscored'}`);
    const bar = el('span', 'phone-bar');
    bar.style.height = `${scored ? Math.max(0, Math.min(1, phone.prob)) * 100 : 0}%`;
    track.append(bar);
    item.append(el('span', 'phone-score', percent(phone.prob)), track, el('span', 'phone-symbol', phone.ipa));
    chart.append(item);
  }
  detail.append(chart);
  if (focus) {
    const tip = el('div', 'practice-tip');
    tip.append(el('strong', '', `重点练习 /${focus.ipa}/`));
    const hint = phoneHints[focus.ipa];
    if (hint) tip.append(el('span', '', hint));
    detail.append(tip);
  }
}

function showMetrics(details, { scores, fluency, completeness }) {
  const items = [
    ['准确度', scores?.accuracy], ['流利度', scores?.fluency ?? fluency],
    ['韵律', scores?.prosodic], ['完整度', completeness],
  ];
  if (!items.some(([, value]) => Number.isFinite(value))) return;
  const metrics = el('dl', 'metrics');
  for (const [name, value] of items) {
    const item = el('div', grade(value));
    item.append(el('dt', '', name), el('dd', '', percent(value)));
    metrics.append(item);
  }
  details.append(metrics);
}

const warningText = { mostly_silence: '录音以静音为主', not_heard: '未识别到目标语音', too_quiet: '录音音量偏低', too_noisy: '背景噪声较大', too_short: '录音偏短，可能没有读完整', clipped: '录音音量过大' };
function showResult(row, result, recording) {
  row.result = result;
  row.replay = null;
  row.recording = result.words.some(word => playbackRange(word, recording)) ? recording : null;
  row.article.classList.toggle('scored', true);
  updateProgress();
  row.details.replaceChildren();
  const summary = el('h2', 'score-summary', `句子评分 ${percent(result.prob)} / 100`);
  row.details.append(summary);
  showMetrics(row.details, result);
  const words = el('div', 'words');
  const tokens = row.cue.text.split(/\s+/);
  const aligned = tokens.length === result.words.length && tokens.every((token, i) =>
    token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '').toLowerCase() === result.words[i].text?.toLowerCase());
  row.article.classList.toggle('has-words', aligned);
  row.wordDetail = el('div', 'word-detail');
  row.wordButtons = result.words.map((word, index) => {
    const button = el('button', `word ${grade(word.prob)}`);
    button.setAttribute('aria-label', word.omitted ? `${word.text}，漏读，查看示范` : `${word.text}，${percent(word.prob)} 分，查看音素评分`);
    button.append(el('b', '', aligned ? tokens[index] : word.text), el('small', '', word.omitted ? `${percent(word.prob)} · 漏读` : percent(word.prob)));
    button.onclick = () => showWord(row, index);
    words.append(button); return button;
  });
  if (result.words.length) {
    row.details.append(words, row.wordDetail);
    const practice = weakestIndex(result.words);
    showWord(row, Math.max(0, practice));
    if (recording && !row.recording && practice !== -1) {
      row.details.append(el('p', 'detail-status', '未能定位单词录音，可重新跟读或检查评分服务版本。'));
    }
  } else {
    row.details.append(el('p', 'detail-status', '本次没有单词评分，可以重新跟读。'));
  }
  if (result.warnings?.length) row.details.append(el('p', 'warning', result.warnings.map((w) => warningText[w] || w).join('；')));
  expand(row, row === selectedRow);
}
function expand(row, open) {
  row.details.hidden = !open;
  row.article.classList.toggle('expanded', open);
  const score = row.result ? percent(row.result.prob) : '';
  const label = open ? '收起' : '展开';
  row.expand.className = 'expand ' + grade(row.result?.prob);
  row.expand.textContent = score || label;
  row.expand.title = (score ? `本句 ${score} 分 · ` : '') + label + (score ? '评分' : '跟读说明');
  row.expand.setAttribute('aria-label', row.expand.title);
  row.expand.setAttribute('aria-expanded', String(open));
  if (open) row.article.scrollIntoView?.({ block: 'nearest' });
}
function selectRow(row) {
  if (selectedRow && selectedRow !== row) {
    stopPreview();
    expand(selectedRow, false);
  }
  selectedRow = row;
}
function syncButtons() {
  $('list').classList.toggle('busy', Boolean(attempt));
  rows.forEach((row) => {
    const own = attempt?.row === row;
    row.article.classList.toggle('in-progress', own);
    row.record.disabled = Boolean(attempt && (!own || attempt.phase !== 'recording'));
    row.record.classList.toggle('recording', own && attempt.phase === 'recording');
    row.record.textContent = own ? ({ preparing: '准备中', recording: '结束', scoring: '评分中' }[attempt.phase])
      : row.result?.words.length ? '再读一次' : '录音';
    row.record.title = own && attempt.phase === 'recording' ? '结束录音并评分' : '录音跟读';
    row.record.setAttribute('aria-label', row.record.title + ' ' + row.cue.text);
    row.jump.disabled = row.sentence.disabled = row.listen.disabled = Boolean(attempt);
    if (row.replay) row.replay.disabled = Boolean(attempt);
  });
  $('refresh').disabled = Boolean(attempt);
}
function render() {
  stopPreview();
  selectedRow = null;
  $('list').replaceChildren();
  rows = cues.map((cue, index) => {
    const article = el('article', 'cue');
    const line = el('div', 'cue-row');
    const jump = el('button', 'jump', stamp(cue.start));
    jump.title = '听原声';
    jump.setAttribute('aria-label', `播放 ${stamp(cue.start)} 的字幕`);
    const sentence = el('button', 'sentence', cue.text); sentence.lang = 'en';
    const record = el('button', 'record', '录音');
    record.title = '录音跟读';
    record.setAttribute('aria-label', '录音跟读 ' + cue.text);
    const listen = el('button', 'listen', '听原声');
    const toggle = el('button', 'expand', '展开'); toggle.setAttribute('aria-expanded', 'false');
    toggle.title = '展开跟读说明';
    const details = el('section', 'details'); details.id = `details-${index}`; details.hidden = true;
    toggle.setAttribute('aria-controls', details.id);
    details.append(el('p', 'detail-status', '录音时长为字幕时长加 2 秒，到时自动评分，也可点击“结束”提前提交。'));
    const row = { cue, article, jump, sentence, record, listen, expand: toggle, details, result: null };
    const seek = () => {
      stopPreview();
      selectRow(row);
      const playbackStart = Math.max(0, cue.start - 1);
      try { send({ type: 'seek', videoId, time: playbackStart, end: cue.end }); } catch (e) { status(e.message); }
    };
    jump.onclick = sentence.onclick = listen.onclick = seek;
    toggle.onclick = () => {
      if (details.hidden) { selectRow(row); expand(row, true); }
      else selectRow(null);
    };
    record.onclick = () => { selectRow(row); return recordClick(row); };
    line.append(jump, sentence, record, toggle, listen); article.append(line, details); $('list').append(article);
    return row;
  });
  $('empty').hidden = cues.length > 0;
  $('list').scrollTop = 0;
  updateProgress();
}

function pauseVideo() {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => { pendingPauses.delete(requestId); reject(new Error('视频暂停失败，请刷新视频页面再试。')); }, 3000);
    pendingPauses.set(requestId, (ok) => { clearTimeout(timer); ok ? resolve() : reject(new Error('没有找到视频播放器。')); });
    try { send({ type: 'pause', requestId }); } catch (e) { clearTimeout(timer); pendingPauses.delete(requestId); reject(e); }
  });
}

async function decodeRecording(blob) {
  const context = new AudioContext();
  let decoded;
  try { decoded = await context.decodeAudioData(await blob.arrayBuffer()); } finally { await context.close(); }
  if (decoded.duration < 0.3) throw new Error('录音太短，请重新录制。');
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
  const source = offline.createBufferSource(); source.buffer = decoded; source.connect(offline.destination); source.start();
  return offline.startRendering();
}

async function finishRecording(session, chunks) {
  session.stream.getTracks().forEach((track) => track.stop());
  clearTimeout(session.timer); clearInterval(session.clock);
  if (session.cancelled || attempt !== session) return;
  session.phase = 'scoring'; syncButtons(); status('正在评分…');
  const requestController = new AbortController();
  controller = requestController;
  const timeout = setTimeout(() => requestController.abort(), 120000);
  try {
    const recording = await decodeRecording(new Blob(chunks, { type: session.recorder.mimeType }));
    if (session.cancelled) return;
    const query = new URLSearchParams({ text: session.row.cue.text, lang: 'en' });
    const response = await fetch(`${API}/v1/score?${query}`, {
      method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-Pronunciada-Client': '1' },
      body: wav16(recording.getChannelData(0)), signal: requestController.signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `评分失败（${response.status}）`);
    if (!Array.isArray(result.words) || !Number.isFinite(result.prob)) throw new Error('评分服务返回格式不正确。');
    if (session.cancelled || attempt !== session) return;
    if (result.audio?.issues?.includes('not_heard')) {
      status('未识别到目标语音，请检查麦克风后重新跟读。');
      return;
    }
    showResult(session.row, result, recording);
    status(session.row.details.hidden ? '评分完成，点击分数查看详情。' : '评分完成，点击单词查看音素分数。', true);
  } catch (error) {
    if (!session.cancelled) status(error.name === 'AbortError' ? '评分超时，请确认本机服务正常后重新录音。' : `评分失败。${error.message}`);
  } finally {
    clearTimeout(timeout);
    if (attempt === session) { attempt = null; controller = null; syncButtons(); }
  }
}

function stopRecording(session) {
  if (attempt !== session || session.recorder.state !== 'recording') return;
  clearTimeout(session.timer); clearInterval(session.clock);
  session.phase = 'scoring';
  session.recorder.stop();
  syncButtons();
}

async function recordClick(row) {
  if (attempt?.row === row && attempt.phase === 'recording') {
    stopRecording(attempt); return;
  }
  if (attempt) return;
  stopPreview();
  const session = { row, phase: 'preparing', cancelled: false };
  attempt = session; syncButtons();
  try {
    if (!await health()) throw new Error($('connection').title);
    if (session.cancelled) return;
    await pauseVideo();
    if (session.cancelled) return;
    status('正在请求麦克风…');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    if (session.cancelled) { stream.getTracks().forEach((track) => track.stop()); return; }
    session.stream = stream;
    $('permission').hidden = true;
    const chunks = [];
    const recorder = new MediaRecorder(stream); session.recorder = recorder;
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => finishRecording(session, chunks);
    recorder.onerror = () => { cancelAttempt(); syncButtons(); status('录音设备出错，请重新连接麦克风后重试。'); };
    const durationMs = Math.round((row.cue.end - row.cue.start + 2) * 1000);
    recorder.start(250);
    session.timer = setTimeout(() => stopRecording(session), durationMs);
    const deadline = Date.now() + durationMs;
    const countdown = () => status(`正在录音 · 剩余 ${Math.max(0, Math.ceil((deadline - Date.now()) / 1000))} 秒，可提前结束`);
    session.phase = 'recording'; syncButtons();
    countdown(); session.clock = setInterval(countdown, 250);
  } catch (error) {
    session.stream?.getTracks().forEach((track) => track.stop());
    if (attempt !== session) return;
    attempt = null; syncButtons();
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDismissedError') {
      status('需要麦克风权限。点击下方按钮，在授权页允许后返回录音。'); $('permission').hidden = false;
    } else status(error.name === 'NotFoundError' ? '没有找到麦克风，请连接麦克风后重试。' : error.message);
  }
}

function receive(message) {
  if (message.type === 'paused') { pendingPauses.get(message.requestId)?.(message.ok); pendingPauses.delete(message.requestId); return; }
  if (message.type === 'navigation') { reset(message.videoId); request(); return; }
  if (message.type === 'captions') {
    if (message.videoId !== videoId) reset(message.videoId);
    const next = normalizeCues(message.cues);
    if (!next.length) return;
    // Keep completed scores and ongoing recording when the player repeats the same track.
    if (attempt || (cues.length && JSON.stringify(next) === JSON.stringify(cues))) return;
    clearTimeout(loadTimer); cues = next;
    showVideo(message);
    render(); status('点击字幕听原声，点击麦克风跟读。', true);
  }
  if (message.type === 'error' && !attempt && !cues.length) { clearTimeout(loadTimer); status(message.message); }
  if (message.type === 'time' && message.videoId === videoId) {
    const index = currentCue(cues, message.time);
    if (index === active) return;
    rows[active]?.article.classList.remove('active'); active = index;
    const row = rows[index]; row?.article.classList.add('active');
    if (row && !attempt && Date.now() - lastScroll > 4000) row.article.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}
function request() {
  clearTimeout(loadTimer);
  try {
    send({ type: 'load' }); status('正在读取英文字幕…');
    loadTimer = setTimeout(() => { if (!cues.length) status('字幕读取超时。请打开视频英文 CC，再刷新字幕。'); }, 25000);
  } catch (error) { status(error.message); }
}
async function bindTab(id) {
  clearTimeout(reconnectTimer);
  const oldPort = port; port = null; oldPort?.disconnect();
  reset(null); tabId = id;
  const epoch = generation;
  let tab;
  try { tab = await chrome.tabs.get(id); } catch { status('请打开 YouTube 视频。'); return; }
  if (epoch !== generation) return;
  if (!tab.url?.startsWith('https://www.youtube.com/watch?')) { status('请打开有英文字幕的 YouTube 视频。'); return; }
  videoId = new URL(tab.url).searchParams.get('v');
  const connection = chrome.tabs.connect(id, { name: 'pronunciada-panel' }); port = connection;
  connection.onMessage.addListener((message) => { if (port === connection) receive(message); });
  connection.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== connection) return;
    stopPreview();
    port = null; cancelAttempt(); syncButtons();
    status('连接已断开。首次安装后请刷新 YouTube 页面。');
  });
  request();
}

$('refresh').onclick = () => { if (!attempt && tabId !== null) bindTab(tabId); };
$('connection').onclick = async () => { if (!await health()) status($('connection').title); };
$('permission').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
window.addEventListener('wheel', () => { lastScroll = Date.now(); }, { passive: true });
window.addEventListener('pointerdown', () => { lastScroll = Date.now(); }, { passive: true });
window.addEventListener('keydown', () => { lastScroll = Date.now(); });
window.addEventListener('pagehide', () => { cancelAttempt(); stopPreview(); });
chrome.tabs.onActivated.addListener(({ tabId: id, windowId: activatedWindow }) => {
  if (activatedWindow === windowId) bindTab(id);
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === tabId && (change.status === 'complete' || change.url)) {
    clearTimeout(reconnectTimer); reconnectTimer = setTimeout(() => bindTab(id), 500);
  }
});
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  if (tab) { windowId = tab.windowId; bindTab(tab.id); }
});
health();
