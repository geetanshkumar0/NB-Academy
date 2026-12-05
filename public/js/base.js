/* NB Academy front end · base: utilities, backends, state, branding, role switcher, rendering shell */
'use strict';
const C = NBCore;
const D = 864e5;
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const now = () => Date.now();
const fmtDate = t => t ? new Date(t).toLocaleString('en-IN', {weekday:'short', day:'numeric', month:'short', year:'numeric', hour:'numeric', minute:'2-digit'}) : '–';
const fmtDay = t => new Date(t).toLocaleDateString('en-IN', {weekday:'long', day:'numeric', month:'long', year:'numeric'});
const fmtDateOnly = t => t ? new Date(t).toLocaleDateString('en-IN', {day:'numeric', month:'long', year:'numeric'}) : '–';
const fmtShort = t => t ? new Date(t).toLocaleDateString('en-IN', {day:'numeric', month:'short'}) : '–';
const fmtTime = t => new Date(t).toLocaleTimeString('en-IN', {hour:'numeric', minute:'2-digit'});
const fmtG = v => v == null ? '–' : (Math.round(v * 100) / 100).toFixed(2);
const fmtPct = v => v == null ? '–' : `${Math.round(v)}%`;
const fmtH = v => v == null ? '–' : v < 1 ? `${Math.round(v * 60)} min` : `${v.toFixed(1)} h`;
const fmtSize = n => { n = Math.max(0, Math.round(n || 0)); return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`; };
const toInput = t => { if (!t) return ''; const d = new Date(t); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
const toDateInput = t => toInput(t).slice(0, 10);
const fromInput = s => s ? new Date(s).getTime() : null;
function ago(t) { if (!t) return 'never'; const s = (now() - t) / 1000; if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; if (s < 86400 * 45) return `${Math.floor(s / 86400)} days ago`; return fmtShort(t); }
function dur(ms) {
  ms = Math.abs(ms); const d = Math.floor(ms / D), h = Math.floor(ms % D / 36e5), m = Math.floor(ms % 36e5 / 6e4);
  if (d) return `${d} day${d > 1 ? 's' : ''}${h ? ` ${h} hour${h > 1 ? 's' : ''}` : ''}`;
  if (h) return `${h} hour${h > 1 ? 's' : ''}${m ? ` ${m} min` : ''}`;
  return `${m || 1} min`;
}
function hash(s) { let x = 0; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; }
function inline(s) {
  return s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
function md(src) {
  const L = esc(src || '').split(/\r?\n/); let html = '', list = null, para = [];
  const fp = () => { if (para.length) { html += '<p>' + inline(para.join(' ')) + '</p>'; para = []; } };
  const fl = () => { if (list) { html += `<${list.t}>` + list.items.map(i => '<li>' + inline(i) + '</li>').join('') + `</${list.t}>`; list = null; } };
  for (const raw of L) {
    const l = raw.trim(); let m;
    if (!l) { fp(); fl(); continue; }
    if ((m = l.match(/^(#{1,3})\s+(.*)/))) { fp(); fl(); const n = m[1].length + 2; html += `<h${n}>${inline(m[2])}</h${n}>`; continue; }
    if ((m = l.match(/^[-*]\s+(.*)/))) { fp(); if (!list || list.t !== 'ul') { fl(); list = {t:'ul', items:[]}; } list.items.push(m[1]); continue; }
    if ((m = l.match(/^\d+[.)]\s+(.*)/))) { fp(); if (!list || list.t !== 'ol') { fl(); list = {t:'ol', items:[]}; } list.items.push(m[1]); continue; }
    fl(); para.push(l);
  }
  fp(); fl(); return html;
}

/* ---------- Icons ---------- */
const SVG = {
  page:'<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  url:'<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
  file:'<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M12 10v7M9.5 14.5 12 17l2.5-2.5"/>',
  assign:'<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 12l2 2 4-4M9 17h6"/>',
  quiz:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17.5v.01"/>',
  forum:'<path d="M4 5h12v9H8l-4 3z"/><path d="M16 9h4v9l-3-2h-7v-2"/>',
  label:'<path d="M5 6h14M5 12h14M5 18h9"/>',
  workshop:'<circle cx="8" cy="7" r="3"/><circle cx="16" cy="17" r="3"/><path d="M11 7h4a3 3 0 0 1 3 3v2M13 17H9a3 3 0 0 1-3-3v-2"/>',
  lesson:'<rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="13" width="7" height="7" rx="1.5"/><path d="M10 7.5h4.5a2 2 0 0 1 2 2V13"/>',
  glossary:'<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6"/>',
  choice:'<path d="M4 20V11M10 20V5M16 20v-6M21 20H3"/>',
  certificate:'<rect x="3" y="4" width="18" height="12" rx="2"/><circle cx="12" cy="17" r="3"/><path d="M10.5 19.5 10 22l2-1 2 1-.5-2.5M7 8h10M7 11h5"/>',
  video:'<rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-2v8l-4-2"/><path d="m8.5 9.5 4 2.5-4 2.5z"/>',
  scorm:'<path d="M12 3 3 8l9 5 9-5z"/><path d="M3 13l9 5 9-5M3 8v10"/>',
  live:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0M3.5 5.5a10 10 0 0 0 0 7M20.5 5.5a10 10 0 0 1 0 7"/>',
  feedback:'<path d="M4 5h16v11H9l-5 4z"/><path d="m9 10 1.5 1.5L15 8"/>',
  bell:'<path d="M6 16v-5a6 6 0 1 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  chat:'<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  lock:'<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'
};
const icon = (type, size = '') => `<span class="ic ${size} p-${C.TYPES[type]?.p || 'other'}" aria-hidden="true"><svg viewBox="0 0 24 24">${SVG[type] || SVG.label}</svg></span>`;
const lockIcon = () => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" style="fill:none;stroke:currentColor;stroke-width:2;vertical-align:-3px">${SVG.lock}</svg>`;
const DEFAULT_LOGO = `<img class="logo" src="${BRAND_ASSETS.icon.src}" alt="">`;
/* The logo: an uploaded site logo if there is one; otherwise the NoBroker Academy logo from brand-assets.js —
   the full logo (white lettering) on #FB3753 backgrounds (onBrand), the red mark alone elsewhere. */
const WORDMARK = () => `<img class="logo-word" src="${BRAND_ASSETS.wordmark.src}" alt="NoBroker Academy" width="${BRAND_ASSETS.wordmark.w / 2}" height="${BRAND_ASSETS.wordmark.h / 2}">`;
const hasUploadedLogo = () => !!((S?.site || window.__site || {}).branding || {}).logo;
function logoHTML(size, onBrand) {
  const b = (S?.site || window.__site || {}).branding || {};
  const st = size ? ` style="width:${size}px;height:${size}px"` : '';
  if (b.logo) { const src = B.server ? '/api/logo' : (S && fileOf(b.logo) ? B.fileUrl(fileOf(b.logo)) : ''); if (src) return `<img class="logo" src="${esc(src)}" alt=""${st}>`; }
  if (onBrand) return WORDMARK();
  return size ? DEFAULT_LOGO.replace('class="logo"', `class="logo"${st}`) : DEFAULT_LOGO;
}
let LOGO = DEFAULT_LOGO;
/* Built-in badge artwork (badge.art); other badges are a medal in their colour with the name's initials */
const BADGE_ART = {
  'posh-certified':{label:'PoSH Certified rosette', svg:'<path d="M64 136 44 206l28-14 18 22 10-60zM136 136l20 70-28-14-18 22-10-60z" fill="#c8102e"/><path d="M183.0 92.0L181.3 94.8L177.3 97.4L173.5 99.7L172.4 102.2L174.4 105.1L177.8 108.5L180.1 112.0L179.4 114.8L175.7 116.6L170.9 117.8L167.8 119.4L167.6 122.1L169.6 126.0L171.8 130.2L171.9 133.5L169.0 135.1L164.2 135.3L159.8 135.5L157.6 137.0L157.8 140.5L159.1 145.2L159.4 149.4L157.4 151.4L153.2 151.1L148.5 149.8L145.0 149.6L143.5 151.8L143.3 156.2L143.1 161.0L141.5 163.9L138.2 163.8L134.0 161.6L130.1 159.6L127.4 159.8L125.8 162.9L124.6 167.7L122.8 171.4L120.0 172.1L116.5 169.8L113.1 166.4L110.2 164.4L107.7 165.5L105.4 169.3L102.8 173.3L100.0 175.0L97.2 173.3L94.6 169.3L92.3 165.5L89.8 164.4L86.9 166.4L83.5 169.8L80.0 172.1L77.2 171.4L75.4 167.7L74.2 162.9L72.6 159.8L69.9 159.6L66.0 161.6L61.8 163.8L58.5 163.9L56.9 161.0L56.7 156.2L56.5 151.8L55.0 149.6L51.5 149.8L46.8 151.1L42.6 151.4L40.6 149.4L40.9 145.2L42.2 140.5L42.4 137.0L40.2 135.5L35.8 135.3L31.0 135.1L28.1 133.5L28.2 130.2L30.4 126.0L32.4 122.1L32.2 119.4L29.1 117.8L24.3 116.6L20.6 114.8L19.9 112.0L22.2 108.5L25.6 105.1L27.6 102.2L26.5 99.7L22.7 97.4L18.7 94.8L17.0 92.0L18.7 89.2L22.7 86.6L26.5 84.3L27.6 81.8L25.6 78.9L22.2 75.5L19.9 72.0L20.6 69.2L24.3 67.4L29.1 66.2L32.2 64.6L32.4 61.9L30.4 58.0L28.2 53.8L28.1 50.5L31.0 48.9L35.8 48.7L40.2 48.5L42.4 47.0L42.2 43.5L40.9 38.8L40.6 34.6L42.6 32.6L46.8 32.9L51.5 34.2L55.0 34.4L56.5 32.2L56.7 27.8L56.9 23.0L58.5 20.1L61.8 20.2L66.0 22.4L69.9 24.4L72.6 24.2L74.2 21.1L75.4 16.3L77.2 12.6L80.0 11.9L83.5 14.2L86.9 17.6L89.8 19.6L92.3 18.5L94.6 14.7L97.2 10.7L100.0 9.0L102.8 10.7L105.4 14.7L107.7 18.5L110.2 19.6L113.1 17.6L116.5 14.2L120.0 11.9L122.8 12.6L124.6 16.3L125.8 21.1L127.4 24.2L130.1 24.4L134.0 22.4L138.2 20.2L141.5 20.1L143.1 23.0L143.3 27.8L143.5 32.2L145.0 34.4L148.5 34.2L153.2 32.9L157.4 32.6L159.4 34.6L159.1 38.8L157.8 43.5L157.6 47.0L159.8 48.5L164.2 48.7L169.0 48.9L171.9 50.5L171.8 53.8L169.6 58.0L167.6 61.9L167.8 64.6L170.9 66.2L175.7 67.4L179.4 69.2L180.1 72.0L177.8 75.5L174.4 78.9L172.4 81.8L173.5 84.3L177.3 86.6L181.3 89.2L183.0 92.0Z" fill="#FB3753"/><circle cx="100" cy="92" r="60" fill="#fff"/><circle cx="100" cy="92" r="53" fill="none" stroke="#FB3753" stroke-width="2"/><text x="100" y="94" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="32" font-weight="800" fill="#FB3753">PoSH</text><text x="100" y="116" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="11" font-weight="800" fill="#15212b" letter-spacing="3">CERTIFIED</text><text x="100" y="64" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="11" fill="#FB3753">★ ★ ★</text>'},
};
function medal(b, size = '') {
  if (b.art && BADGE_ART[b.art]) return `<svg class="medal art ${size}" viewBox="0 0 200 220" role="img" aria-label="${esc(b.name)} badge">${BADGE_ART[b.art].svg}</svg>`;
  const col = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#FB3753';
  const ini = esc((b.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase());
  return `<svg class="medal ${size}" viewBox="0 0 84 96" role="img" aria-label="${esc(b.name)} badge"><path d="M28 60 18 94l14-8 10 10 4-30zM56 60l10 34-14-8-10 10-4-30z" fill="${col}" opacity=".55"/><circle cx="42" cy="40" r="34" fill="${col}"/><circle cx="42" cy="40" r="27" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="2" stroke-dasharray="3 4"/><text x="42" y="48" text-anchor="middle" font-family="system-ui,sans-serif" font-size="22" font-weight="800" fill="#fff">${ini}</text></svg>`;
}

/* ---------- Backends ---------- */
const SERVER = document.querySelector('meta[name="nb-mode"]')?.content === 'server';
class ApiError extends Error { constructor(m, s) { super(m); this.status = s; } }
/* In the browser-only preview there is no server to fetch email icons from, so emails carry them inline */
function inlineEmailIcons() { const memo = {}; C.setEmailIconUrl((n, hex) => { if (!memo[n + hex]) { const b = C.emailIcon(n, hex); let t = ''; for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); memo[n + hex] = 'data:image/png;base64,' + btoa(t); } return memo[n + hex]; }); }
/* Uploads: files up to 1 MB go in one request. Larger files go in 1 MB pieces, 4 connections at once, grouped so each
   request takes about 15 seconds at the speed measured so far (1 to 8 pieces): small requests on slow connections, so
   none runs into a proxy time limit (often 60 s), larger ones on fast connections, which stay fast from far away. */
const UPLOAD_SINGLE_MAX = 1024 * 1024, UPLOAD_PIECE = 1024 * 1024, UPLOAD_PARALLEL = 4, UPLOAD_MAX_GROUP = 8, UPLOAD_TARGET_S = 15, UPLOAD_TRIES = 6;
/* One POST with upload progress (fetch() cannot report upload progress) */
function xhrPost(url, body, headers, {onProgress, signal} = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('POST', url); x.withCredentials = true; x.setRequestHeader('X-NB-Request', '1');
    for (const [k, v] of Object.entries(headers || {})) x.setRequestHeader(k, v);
    if (onProgress) x.upload.onprogress = e => onProgress(e.loaded);
    if (signal) { if (signal.aborted) return reject(Object.assign(new ApiError('Upload cancelled.', 0), {cancelled:true})); signal.addEventListener('abort', () => x.abort(), {once:true}); }
    x.onload = () => { let data = {}; try { data = JSON.parse(x.responseText || '{}'); } catch (e) {}
      if (x.status >= 200 && x.status < 300) return resolve(data);
      if (x.status === 413 && !data.error) return reject(new ApiError('This file is larger than the web server in front of NB Academy allows. Ask whoever runs the server to raise the upload limit (for nginx: client_max_body_size 1g;) and try again.', 413));
      if ((x.status === 502 || x.status === 504) && !data.error) return reject(new ApiError('The server took too long to answer. Try again in a moment.', x.status));
      if (x.status >= 500 && !data.error) return reject(new ApiError(`The web server in front of NB Academy refused the upload (error ${x.status}). This usually means it could not store the upload temporarily, most often because the server's disk is full. Ask whoever runs the server to check the free disk space and that nginx's client_body_temp folder is writable. Site administration › General › Check server storage shows the space NB Academy sees.`, x.status));
      reject(new ApiError(data.error || `Upload failed (${x.status})`, x.status)); };
    x.onerror = () => reject(new ApiError('The upload stopped: the connection to the server was lost. Check your internet connection and try again.', 0));
    x.onabort = () => reject(Object.assign(new ApiError('Upload cancelled.', 0), {cancelled:true}));
    x.send(body);
  });
}
const ServerBackend = {
  server:true,
  async req(method, url, body, headers = {}, opts = {}) {
    const r = await fetch(url, {method, credentials:'same-origin', keepalive:!!opts.keepalive, headers:{'X-NB-Request':'1', ...(body && !(body instanceof Blob) ? {'Content-Type':'application/json'} : {}), ...headers}, body:body instanceof Blob ? body : body ? JSON.stringify(body) : undefined});
    let data = {}; try { data = await r.json(); } catch (e) {}
    if (!r.ok && r.status === 413 && !data.error) throw new ApiError('This file is larger than the web server in front of NB Academy allows. Ask whoever runs the server to raise the upload limit (for nginx: client_max_body_size 1g;) and try again.', 413);
    if (!r.ok && (r.status === 502 || r.status === 504) && !data.error) throw new ApiError('The server took too long to answer. For large uploads, ask whoever runs the server to raise the proxy timeouts (for nginx: proxy_read_timeout and client_body_timeout 600s;).', r.status);
    if (!r.ok) throw new ApiError(data.error || `Request failed (${r.status})`, r.status);
    return data;
  },
  async init() { return (await this.req('GET', '/api/state')).state; },
  async login(username, password) { return this.req('POST', '/api/login', {username, password}); },
  async loginMfa(ticket, code) { return this.req('POST', '/api/login/mfa', {ticket, code}); },
  async logout() { await this.req('POST', '/api/logout', {}); },
  async liveJoin(mid, sid) { return this.req('POST', '/api/live/join', sid ? {sid} : {mid}); },
  async op(name, payload, opts) { return this.req('POST', '/api/op', {op:name, payload}, {}, opts || {}); }, // opts.keepalive: still sent if the page is closing
  async loginAs(id) { return (await this.req('POST', '/api/loginas', {id})).state; },
  /* Upload with progress. Files over 16 MB go in 8 MB pieces, 4 at a time, each on its own connection:
     the server can be far away (high latency), where one connection is slow but several together are fast. */
  async upload(file, {onProgress, signal} = {}) {
    if (file.size <= UPLOAD_SINGLE_MAX) return xhrPost('/api/upload?name=' + encodeURIComponent(file.name), file, {'Content-Type':file.type || 'application/octet-stream'}, {onProgress:(l) => onProgress?.(l, file.size), signal});
    const start = await this.req('POST', '/api/upload/start', {name:file.name, type:file.type || 'application/octet-stream', size:file.size, piece:UPLOAD_PIECE});
    const {id, piece, pieces} = start, inflight = new Map(); let done = 0; const report = () => { let t = done; for (const v of inflight.values()) t += v; onProgress?.(Math.min(t, file.size), file.size); };
    const abortAll = new AbortController(); const stop = () => abortAll.abort(); signal?.addEventListener('abort', stop);
    let next = 0, failure = null, group = 1, rate = 0; const retry = [], tries = {};
    const bytesOf = (i, n) => Math.min(file.size, (i + n) * piece) - i * piece;
    const sendRange = async (i, n) => {
      const blob = file.slice(i * piece, i * piece + bytesOf(i, n)), key = i + ':' + n, t0 = performance.now();
      try {
        await xhrPost(`/api/upload/piece?id=${id}&index=${i}&count=${n}`, blob, {'Content-Type':'application/octet-stream'}, {onProgress:l => { inflight.set(key, l); report(); }, signal:abortAll.signal});
        inflight.delete(key); done += blob.size; report();
        // Speed of one connection, smoothed; the next requests are sized to take about UPLOAD_TARGET_S seconds
        const r = blob.size / Math.max(.2, (performance.now() - t0) / 1000); rate = rate ? rate * .6 + r * .4 : r;
        group = Math.max(1, Math.min(UPLOAD_MAX_GROUP, Math.floor(rate * UPLOAD_TARGET_S / piece)));
      } catch (e) {
        inflight.delete(key); report();
        if (e.cancelled || abortAll.signal.aborted || (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429)) throw e;
        group = 1; rate = rate / 2; // something cut the request off: go small
        if (n > 1) { for (let k = n - 1; k >= 0; k--) retry.unshift([i + k, 1]); return; } // retry the range one piece at a time
        tries[i] = (tries[i] || 0) + 1; if (tries[i] >= UPLOAD_TRIES) throw e;
        await new Promise(r => setTimeout(r, 1000 * tries[i])); retry.unshift([i, 1]);
      }
    };
    const worker = async () => { while (!failure) { let r = retry.shift(); if (!r) { if (next >= pieces) { if (inflight.size) { await new Promise(res => setTimeout(res, 300)); continue; } break; } const n = Math.min(group, pieces - next); r = [next, n]; next += n; }
      try { await sendRange(...r); } catch (e) { failure ||= e; abortAll.abort(); } } };
    try {
      await Promise.all(Array.from({length:Math.min(UPLOAD_PARALLEL, pieces)}, worker));
      if (failure) throw failure;
      return await this.req('POST', `/api/upload/finish?id=${id}`, {});
    } catch (e) {
      this.req('POST', `/api/upload/abort?id=${id}`, {}).catch(() => {});
      if (signal?.aborted) throw Object.assign(new ApiError('Upload cancelled.', 0), {cancelled:true});
      throw e;
    } finally { signal?.removeEventListener('abort', stop); }
  },

  async forgot(login) { return this.req('POST', '/api/forgot', {login}); },
  async tokenInfo(t) { return this.req('GET', '/api/token?t=' + encodeURIComponent(t)); },
  async tokenPassword(token, password) { return this.req('POST', '/api/token-password', {token, password}); },
  async testEmail(to) { return this.req('POST', '/api/admin/test-email', {to}); },
  async testLdap(username, password) { return this.req('POST', '/api/admin/test-ldap', {username, password}); },
  // Videos carry a signed key (S.mediaKeys) so a phone browser's own video player can load them without the sign-in cookie
  fileUrl: (f, dl) => `/files/${f.id}/${encodeURIComponent(f.name)}${dl ? '?dl=1' : S?.mediaKeys?.[f.id] ? '?k=' + encodeURIComponent(S.mediaKeys[f.id]) : ''}`,
  backupUrl: (cid, users) => `/api/backup/${cid}${users ? '?users=1' : ''}`,
  certPdfUrl: code => `/cert/${code}.pdf`,
  scormUrl: m => { const [p, q] = (m.launch || 'index.html').split('?'); return `/scorm/${m.id}${/^[\w-]+$/.test(m.packageId || '') ? '~' + m.packageId : ''}/${p.split('/').map(encodeURIComponent).join('/')}${q ? '?' + q : ''}`; },
  async fileText(f) { const r = await fetch(this.fileUrl(f)); return r.text(); }
};
const LocalBackend = (() => {
  const KEY = 'nbacademy.v3', FKEY = 'nbacademy.v3.files', SKEY = 'nbacademy.v3.session';
  let id = 0; const env = {now:Date.now, uid:p => (p || 'x') + Date.now().toString(36).slice(-4) + (++id).toString(36) + Math.random().toString(36).slice(2, 6), hash:pw => ({password:pw}), verify:(u, pw) => u.password === pw};
  let DB = null, FILES = {}, SID = null, ticket = null;
  const get = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } };
  const del = k => { try { localStorage.removeItem(k); } catch (e) {} };
  function fresh() {
    const s = C.seed(env); DB = s.state; FILES = {};
    for (const [fid, x] of Object.entries(s.files)) { const f = DB.files.find(y => y.id === fid); FILES[fid] = typeof x === 'string' ? `data:${f?.type || 'text/plain'};charset=utf-8,` + encodeURIComponent(x) : `data:${x.type};base64,${x.base64}`; }
    C.tidyData(DB); C.tick(DB, env); persist();
  }
  function persist() { set(KEY, JSON.stringify(DB)); set(FKEY, JSON.stringify(FILES)); if (SID) set(SKEY, SID); else del(SKEY); }
  const view = () => SID ? C.view(DB, SID) : null;
  return {
    server:false, env,
    async init() {
      if (!DB) {
        try { const raw = get(KEY); DB = raw ? JSON.parse(raw) : null; FILES = JSON.parse(get(FKEY) || '{}'); } catch (e) { DB = null; }
        if (!DB || DB.version !== C.VERSION) fresh(); else { const added = C.BUILTIN_ROLES.filter(r => !DB.roles.some(x => x.id === r.id)); added.forEach(r => DB.roles.push(C.clone(r))); if (C.tidyData(DB).length || added.length) persist(); }
        SID = get(SKEY); if (SID && !DB.users.some(u => u.id === SID)) SID = null;
      }
      if (C.tick(DB, env)) persist();
      return view();
    },
    async login(username, password) {
      const r = C.login(DB, username, password, env); persist();
      if (!r.user) throw new ApiError(r.error + (DB.site.demo && !r.locked ? ' Demo accounts use the password "demo".' : ''), 401);
      if (r.user.mfaEnabled) { ticket = r.user.id; return {mfa:true, ticket:'local'}; }
      SID = r.user.id; persist(); return {state:view()};
    },
    async loginMfa(t, code) { const u = DB.users.find(x => x.id === ticket); if (!u || !C.verifyTotp(u.mfaSecret, code, Date.now())) throw new ApiError('That code is not correct. Use the newest code from your authenticator app.', 401); SID = u.id; ticket = null; persist(); return {state:view()}; },
    async logout() { SID = null; persist(); },
    async op(name, payload) {
      const snap = JSON.stringify(DB);
      try { const result = C.run(DB, SID, name, C.clone(payload ?? {}), env); persist(); return {result:result == null ? null : C.clone(result), state:view()}; }
      catch (e) { DB = JSON.parse(snap); throw new ApiError(e.message, e.status || 500); }
    },
    async loginAs(uid) { await this.op('loginAsCheck', {id:uid}); C._.audit(DB, env, SID, 'Logged in as another user', DB.users.find(u => u.id === uid).username); SID = uid; persist(); return view(); },
    async upload(file, {onProgress} = {}) { onProgress?.(file.size, file.size);
      if (file.size > 3 * 1048576) throw new ApiError('In the preview, files are limited to 3 MB. The server edition accepts up to 1 GB.', 413);
      const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new ApiError('Could not read the file.', 400)); r.readAsDataURL(file); });
      const fid = 'f_' + Math.random().toString(36).slice(2, 12);
      FILES[fid] = url;
      const out = await this.op('registerFile', {id:fid, name:file.name, type:file.type || 'application/octet-stream', size:file.size});
      if (/zip/.test(file.type) || /\.zip$/i.test(file.name)) { try { const launch = await previewScormLaunch(url); if (launch) { const lid = fid + '_launch'; FILES[lid] = launch.html; DB.files.push({id:lid, name:launch.name, type:'text/html', size:launch.html.length, owner:SID, time:Date.now()}); out.result.launchFileId = lid; out.result.launch = launch.name; out.state = view(); } } catch (e) {} }
      if (!set(FKEY, JSON.stringify(FILES))) toast('Browser storage is full, so this file is only kept until you reload.');
      return out;
    },
    async forgot(login) { const q = String(login || '').trim().toLowerCase(); const u = DB.users.find(x => C.sameName(x.username, q) || C.sameName(x.email, q)); if (u) { const tok = C._.makeToken(DB, env, u.id, 'reset', 2 * 3600e3); C._.notifyT(DB, env, 'passwordReset', u.id, {link:C.linkTo(DB, 'setpassword', tok)}); persist(); } return {ok:true}; },
    async tokenInfo(t) { const x = C._.useToken(DB, env, t, false); const u = x && DB.users.find(y => y.id === x.userId); return u ? {valid:true, name:u.firstname, username:u.username} : {valid:false}; },
    async tokenPassword(token, password) { const x = C._.useToken(DB, env, token, false); if (!x) throw new ApiError('This link has expired or was already used.', 400); try { C._.checkPassword(DB, password); } catch (e) { throw new ApiError(e.message, 400); } const u = DB.users.find(y => y.id === x.userId); u.password = password; u.mustChangePassword = false; C._.useToken(DB, env, token, true); persist(); return {ok:true, username:u.username}; },
    async testEmail() { throw new ApiError('The preview cannot send email. Use the server edition to test SMTP.', 400); },
    async testLdap() { throw new ApiError('The preview cannot reach a directory server. Use the server edition to test LDAP.', 400); },
    fileUrl: f => FILES[f.id] || '#',
    backupUrl: () => null, certPdfUrl: () => null,
    scormUrl: () => null,
    fileData: id => FILES[id],
    async fileText(f) { const u = FILES[f.id] || ''; const i = u.indexOf(','); if (i < 0) return ''; const meta = u.slice(0, i); const data = u.slice(i + 1); return meta.includes('base64') ? decodeURIComponent(escape(atob(data))) : decodeURIComponent(data); },
    reset() { fresh(); const un = SID && DB.users.find(u => u.id === SID); SID = un ? SID : null; persist(); return view(); },
    outboxLink(m) { const x = /\?go=setpassword&id=([\w-]+)/.exec(m.body || ''); return x ? x[1] : null; }
  };
})();
/* Preview only: read a zip in the browser and return the launch HTML of a single-file SCORM package */
async function previewScormLaunch(dataUrl) {
  if (typeof DecompressionStream === 'undefined') return null;
  const buf = Uint8Array.from(atob(dataUrl.split(',')[1]), c => c.charCodeAt(0)); const dv = new DataView(buf.buffer);
  let eo = -1; for (let i = buf.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eo = i; break; } if (eo < 0) return null;
  let p = dv.getUint32(eo + 16, true); const n = dv.getUint16(eo + 10, true), files = {};
  for (let k = 0; k < n; k++) {
    const method = dv.getUint16(p + 10, true), cs = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.slice(p + 46, p + 46 + nl)); p += 46 + nl + xl + cl;
    const st = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true), raw = buf.slice(st, st + cs);
    files[name] = method === 0 ? raw : method === 8 ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()) : null;
  }
  const man = Object.keys(files).find(x => /imsmanifest\.xml$/i.test(x)); if (!man) return null;
  const href = (new TextDecoder().decode(files[man]).match(/<resource\b[^>]*href\s*=\s*"([^"]+)"/i) || [])[1]; if (!href || !files[href]) return null;
  return {name:href, html:'data:text/html;charset=utf-8,' + encodeURIComponent(new TextDecoder().decode(files[href]))};
}
const B = SERVER ? ServerBackend : LocalBackend;
if (!SERVER) inlineEmailIcons();

