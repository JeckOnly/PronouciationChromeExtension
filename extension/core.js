/* Shared, dependency-free caption and audio handling. Also exercised by Node tests. */
(function (root) {
  function normalizeCues(input) {
    const cues = input.slice(0, 5000).map((cue) => ({
      start: Number(cue.start), end: Number(cue.end),
      text: String(cue.text || '').replace(/\s+/g, ' ').trim().slice(0, 2000),
    })).filter((cue) => Number.isFinite(cue.start) && cue.start >= 0 && cue.text)
      .sort((a, b) => a.start - b.start);
    const result = [];
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      if (!Number.isFinite(cue.end) || cue.end <= cue.start) {
        cue.end = cues[i + 1]?.start > cue.start ? cues[i + 1].start : cue.start + 5;
      }
      const previous = result[result.length - 1];
      if (previous && previous.text === cue.text && cue.start <= previous.end) {
        previous.end = Math.max(previous.end, cue.end);
      } else {
        result.push(cue);
      }
    }
    return result.map((cue, index) => ({ ...cue, id: String(index) }));
  }

  function parseJson3(data) {
    return normalizeCues((data.events || []).filter((event) => Array.isArray(event.segs)).map((event) => ({
      start: event.tStartMs / 1000,
      end: (event.tStartMs + event.dDurationMs) / 1000,
      text: event.segs.map((part) => part.utf8 || '').join(''),
    })));
  }

  function parseTranscript(data) {
    const cues = [];
    function visit(value) {
      if (!value || typeof value !== 'object') return;
      const segment = value.transcriptSegmentRenderer;
      if (segment) {
        cues.push({ start: Number(segment.startMs) / 1000, end: Number(segment.endMs) / 1000,
          text: segment.snippet?.runs?.map((run) => run.text).join('') || segment.snippet?.simpleText });
        return;
      }
      for (const child of Object.values(value)) visit(child);
    }
    visit(data);
    return normalizeCues(cues);
  }

  function currentCue(cues, time) {
    let left = 0, right = cues.length - 1, found = -1;
    while (left <= right) {
      const mid = (left + right) >> 1;
      if (cues[mid].start <= time) { found = mid; left = mid + 1; }
      else right = mid - 1;
    }
    return found >= 0 && time < cues[found].end ? found : -1;
  }

  function grade(probability) {
    if (!Number.isFinite(probability)) return 'unknown';
    return probability >= 0.8 ? 'good' : probability >= 0.5 ? 'medium' : 'poor';
  }

  function percent(probability) {
    return Number.isFinite(probability) ? String(Math.round(probability * 100)) : '—';
  }

  function wav16(samples, sampleRate = 16000) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    function text(offset, value) { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); }
    text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const sample = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
    }
    return buffer;
  }
  const api = { normalizeCues, parseJson3, parseTranscript, currentCue, grade, percent, wav16 };
  root.PracticeCore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
