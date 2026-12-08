(function () {
  const CHANNEL = 'pronunciada-youtube-v1';
  const ports = new Set();
  let cached = null;
  let playingClip = null, endTimer = null;
  const currentId = () => new URL(location.href).searchParams.get('v');
  const send = (data) => { for (const port of ports) { try { port.postMessage(data); } catch { ports.delete(port); } } };
  function clearClip() {
    clearTimeout(endTimer);
    playingClip = null;
  }
  function checkClipEnd() {
    if (!playingClip) return;
    clearTimeout(endTimer);
    const { video, videoId, end } = playingClip;
    if (videoId !== currentId() || video !== document.querySelector('#movie_player video') || video.ended) {
      clearClip();
      return;
    }
    if (video.paused || video.seeking) return;
    const remaining = end - video.currentTime;
    if (remaining <= 0) {
      clearClip();
      video.pause();
    } else if (video.playbackRate > 0) {
      endTimer = setTimeout(checkClipEnd, Math.max(20, remaining * 1000 / video.playbackRate));
    }
  }
  for (const event of ['playing', 'seeked', 'ratechange', 'timeupdate']) {
    document.addEventListener(event, ({ target }) => {
      if (playingClip?.video === target) checkClipEnd();
    }, true);
  }
  function requestCaptions() {
    window.postMessage({ channel: CHANNEL, direction: 'to-page', type: 'load' }, location.origin);
  }
  function visibleTranscript() {
    const panel = document.querySelector('ytd-transcript-renderer');
    if (!panel || !/English|英语|英文/.test(panel.innerText)) return null;
    const cues = [...panel.querySelectorAll('ytd-transcript-segment-renderer')].map((row) => {
      const stamp = row.querySelector('.segment-timestamp')?.textContent.trim();
      const text = row.querySelector('.segment-text')?.textContent.trim();
      const start = stamp?.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
      return { start, text };
    }).filter((cue) => Number.isFinite(cue.start) && cue.text);
    if (!cues.length) return null;
    return { type: 'captions', videoId: currentId(), cues, title: document.title.replace(/ - YouTube$/, ''), source: '英文文字稿 · 页面时间' };
  }
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.channel !== CHANNEL || data.direction !== 'from-page' || data.videoId !== currentId()) return;
    if (data.type === 'captions' && Array.isArray(data.cues) && data.cues.length <= 5000) {
      cached = data;
      send(data);
    } else if (data.type === 'error') {
      const fallback = visibleTranscript();
      if (fallback) { cached = fallback; send(fallback); }
      else send({ type: 'error', message: String(data.message).slice(0, 500) });
    }
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'pronunciada-panel') return;
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    port.onMessage.addListener((message) => {
      const video = document.querySelector('#movie_player video');
      if (message.type === 'load') {
        if (cached?.videoId === currentId()) port.postMessage(cached);
        else requestCaptions();
      }
      if (message.type === 'seek' && video && Number.isFinite(message.time) && message.time >= 0) {
        const videoId = currentId();
        if (message.videoId && message.videoId !== videoId) return;
        clearClip();
        const clip = Number.isFinite(message.end) && message.end > message.time ? { video, videoId, end: message.end } : null;
        playingClip = clip;
        video.currentTime = message.time;
        video.play().catch(() => {
          if (playingClip !== clip) return;
          clearClip();
          send({ type: 'error', message: '请先在 YouTube 播放器点击一次播放。' });
        });
        checkClipEnd();
      }
      if (message.type === 'pause') {
        clearClip();
        video?.pause();
        port.postMessage({ type: 'paused', requestId: message.requestId, ok: Boolean(video) });
      }
    });
  });
  document.addEventListener('yt-navigate-finish', () => {
    if (playingClip && playingClip.videoId !== currentId()) clearClip();
    if (cached?.videoId !== currentId()) { cached = null; send({ type: 'navigation', videoId: currentId() }); }
  });
  // Poll only while a panel is connected; also covers YouTube replacing the video element.
  setInterval(() => {
    if (!ports.size) return;
    const video = document.querySelector('#movie_player video');
    if (video) send({ type: 'time', videoId: currentId(), time: video.currentTime });
  }, 200);
})();