/* ---------- State ---------- */
let S = null, h = null;
const ui = {editing:false, view:{name:'dashboard', p:{}}, cal:null, attempt:null, timer:null, confirmFn:null, loginErr:'', replyTo:null, lesson:null, msgWith:null, gloss:{letter:'', q:''}, grp:'', csv:null, upload:{}, saveT:null,
  mode:null, mfaTicket:null, loginView:'login', token:null, lastActive:Date.now(), team:{cohort:'', filter:'all', course:''}, ana:{group:'department', department:'', course:''}};
// h uses read-only indexes (the browser never changes these lists itself); they are rebuilt on every render
function setState(st) { S = st; h = S ? C.H(S, S.me).freeze() : null; if (S) { applyBranding(); applyPrefs(); LOGO = logoHTML(); if (typeof watchDone === 'function') watchDone(); } }
const FAIL = Symbol('fail');
async function act(name, payload, okMsg, opts = {}) {
  try {
    const r = await B.op(name, payload);
    if (r.state) setState(r.state); if (!opts.silent) render(); if (okMsg) toast(okMsg);
    return r.result;
  } catch (e) {
    if (e.status === 401) { setState(null); ui.loginErr = e.message; render(); return FAIL; }
    if (e.status === 428) { try { setState(await B.init()); render(); } catch (x) {} toast(e.message, true); return FAIL; }
    if (opts.errEl) { const el = document.getElementById(opts.errEl); if (el) { el.textContent = e.message; el.hidden = false; return FAIL; } }
    toast(e.message, true); return FAIL;
  }
}

