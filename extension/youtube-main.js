(function () {
  const core = window.PracticeCore;
  const CHANNEL = 'pronunciada-youtube-v1';
  let cached = null;
  let pending = null;
  const videoId = () => new URL(location.href).searchParams.get('v');
  const emit = (payload) => window.postMessage({ channel: CHANNEL, direction: 'from-page', ...payload }, location.origin);

  function publish(cues, id, source) {
    if (!cues.length || id !== videoId()) return false;
    const duration = document.querySelector('#movie_player video')?.duration;
    cached = { type: 'captions', videoId: id, title: document.title.replace(/ - YouTube$/, ''), cues, source, duration };
    emit(cached);
    return true;
  }

  function readTimedText(text) {
    if (text.trim().startsWith('{')) return core.parseJson3(JSON.parse(text));
    const xml = new DOMParser().parseFromString(text, 'text/xml');
    if (xml.querySelector('parsererror')) return [];
    const nodes = [...xml.querySelectorAll('text, body p')];
    return core.normalizeCues(nodes.map((node) => {
      const milliseconds = node.tagName === 'p';
      const start = Number(node.getAttribute(milliseconds ? 't' : 'start')) / (milliseconds ? 1000 : 1);
      const duration = Number(node.getAttribute(milliseconds ? 'd' : 'dur')) / (milliseconds ? 1000 : 1);
      return { start, end: start + duration, text: node.textContent };
    }));
  }

  function captionRequest(url) {
    try {
      const parsed = new URL(url, location.href);
      return parsed.origin === location.origin && parsed.pathname === '/api/timedtext'
        && /^en(?:-|$)/.test(parsed.searchParams.get('lang') || '') && !parsed.searchParams.has('tlang');
    } catch { return false; }
  }

  // Keep the player's own signed request and response in the current page session.
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    const id = videoId();
    const response = originalFetch.apply(this, args);
    if (captionRequest(url)) {
      response.then((r) => r.clone().text()).then((text) => publish(readTimedText(text), id, '播放器英文字幕')).catch(() => {});
    }
    return response;
  };
  const originalOpen = XMLHttpRequest.prototype.open;
  const requestInfo = new WeakMap();
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    requestInfo.set(this, { url: String(url), id: videoId() });
    this.addEventListener('load', function () {
      const request = requestInfo.get(this);
      if (!request || !captionRequest(request.url)) return;
      try {
        const cues = this.responseType === 'json' ? core.parseJson3(this.response) : readTimedText(this.responseText);
        publish(cues, request.id, '播放器英文字幕');
      } catch { /* A later player request or the transcript can still provide captions. */ }
    }, { once: true });
    return originalOpen.call(this, method, url, ...args);
  };

  function findTranscriptParams(data) {
    if (!data || typeof data !== 'object') return null;
    if (data.getTranscriptEndpoint?.params) return data.getTranscriptEndpoint.params;
    for (const value of Object.values(data)) {
      const found = findTranscriptParams(value);
      if (found) return found;
    }
    return null;
  }

  async function requestPlayerCaptions(player, track, id) {
    if (typeof player?.loadModule !== 'function' || typeof player?.setOption !== 'function') return false;
    const button = document.querySelector('.ytp-subtitles-button');
    const wasOff = button?.getAttribute('aria-pressed') === 'false';
    try {
      player.loadModule('captions');
      player.setOption('captions', 'track', { languageCode: track.languageCode, kind: track.kind || '', name: track.name?.simpleText || '' });
      // Let the player attach its own session parameters; our fetch/XHR listeners read the response.
      await new Promise((resolve) => {
        let checks = 0;
        const timer = setInterval(() => {
          if (cached?.videoId === id || videoId() !== id || ++checks >= 12) { clearInterval(timer); resolve(); }
        }, 200);
      });
    } catch { return false; }
    finally {
      if (wasOff && videoId() === id && button?.getAttribute('aria-pressed') === 'true') button.click();
    }
    return cached?.videoId === id;
  }

  async function load() {
    const id = videoId();
    if (!id) { emit({ type: 'error', videoId: id, message: '请打开一个 YouTube 视频。' }); return; }
    if (cached?.videoId === id) { emit(cached); return; }
    try {
      const player = document.getElementById('movie_player');
      const response = player?.getPlayerResponse?.() || window.ytInitialPlayerResponse;
      if (response?.videoDetails?.videoId && response.videoDetails.videoId !== id) {
        throw new Error('播放器正在切换视频，请稍后刷新字幕。');
      }
      const tracks = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      const english = tracks.filter((track) => /^en(?:-|$)/.test(track.languageCode));
      english.sort((a, b) => Number(a.kind === 'asr') - Number(b.kind === 'asr'));
      const track = english[0];
      if (!track) throw new Error('当前视频没有可用的英文字幕。请在播放器中选择英文字幕后刷新。');
      const endpoint = new URL(track.baseUrl);
      if (endpoint.origin !== location.origin || endpoint.pathname !== '/api/timedtext') throw new Error('字幕地址无效。');
      endpoint.searchParams.set('fmt', 'json3');
      try {
        const r = await originalFetch(endpoint.href, { credentials: 'same-origin', signal: AbortSignal.timeout(10000) });
        if (r.ok && publish(readTimedText(await r.text()), id, track.kind === 'asr' ? '英文 · 自动生成' : '英文字幕')) return;
      } catch { /* Signed captions may require the player's current session. Try the transcript. */ }
      if (await requestPlayerCaptions(player, track, id)) return;
      // The transcript endpoint supplies exact start/end milliseconds even when its UI rounds to seconds.
      const initialData = document.querySelector('ytd-watch-flexy')?.data || window.ytInitialData;
      const params = findTranscriptParams(initialData) || findTranscriptParams(window.ytInitialData);
      const context = window.ytcfg?.get('INNERTUBE_CONTEXT');
      if (params && context) {
        const r = await originalFetch('/youtubei/v1/get_transcript?prettyPrint=false', {
          method: 'POST', credentials: 'same-origin', headers: {
            'Content-Type': 'application/json', 'X-Youtube-Client-Name': '1',
            'X-Youtube-Client-Version': context.client?.clientVersion || '',
          },
          body: JSON.stringify({ context, params }), signal: AbortSignal.timeout(10000),
        });
        if (r.ok) {
          const transcript = await r.json();
          const languages = [];
          function selectedLanguage(value) {
            if (!value || typeof value !== 'object') return;
            const item = value.transcriptLanguageTabRenderer;
            if (item?.selected) languages.push(item.languageCode);
            const menu = value.sortFilterSubMenuRenderer?.subMenuItems;
            if (menu) for (const entry of menu) if (entry.selected) languages.push(entry.title);
            for (const child of Object.values(value)) selectedLanguage(child);
          }
          selectedLanguage(transcript);
          // A multilingual video's default transcript can differ from its English track.
          const englishOnly = tracks.every((item) => /^en(?:-|$)/.test(item.languageCode));
          const selectedEnglish = languages.some((lang) => /^(en(?:-|$)|English|英语|英文)/i.test(lang || ''));
          if ((englishOnly || selectedEnglish) && publish(core.parseTranscript(transcript), id, 'YouTube 英文文字稿')) return;
        }
      }
      throw new Error('暂时没有读到英文字幕。请打开 YouTube 英文 CC 或“内容转文字”，再点刷新。');
    } catch (error) {
      if (id === videoId() && cached?.videoId !== id) emit({ type: 'error', videoId: id, message: error.message });
    }
  }
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin || event.data?.channel !== CHANNEL || event.data.direction !== 'to-page') return;
    if (event.data.type === 'load' && !pending) pending = load().finally(() => { pending = null; });
  });
  document.addEventListener('yt-navigate-finish', () => {
    if (cached?.videoId !== videoId()) cached = null;
  });
})();
