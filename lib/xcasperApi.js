// X CASPER YouTube API client — https://ytv.xcasper.space
// Free public API: no key, no OAuth, no sign-up. Base URL overridable via XCASPER_API_URL.
//
// Scope guard: every call here resolves a single video id or a single search query
// that the user explicitly typed into a downloader command. No playlist/channel
// bulk download helpers are exposed on purpose.
const BASE = (process.env.XCASPER_API_URL || 'https://ytv.xcasper.space').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export const XCASPER_VIDEO_QUALITIES = ['1080', '720', '360', '240', '144'];
export const XCASPER_AUDIO_BITRATES = ['320', '256', '128'];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function fetchJson(path, { timeout = 30000 } = {}) {
  const attempt = async () => {
    const res = await fetch(`${BASE}${path}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout)
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`X CASPER: invalid JSON (HTTP ${res.status})`);
    }
    if (data?.success === false) throw new Error(data?.error || `X CASPER: HTTP ${res.status}`);
    if (!res.ok) throw new Error(`X CASPER: HTTP ${res.status}`);
    return data;
  };
  try {
    return await attempt();
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new Error(`X CASPER: request timed out (${Math.round(timeout / 1000)}s)`);
    // transient throttling / converter hiccups: one retry, then surface the error
    if (/HTTP (429|5\d\d)/.test(String(e?.message || ''))) {
      await sleep(2000);
      return attempt();
    }
    throw e;
  }
}

// Snap a user-supplied quality onto the API's supported list. 480p is not offered,
// so it maps up to 720. The converter caps videos longer than an hour at 720p.
export function normalizeQuality(quality, seconds = 0) {
  const wanted = String(quality || '720');
  let target;
  if (XCASPER_VIDEO_QUALITIES.includes(wanted)) {
    target = wanted;
  } else {
    const n = parseInt(wanted, 10);
    if (Number.isFinite(n)) {
      const asc = [...XCASPER_VIDEO_QUALITIES].sort((a, b) => a - b);
      target = asc.find(q => Number(q) >= n) || asc[asc.length - 1];
    } else {
      target = '720';
    }
  }
  if (Number(seconds) > 3600 && Number(target) > 720) target = '720';
  return target;
}

export function normalizeBitrate(bitrate) {
  return XCASPER_AUDIO_BITRATES.includes(String(bitrate)) ? String(bitrate) : '320';
}

// Documented usage: GET /api/download/:id streams the file itself.
export function streamUrl(videoId, { format = 'mp4', quality, bitrate, vcodec } = {}) {
  const params = new URLSearchParams({ format });
  if (format === 'mp3') params.set('bitrate', normalizeBitrate(bitrate));
  else params.set('quality', normalizeQuality(quality));
  if (vcodec) params.set('vcodec', vcodec);
  return `${BASE}/api/download/${encodeURIComponent(videoId)}?${params.toString()}`;
}

// Documented usage: GET /api/download/:id?...&info=1 resolves without fetching the file.
// Returns { success, videoId, format, quality, bitrate, vcodec, filename, url, source }.
export async function resolveDownload(videoId, { format = 'mp4', quality, bitrate, vcodec, timeout = 30000 } = {}) {
  const params = new URLSearchParams({ format });
  if (format === 'mp3') params.set('bitrate', normalizeBitrate(bitrate));
  else params.set('quality', normalizeQuality(quality));
  if (vcodec) params.set('vcodec', vcodec);
  params.set('info', '1');
  const data = await fetchJson(`/api/download/${encodeURIComponent(videoId)}?${params.toString()}`, { timeout });
  if (!data?.url && !data?.filename) throw new Error('X CASPER: resolve returned no stream');
  return data;
}

// GET /api/search?q=...&tab=... — normalized video results.
export async function search(query, { tab = 'All', timeout = 30000 } = {}) {
  const params = new URLSearchParams({ q: String(query || '').trim() });
  if (tab) params.set('tab', tab);
  const data = await fetchJson(`/api/search?${params.toString()}`, { timeout });
  const list = Array.isArray(data?.results) ? data.results : [];
  return list
    .filter(r => r?.id && r?.title && r?.type !== 'channel' && r?.type !== 'playlist')
    .map(r => ({
      id: r.id,
      title: r.title,
      channel: r.channel || '',
      views: r.views || '',
      published: r.published || '',
      duration: r.duration || '',
      seconds: r.duration_seconds || 0,
      thumbnail: r.thumbnail || ''
    }));
}

// "Alan Walker - Faded - Alan Walker (720p, h264).mp4" → { title, channel }
export function parseTitleFromFilename(filename) {
  const base = String(filename || '').replace(/\.(mp4|mp3)$/i, '').trim();
  const noMeta = base.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const idx = noMeta.lastIndexOf(' - ');
  if (idx > 0) return { title: noMeta.slice(0, idx).trim() || 'YouTube Media', channel: noMeta.slice(idx + 3).trim() };
  return { title: noMeta || 'YouTube Media', channel: '' };
}