/* ---------- Branding and accessibility ---------- */
function shade(hex, f) { const n = parseInt(hex.slice(1), 16); const c = [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f)); return '#' + c.map(v => v.toString(16).padStart(2, '0')).join(''); }
// Browser tab icon: the site's uploaded logo if there is one, otherwise the NB mark in the brand colours.
function applyFavicon(b) {
  let el = document.getElementById('favicon'); if (!el) { el = document.createElement('link'); el.id = 'favicon'; el.rel = 'icon'; document.head.appendChild(el); }
  let href = '';
  if (b?.logo) href = B.server ? '/api/logo?v=' + encodeURIComponent(b.logo) : (S && fileOf(b.logo) ? B.fileUrl(fileOf(b.logo)) : '');
  if (href) { el.removeAttribute('type'); }
  else { el.type = 'image/png'; href = BRAND_ASSETS.icon.src; } // the red NoBroker mark
  if (el.getAttribute('href') !== href) el.setAttribute('href', href);
}
function applyBranding() {
  const b = (S?.site || window.__site || {}).branding; let st = document.getElementById('brandcss');
  try { applyFavicon(b); } catch (e) {}
  if (!b || (b.primary.toLowerCase() === '#fb3753' && b.accent === '#000000') || (b.primary === '#0e6175' && b.accent === '#d2831a')) { if (st) st.textContent = ''; return; }
  if (!st) { st = document.createElement('style'); st.id = 'brandcss'; document.head.appendChild(st); }
  const p = b.primary, a = b.accent;
  // Readable text on a colour: whichever of black or white contrasts more. Header text stays white unless the colour is very light.
  const lum = hx => { const n = parseInt(hx.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [.2126, .7152, .0722][i], 0); };
  const ink = hx => (lum(hx) + .05) / .05 > 1.05 / (lum(hx) + .05) ? '#000000' : '#ffffff', navInk = lum(p) > .5 ? '#000000' : '#ffffff';
  const head = `--nav:${p};--nav-hover:${shade(p, -.12)};--nav-ink:${navInk};--nav-muted:${navInk === '#ffffff' ? shade(p, .85) : shade(p, -.75)}`; // the header is the primary colour in light and dark mode
  const darkAccent = lum(a) < .05 ? '#ffffff' : shade(a, .2);
  st.textContent = `:root{${head};--brand:${p};--brand-ink:${ink(p)};--brand-soft:${shade(p, .86)};--brand-text:${lum(p) > .18 ? shade(p, -.25) : p};--accent:${a};--accent-ink:${ink(a)};--accent-soft:${shade(a, .85)}}
  @media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${head};--brand:${shade(p, .2)};--brand-ink:${ink(shade(p, .2))};--brand-soft:${shade(p, -.6)};--brand-text:${shade(p, .45)};--accent:${darkAccent};--accent-ink:${ink(darkAccent)}}}
  :root[data-theme="dark"]{${head};--brand:${shade(p, .2)};--brand-ink:${ink(shade(p, .2))};--brand-soft:${shade(p, -.6)};--brand-text:${shade(p, .45)};--accent:${darkAccent};--accent-ink:${ink(darkAccent)}}`;
}
function applyPrefs() {
  const pr = h?.me()?.prefs || {}; const r = document.documentElement;
  r.classList.toggle('hc', !!pr.contrast); r.classList.toggle('rm', !!pr.motion);
  r.style.fontSize = pr.text && pr.text !== '100' ? `${pr.text}%` : '';
}

/* ---------- Helper shortcuts ---------- */
const me = () => h.me();
const fullname = u => h.fullname(u);
const initials = u => { if (!u) return '?'; const w = C.personName(u).split(' ').filter(Boolean); return ((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase(); };
const avatar = (u, size = 34) => `<span class="avatar" style="width:${size}px;height:${size}px;background:hsl(${hash(u?.id) % 360} 45% 38%)">${esc(initials(u))}</span>`;
const fileOf = id => S.files.find(f => f.id === id);
const roleName = id => h.role(id)?.name || id;
const siteAdminCaps = ['site:config', 'user:manage', 'user:upload', 'role:manage', 'course:create', 'backup:restore', 'site:viewlogs', 'cohort:manage', 'path:manage', 'qbank:manage', 'audit:view'];
const canSiteAdmin = () => siteAdminCaps.some(c => h.has(c));
const isEditorAnywhere = () => h.isAdmin() || h.has('course:manageactivities') || S.enrol.some(e => e.userId === S.me && h.role(e.role)?.caps?.['course:manageactivities']);
const STATUS = {notstarted:['Not started', ''], inprogress:['In progress', 'brand'], completed:['Completed', 'ok'], overdue:['Overdue · locked', 'bad']};
/* Where "Resume" should take a learner: the last activity if unfinished, otherwise the next unfinished one that is unlocked */
function resumeTarget(cid) {
  const e = h.enrolOf(cid); const last = e?.lastMod && S.mods[e.lastMod];
  if (last && h.trackable(last) && !h.isDone(last, S.me) && !h.modLock(last)) return last;
  return h.courseMods(cid).filter(h.trackable).find(m => !h.isDone(m, S.me) && !h.modLock(m)) || null;
}
const statusChip = st => st ? `<span class="chip ${STATUS[st][1]}">${st === 'overdue' ? lockIcon() + ' ' : ''}${STATUS[st][0]}</span>` : '';

/* ---------- Role switcher (Learner view / workspaces) ---------- */
function modes() {
  const ps = h.personas(), m = [];
  if (ps.includes('learner')) m.push(['learner', 'Learner']);
  if (ps.includes('teamlead')) m.push(['teamlead', 'Team Lead']);
  if (ps.includes('trainer')) m.push(['trainer', 'Trainer']);
  if (ps.includes('moderator')) m.push(['moderator', 'Content Moderator']);
  if (ps.includes('hrbp')) m.push(['hrbp', 'HRBP']);
  if (ps.includes('admin') || (!ps.includes('moderator') && canSiteAdmin()) || h.has('analytics:site') || h.has('access:approve')) m.push(['admin', 'Admin']);
  if (!m.length) m.push(['learner', 'Learner']);
  return m;
}
function currentMode() {
  const ms = modes().map(x => x[0]);
  if (!ui.mode || !ms.includes(ui.mode)) { let saved = null; try { saved = localStorage.getItem('nb.mode.' + S.me); } catch (e) {} ui.mode = ms.includes(saved) ? saved : ms[ms.length - 1]; }
  return ui.mode;
}
function setMode(m) { ui.mode = m; try { localStorage.setItem('nb.mode.' + S.me, m); } catch (e) {} if (m !== 'admin' && m !== 'trainer') ui.editing = false; go(homeFor(m)); }
const homeFor = m => ({learner:'dashboard', teamlead:'team', trainer:'trainer', moderator:'home', hrbp:'hrcourses', admin:'analytics'}[m] || 'dashboard');

/* ---------- Rendering ---------- */
const app = document.getElementById('app');
const modalEl = document.getElementById('modal');
const VIEWS = {};
function go(name, p = {}, fromHistory = false) {
  if (ui.timer) { clearInterval(ui.timer); ui.timer = null; }
  // Leaving a quiz: save the latest answers now rather than after the usual short delay
  if (name !== 'attempt' && ui.attempt) { if (ui.saveT) { clearTimeout(ui.saveT); ui.saveT = null; } const A0 = ui.attempt; B.op('saveQuizAnswers', {aid:A0.aid, answers:A0.answers}).catch(() => {}); }
  if (name !== 'attempt') ui.attempt = null;
  // Leaving a video: save the exact position now (normally saved every few seconds)
  if (typeof videoAway === 'function') videoAway('page');
  if (name !== 'lessonplay') ui.lesson = null;
  if (name !== 'liveroom') ui.liveRoom = null; // leaving the video room ends the call
  if (ui.player) exitPlayer(true);
  ui.view = {name, p}; ui.replyTo = null;
  // The "next activity" countdown stays only while the learner is still on the activity they just completed (e.g. quiz → its result)
  if (ui.autoNext && (typeof currentModId !== 'function' || currentModId() !== ui.autoNext.from)) cancelAutoNext();
  closeModal(); render(); window.scrollTo(0, 0);
  if (!fromHistory) pushNav();
  if (typeof presence === 'function') { clearTimeout(ui.presT); ui.presT = setTimeout(presence, 2000); } // tell the live dashboard soon after moving to another page
}
/* Browser history: each page is a history entry, so the browser's Back button (and the back gesture on phones) moves through NB Academy */
function navState() { return {nb:1, uid:S?.me || null, view:ui.view, cmid:ui.attempt?.cmid || ui.lesson?.cmid || null}; }
/* The page to show for a saved history entry. A quiz or lesson that is no longer open returns to its activity page. */
function navTarget(st) {
  let {name, p} = st.view || {name:'dashboard', p:{}};
  if ((name === 'attempt' && !ui.attempt) || (name === 'lessonplay' && !ui.lesson)) { if (st.cmid && S.mods[st.cmid]) { name = 'mod'; p = {id:st.cmid}; } else { name = homeFor(currentMode()); p = {}; } }
  return {name, p:p || {}};
}
function pushNav() { try { history.pushState(navState(), ''); } catch (e) {} }
function replaceNav() { try { history.replaceState(navState(), ''); } catch (e) {} }
window.addEventListener('popstate', e => {
  if (ui.ignorePop) { ui.ignorePop = false; return; } // the full-screen player removing its own history entry
  if (ui.player) { exitPlayer(true); return; } // the phone's Back button closes the player
  const st = e.state; if (!st || !st.nb || !S) return;
  const {name, p} = navTarget(st);
  go(name, p, true);
});
/* "Back to …" link at the top of activity pages: where it goes, and what it says */
function backLink() {
  const v = ui.view.name, p = ui.view.p || {}, mod = id => S.mods[id], typeName = m => (C.TYPES[m.type]?.label || 'activity').toLowerCase();
  let to = null, label = '';
  if (v === 'mod') { const m = mod(p.id); if (m && h.course(m.courseId)) { to = ['course', m.courseId]; label = `Back to ${h.course(m.courseId).fullname}`; } }
  else if (v === 'attempt' || v === 'lessonplay') { const m = mod((v === 'attempt' ? ui.attempt : ui.lesson)?.cmid); if (m) { to = ['mod', m.id]; label = v === 'attempt' ? `Back to ${m.name} (your answers are saved)` : `Back to ${m.name}`; } }
  else if (v === 'review') { const a = S.attempts.find(x => x.id === p.id), m = a && mod(a.cmid); if (m) { to = ['mod', m.id]; label = `Back to ${m.name}`; } }
  else if (v === 'liveroom') { if (p.sid) { const s = (S.sessions || []).find(x => x.id === p.sid); if (s) { to = ['session', s.id]; label = `Back to ${s.name}`; } } else { const m = mod(p.id); if (m) { to = ['mod', m.id]; label = `Back to ${m.name}`; } } }
  else if (v === 'session' || v === 'sessionEdit') { to = ['sessions', '']; label = 'Back to Live sessions'; }
  else if (v === 'submit' || v === 'grader') { const m = mod(p.id); if (m) { to = ['mod', m.id]; label = `Back to ${m.name}`; } }
  else if (v === 'discussion') { const d = S.posts.find(x => x.id === p.id), m = d && mod(d.cmid); if (m) { to = ['mod', m.id]; label = `Back to ${m.name}`; } }
  return to ? `<div class="backbar"><button class="btn ghost sm" data-go="${to[0]}" data-id="${esc(to[1])}"><span aria-hidden="true">←</span> ${esc(label)}</button></div>` : '';
}
function onboardingStep() {
  const u = me(); if (!u) return null;
  if (u.mustChangePassword) return 'password';
  if (C.mfaRequired(S, {...u, admin:u.admin}) && !u.mfaEnabled) return 'mfa';
  if ((u.termsAccepted || 0) < (S.site.terms?.version || 1)) return 'terms';
  if (!u.prefsSet && !u.hrTemp) return 'prefs'; // HR candidates (temporary accounts) skip the accessibility step
  return null;
}
function render() {
  queueMicrotask(() => { if (typeof syncHelp === 'function') syncHelp(); if (typeof syncNps === 'function') syncNps(); });   // the Help center button, on every page once signed in
  if (!S) { app.innerHTML = viewLogin(); return; }
  if (h) h.freeze();
  const step = onboardingStep();
  if (step) { app.innerHTML = viewOnboarding(step); return; }
  const V = VIEWS[ui.view.name] || VIEWS.dashboard;
  let body;
  try { body = V(ui.view.p || {}); } catch (e) { console.error(e); body = `<div class="card stack" style="max-width:560px"><h2>Something went wrong showing this page</h2><p class="muted small mono">${esc(e.message)}</p><div><button class="btn" data-go="dashboard">Back to dashboard</button></div></div>`; }
  app.innerHTML = navbar() + `<main class="page" id="main">${backLink()}${body}</main><footer class="foot">${esc(S.site.name)} · ${B.server ? 'Server edition' : 'Preview edition · data is stored in this browser'}</footer>`;
  afterRender();
}
function afterRender() {
  // An uploaded logo in the header: the site name goes next to it only when the logo is roughly square (a wide logo is a wordmark)
  const up = document.querySelector('.brand img.logo-up'); if (up) { const fit = () => { const nm = up.parentElement.querySelector('.brand-name'); if (nm) nm.hidden = up.naturalWidth > up.naturalHeight * 1.6; }; if (up.complete && up.naturalWidth) fit(); else { up.addEventListener('load', fit, {once:true}); up.addEventListener('error', () => { const nm = up.parentElement.querySelector('.brand-name'); if (nm) nm.hidden = false; }, {once:true}); } }
  if (typeof qbAutosize === 'function') document.querySelectorAll('.qb-card').forEach(qbAutosize);
  if (ui.view.name === 'attempt' && ui.attempt) { const q = S.mods[ui.attempt.cmid]; if (q?.timelimit && !ui.timer) { tick(); ui.timer = setInterval(tick, 1000); } }
  const qt = document.getElementById('qtype'); if (qt) toggleQFields();
  const tb = document.querySelector('.tbody'); if (tb) tb.scrollTop = tb.scrollHeight;
  if (typeof mountPlayers === 'function') mountPlayers();
  document.querySelectorAll('textarea').forEach(growArea);
  if (typeof watchDone === 'function') watchDone();
}
/* Text boxes grow with what is typed, and the line being typed stays on screen (also above a phone's keyboard) */
function growArea(t) {
  if (!t || t.closest('.qb-card,.tform') || t.readOnly || !t.isConnected || !t.offsetParent) return;
  const min = parseFloat(getComputedStyle(t).minHeight) || 0, y = window.scrollY;
  // Answers (quiz, assignment text) grow without limit; other boxes (e.g. email templates) up to most of the screen, then scroll inside
  const max = t.matches('[data-q],#subtext,#rmsg') ? Infinity : Math.max(320, window.innerHeight * 0.6);
  t.style.height = 'auto'; t.style.height = Math.max(min, Math.min(max, t.scrollHeight + t.offsetHeight - t.clientHeight)) + 'px';
  if (window.scrollY !== y) window.scrollTo(0, y);
}
function keepCaretInView(t) {
  if (t.selectionEnd < t.value.length - 1) return; // editing earlier text: the browser keeps that in view itself
  const vv = window.visualViewport, bottom = vv ? vv.offsetTop + vv.height : window.innerHeight, r = t.getBoundingClientRect();
  if (r.bottom > bottom - 12) window.scrollBy(0, r.bottom - bottom + 40);
}
document.addEventListener('input', e => { const t = e.target; if (t.tagName === 'TEXTAREA' && !t.closest('.qb-card,.tform')) { growArea(t); keepCaretInView(t); } });
function navbar() {
  const u = me(), v = ui.view.name, mode = currentMode(), ms = modes();
  const L = {learner:u.hrTemp ? [['dashboard', 'Dashboard'], ['mycourses', 'My learning']] : [['dashboard', 'Dashboard'], ['mycourses', 'My learning'], ['home', 'Library'], ['calendar', 'Calendar']],
    hrbp:[['hrcourses', 'HR Courses'], ['hranalytics', 'HR Analytics']],
    teamlead:[['team', 'Team workspace'], ['calendar', 'Calendar']],
    trainer:[['trainer', 'Trainer workspace'], ['mycourses', 'My courses'], ['calendar', 'Calendar']],
    moderator:[['home', 'Courses'], ['hrcourses', 'HR Courses'], ['admin', 'Site administration']],
    admin:[['analytics', 'Analytics'], ...(h.has('access:approve') ? [['approvals', 'Approvals']] : []), ['home', 'Courses'], ['hrcourses', 'HR Courses'], ['sessions', 'Live sessions'], ...(canSiteAdmin() ? [['admin', 'Site administration']] : [])]}[mode];
  // Anyone invited to a live session also gets the Live sessions tab
  if (mode !== 'admin' && (S.sessions || []).length) L.splice(L.length - 1, 0, ['sessions', 'Live sessions']);
  const pending = h.has('access:approve') ? S.accessRequests.filter(r => r.status === 'pending').length : 0;
  const courseCtx = ['course', 'participants', 'groups', 'grades', 'badges', 'creports', 'csettings', 'mod', 'attempt', 'review', 'discussion', 'grader', 'submit', 'lessonplay', 'wsassess'].includes(v);
  const hrCtx = courseCtx && ui.view.p && (h.course(ui.view.p.id)?.hr || h.course(S.mods[ui.view.p.id]?.courseId)?.hr);
  const on = k => (k === v || (k === 'hrcourses' && (v === 'hrsheet' || v === 'hranalytics' && mode !== 'hrbp' || hrCtx && mode !== 'learner')) || (k === 'sessions' && (['session', 'sessionEdit'].includes(v) || (v === 'liveroom' && ui.view.p?.sid))) || (k === 'mycourses' && courseCtx && !['admin', 'moderator'].includes(mode)) || (k === 'home' && courseCtx && !hrCtx && ['admin', 'moderator'].includes(mode))) ? 'on' : '';
  const um = h.unreadMessages(), un = h.unreadNotifications(), gq = h.gradingQueue().length;
  // The first four pages sit in the bar; any others (e.g. Site administration) are in the small ▾ menu after them
  const tab = ([k, l]) => `<button class="${on(k)}" data-go="${k}">${l}${HR_BETA.includes(k) ? ' ' + BETA : ''}${k === 'approvals' && pending ? ` <span class="count" style="position:static;display:inline-grid">${pending}</span>` : ''}</button>`;
  const notes = S.notifications.slice().sort((a, b) => b.time - a.time).slice(0, 8);
  return `<header class="nav"><div class="nav-in">
    <button class="brand" data-go="${homeFor(mode)}" aria-label="${esc(S.site.name)} home">${hasUploadedLogo() ? `${LOGO.replace('class="logo"', 'class="logo logo-up"')}<b class="brand-name" hidden>${esc(S.site.name)}</b>` : WORDMARK()}</button>
    <nav class="prim" aria-label="Primary">${L.slice(0, 4).map(tab).join('')}</nav>
    ${L.length > 4 ? `<details class="pmore"><summary class="${L.slice(4).some(([k]) => on(k)) ? 'on' : ''}" aria-label="More pages"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
      <div class="menu">${L.slice(4).map(tab).join('')}</div></details>` : ''}
    <div class="nav-r">
      ${ms.length > 2 ? `<details class="mdrop"><summary aria-label="Switch access, current view: ${esc((ms.find(([k]) => k === mode) || [, ''])[1])}"><span>Switch access</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
        <div class="menu"><div class="mhead muted small">Viewing as <b>${esc((ms.find(([k]) => k === mode) || [, ''])[1])}</b></div>${ms.map(([k, l]) => `<button class="${k === mode ? 'on' : ''}" data-act="setMode" data-m="${k}" aria-pressed="${k === mode}">${l}${k === mode ? ' <span aria-hidden="true">✓</span>' : ''}</button>`).join('')}</div></details>`
      : ms.length > 1 ? `<div class="modesw" role="group" aria-label="Switch view">${ms.map(([k, l]) => `<button class="${k === mode ? 'on' : ''}" data-act="setMode" data-m="${k}" aria-pressed="${k === mode}">${l}</button>`).join('')}</div>` : ''}
      ${isEditorAnywhere() && mode !== 'learner' ? `<label class="switch" title="Edit mode"><input type="checkbox" id="editmode" aria-label="Edit mode" ${ui.editing ? 'checked' : ''}> Edit mode</label>` : ''}
      <button class="nav-ico" data-go="messages" aria-label="Messages${um ? `, ${um} unread` : ''}"><svg viewBox="0 0 24 24">${SVG.chat}</svg>${um ? `<span class="count">${um}</span>` : ''}</button>
      <details class="ndrop"><summary class="nav-ico" aria-label="Notifications${un ? `, ${un} unread` : ''}${gq ? `, ${gq} to grade` : ''}"><svg viewBox="0 0 24 24">${SVG.bell}</svg>${un || gq ? `<span class="count">${un || gq}</span>` : ''}</summary>
        <div class="menu"><div class="mhead"><b>Notifications</b>${un ? '<button class="link small" data-act="readAllNotes">Mark all as read</button>' : ''}</div>
          ${gq ? `<button class="nitem" data-go="notifications" style="background:var(--warn-soft)"><span class="ud"></span><span style="min-width:0"><b class="small" style="display:block">Grading to do: ${gq} quiz attempt${gq === 1 ? '' : 's'}</b><span class="muted small">Subjective answers waiting for a trainer. Open the list.</span></span></button>` : ''}
          ${notes.map(noteItem).join('') || '<div class="empty small">You have no notifications.</div>'}
          <div class="mhead" style="border-top:1px solid var(--line)"><button class="link small" data-go="notifications">See all</button></div></div></details>
      <details class="umenu"><summary aria-label="User menu">${avatar(u)}</summary>
        <div class="menu"><div class="who"><b>${esc(fullname(u))}</b><div class="muted small">${esc(u.email)}</div></div>
          <button data-go="profile" data-id="${u.id}">Profile and security</button>
          <button data-go="record">My learning record</button>
          <button data-go="gradesoverview">Grades</button>
          <button data-go="messages">Messages</button>
          <button data-go="mybadges">Badges</button>
          ${me()?.hrTemp ? '' : '<button data-go="prefs">Accessibility</button>'}
          ${B.server ? '' : '<button data-act="resetDemo">Reset demo data</button>'}
          <button data-act="logout">Log out</button></div></details>
    </div></div></header>`;
}
function noteItem(n) { return `<button class="nitem ${n.read ? '' : 'unread'}" data-act="openNote" data-id="${n.id}"><span class="ud ${n.read ? 'r' : ''}"></span><span style="min-width:0"><b class="small" style="display:block">${esc(n.subject)}</b><span class="muted small">${esc(n.body)}${n.body ? ' · ' : ''}${ago(n.time)}</span></span></button>`; }
// HR Courses is in beta: a small "Beta" label on its tabs and page titles
const HR_BETA = ['hrcourses', 'hranalytics'], BETA = '<span class="beta" title="New feature, still being tried out">Beta</span>';
function phead(crumbs, title, extra = '') {
  const cr = crumbs.filter(c => c[0]).map(([l, g, id]) => g ? `<button data-go="${g}" ${id ? `data-id="${id}"` : ''}>${esc(l)}</button>` : `<span>${esc(l)}</span>`).join('<span class="sep">/</span>');
  return `<div class="phead"><nav class="crumbs" aria-label="Breadcrumb">${cr}</nav><div class="ptitle">${extra}<h1>${esc(title)}</h1></div></div>`;
}
const progressBar = p => `<div class="prog"><div class="bar"><i style="width:${p}%"></i></div><span class="num">${p}% complete</span></div>`;
const pattern = id => { const x = hash(id) % 360; return `background-image:repeating-linear-gradient(135deg,rgba(255,255,255,.09) 0 10px,transparent 10px 22px),linear-gradient(135deg,hsl(${x} 48% 30%),hsl(${(x + 45) % 360} 52% 42%))`; };
function notFound(msg) { return `<div class="card stack" style="max-width:560px"><h2>Not available</h2><p class="muted">${esc(msg || 'This item may have been deleted, or you may not have access to it.')}</p><div><button class="btn" data-go="dashboard">Go to dashboard</button></div></div>`; }
function fileChip(id, removable) {
  const f = fileOf(id); if (!f) return '';
  const url = B.fileUrl(f, true);
  return `<span class="fchip">${icon('file', 'sm')}<span>${url && url !== '#' ? `<a href="${esc(url)}" ${B.server ? '' : `download="${esc(f.name)}"`} target="_blank" rel="noopener">${esc(f.name)}</a>` : esc(f.name)}</span><span class="muted">${fmtSize(f.size)}</span>${removable ? `<button class="xbtn" style="font-size:1rem;padding:0 4px" data-act="${removable}" data-id="${f.id}" aria-label="Remove ${esc(f.name)}">×</button>` : ''}</span>`;
}
/* Searchable checkbox list used for picking people, courses and cohorts */
function picker(name, items, selected = [], opts = {}) {
  const id = 'pk' + Math.random().toString(36).slice(2, 7), sel = new Set(selected);
  return `<div class="picker"><input type="search" placeholder="${esc(opts.placeholder || 'Search')}" data-filter="#${id}" aria-label="${esc(opts.placeholder || 'Search')}">
    <div class="pick-list" id="${id}">${items.map(([v, label, sub]) => `<label class="check" data-s="${esc(String(label + ' ' + (sub || '')).toLowerCase())}"><input type="checkbox" name="${name}" value="${esc(v)}" ${sel.has(v) ? 'checked' : ''}> <span>${esc(label)}${sub ? ` <span class="muted small">${esc(sub)}</span>` : ''}</span></label>`).join('') || '<p class="muted small">Nothing to choose from.</p>'}</div></div>`;
}
const picked = (f, name) => [...f.querySelectorAll(`input[name="${name}"]:checked`)].map(x => x.value);

/* ---------- Modals & toast ---------- */
function openModal(title, body, wide) {
  modalEl.innerHTML = `<div class="mback" data-act="backdrop"><div class="mbox ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header><h2>${esc(title)}</h2><button class="xbtn" data-act="closeModal" aria-label="Close">×</button></header><div class="mb">${body}</div></div></div>`;
  const f = modalEl.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=search]),select,textarea,button.primary'); if (f) f.focus();
  const qt = document.getElementById('qtype'); if (qt) toggleQFields();
}
function closeModal() { modalEl.innerHTML = ''; }
function confirmBox(title, text, fn, label = 'Delete') {
  ui.confirmFn = fn;
  openModal(title, `<p>${text}</p><div class="mfoot"><button class="btn" data-act="closeModal">Cancel</button><button class="btn danger-solid" data-act="doConfirm">${esc(label)}</button></div>`);
}
let toastT;
function toast(msg, bad) { const t = document.getElementById('toast'); t.innerHTML = `<div style="${bad ? 'background:var(--bad);color:#fff' : ''}">${esc(msg)}</div>`; clearTimeout(toastT); toastT = setTimeout(() => t.innerHTML = '', bad ? Math.min(20000, Math.max(4500, String(msg).length * 70)) : 2600); }
function download(name, text, type = 'text/csv') {
  try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type})); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); } catch (e) {}
  if (!B.server && typeof text === 'string') openModal('Export', `<p class="muted small">In the preview, downloads may be blocked by the viewer. Copy the data below instead.</p><textarea rows="10" class="mono" style="font-size:.78rem" readonly id="exporttxt">${esc(text)}</textarea><div class="mfoot"><button class="btn primary" data-act="copyText" data-t="exporttxt">Copy to clipboard</button></div>`, true);
}
const csv = rows => rows.map(r => r.map(v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
