import { t, setLang, getLang } from './i18n.js';
import { loadVideo, detectSubject, computeFlags, makePreview, uploadMultipart, detectRecordedAt, resizeImage } from './media.js';

// ================= estado y API =================
const S = {
  me: null, members: [], spots: [], favSpots: new Set(), boards: [], myGrants: new Map(), grantsToMe: new Map(), reqIn: [], reqOut: new Set(), suggestions: [],
  videos: null, filters: { surfer: '', spot: '', board: '', dir: '' }, friendsScope: 'friends', board: { group: 'session', zoom: 220 },
};
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
Object.assign(S.board, store.get('sc_board', {}));

async function api(path, { method = 'GET', body, raw } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (raw) { opts.body = raw; opts.headers['content-type'] = raw.type || 'application/octet-stream'; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  const res = await fetch('/api/' + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || res.statusText); e.data = data; e.status = res.status; throw e; }
  return data;
}
const media = (key) => (key ? '/api/media/' + key : '');

async function boot() {
  const d = await api('me');
  Object.assign(S, {
    me: d.me, members: d.members, spots: d.spots, favSpots: new Set(d.favorite_spots), boards: d.boards,
    myGrants: new Map(d.my_grants.map((g) => [g.friend_email, g])), grantsToMe: new Map(d.grants_to_me.map((g) => [g.owner_email, g])),
    reqIn: d.requests_in || [], reqOut: new Set((d.requests_out || []).map((r) => r.email)), suggestions: d.suggestions || [],
  });
  setLang(d.me.lang || 'es');
  loadNotifications();
}

// ================= DOM =================
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const _rc = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...k) { return _rc.apply(this, k.flat(Infinity).filter((x) => x != null && x !== false)); };
const $app = () => document.getElementById('app');

const memberBy = (email) => S.members.find((m) => m.email === email);
const surferName = (v) => v.surfer_member_name || v.surfer_name || memberBy(v.uploader_email)?.name || '';
const LOCALE = () => ({ es: 'es', en: 'en', pt: 'pt-BR' }[getLang()]);
function fmtDate(s, opts = { dateStyle: 'medium', timeStyle: 'short' }) {
  if (!s) return '–';
  return new Intl.DateTimeFormat(LOCALE(), opts).format(new Date(s.length === 16 ? s + ':00' : s));
}
function ago(sqlDate) {
  const d = new Date(sqlDate.replace(' ', 'T') + 'Z');
  const s = (d - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(LOCALE(), { numeric: 'auto' });
  for (const [u, n] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]]) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u);
  return rtf.format(0, 'minute');
}
const fmtSec = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
const compass = (deg) => (deg == null ? '' : ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'][Math.round((deg % 360) / 45) % 8]);
const arrow = (deg) => (deg == null ? '' : h('span', { class: 'arrow', style: `transform:rotate(${deg + 180}deg)` }, '↑'));
const localIso = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

function avatar(person, size = 32) {
  const name = person?.name || person?.author_name || '?';
  const key = person?.avatar_key || person?.author_avatar || person?.surfer_avatar;
  if (key) return h('img', { class: 'avatar', src: media(key), alt: name, style: `width:${size}px;height:${size}px` });
  let hue = 0; for (const c of name) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  const ini = name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return h('span', { class: 'avatar ini', style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;background:hsl(${hue} 45% 42%)`, title: name }, ini);
}

function stars(n, cls = '') {
  return h('span', { class: 'stars ' + cls, title: n == null ? '' : `${n}/5` }, [1, 2, 3, 4, 5].map((i) => h('i', { class: n != null && i <= n ? 'on' : '' }, '★')));
}
function starInput(value, onChange) {
  const box = h('span', { class: 'stars input' });
  const draw = () => box.replaceChildren([1, 2, 3, 4, 5].map((i) => h('button', { type: 'button', class: value != null && i <= value ? 'on' : '', 'aria-label': `${i}/5`,
    onclick: () => { value = value === i ? null : i; onChange(value); draw(); } }, '★')));
  draw();
  return box;
}
const flagChips = (flags, help = false) => (flags || []).map((f) => h('span', { class: `chip flag flag-${f}`, title: t(`flag_${f}_help`) }, t(`flag_${f}`), help ? h('small', {}, t(`flag_${f}_help`)) : null));

// reproduce solo los clips visibles
const io = new IntersectionObserver((entries) => {
  for (const e of entries) { const v = e.target; if (e.isIntersecting) { if (!v.src && v.dataset.src) v.src = v.dataset.src; v.play().catch(() => {}); } else v.pause(); }
}, { rootMargin: '200px' });
function loopVideo(v) {
  const el = h('video', { class: 'loop', loop: true, playsInline: true, preload: 'none', poster: media(v.poster_key) });
  el.muted = true; el.setAttribute('muted', ''); el.setAttribute('playsinline', '');
  el.dataset.src = media(v.preview_key);
  io.observe(el);
  return el;
}

// ================= íconos (trazos estilo Lucide) =================
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  heart: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  waves: '<path d="M2 12c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 17c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 7c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  board: '<path d="M12 2c3 3 4 8 4 11s-1.5 9-4 9-4-6-4-9 1-8 4-11z"/><path d="M12 7v12"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
};
function icon(name, size = 20, extra = '') {
  return h('span', { class: 'ic ' + extra, 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>` });
}

// ================= tema claro / oscuro =================
function applyTheme(mode = store.get('sc_theme', 'light')) {
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0b1013' : '#f6f3ec');
}
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme());

// ================= notificaciones (campana) =================
const N = { items: [], unread: 0, invites_left: null, open: false };
const invitesKey = () => 'sc_inv_seen_' + (S.me?.email || '');
const invitesPending = () => N.invites_left > 0 && store.get(invitesKey(), -1) !== N.invites_left;
const bellCount = () => N.unread + (invitesPending() ? 1 : 0);
async function loadNotifications() {
  if (!S.me) return;
  try { Object.assign(N, await api('notifications')); } catch { return; }
  document.querySelectorAll('.bell-badge').forEach((b) => { const n = bellCount(); b.textContent = n > 9 ? '9+' : n; b.hidden = !n; });
}
setInterval(loadNotifications, 60000);

function notifItem(n) {
  const d = n.data || {};
  const when = h('span', { class: 'muted small' }, ago(n.created_at));
  if (n.kind === 'reset_request') {
    const area = h('div', {});
    return h('li', { class: 'ni' + (n.read_at ? '' : ' unread') }, h('div', { class: 'ni-dot key', html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>' }),
      h('div', { class: 'grow' }, h('p', {}, h('strong', {}, d.name), ' ', t('n_reset_request')), when,
        h('button', { class: 'btn small', onclick: async (e) => {
          e.currentTarget.remove();
          const r = await api(`members/${encodeURIComponent(d.email)}/reset`, { method: 'POST' });
          area.replaceChildren(shareBox(r.url, t('reset_message').replace('{n}', (d.name || '').split(' ')[0])));
        } }, t('reset_create_link')), area));
  }
  if (n.kind === 'friend_request') {
    const pending = S.reqIn.some((r) => r.email === d.email);
    const act = h('div', { class: 'ni-actions' });
    const answer = async (verb) => {
      await api(`friend-requests/${encodeURIComponent(d.email)}/${verb}`, { method: 'POST' }).catch(() => {});
      await boot();
      act.replaceChildren(h('span', { class: 'small ' + (verb === 'accept' ? 'ok' : 'muted') }, verb === 'accept' ? t('friend_added') : t('decline')));
      if (location.hash.startsWith('#/amigos')) route();
    };
    if (pending) act.append(h('button', { class: 'btn small', onclick: () => answer('accept') }, t('accept')), h('button', { class: 'btn small ghost', onclick: () => answer('decline') }, t('decline')));
    return h('li', { class: 'ni' + (n.read_at ? '' : ' unread') }, h('div', { class: 'ni-dot inv' }, '+'),
      h('div', { class: 'grow' }, h('p', {}, h('strong', {}, d.name), ' ', t('n_friend_request')), when, act));
  }
  if (n.kind === 'friend_accepted') return h('li', { class: 'ni' + (n.read_at ? '' : ' unread') }, h('div', { class: 'ni-dot ok' }, '✓'),
    h('div', { class: 'grow' }, h('p', {}, h('strong', {}, d.name), ' ', t('n_friend_accepted')), when));
  if (n.kind === 'invite_accepted') return h('li', { class: 'ni' + (n.read_at ? '' : ' unread') }, h('div', { class: 'ni-dot ok' }, '✓'),
    h('div', { class: 'grow' }, h('p', {}, h('strong', {}, d.name), ' ', t('n_invite_accepted')), when));
  if (n.kind === 'invites_granted') return h('li', { class: 'ni' + (n.read_at ? '' : ' unread') }, h('div', { class: 'ni-dot inv' }, '+'),
    h('div', { class: 'grow' }, h('p', {}, t('n_invites_granted').replace('{by}', d.by).replace('{n}', d.n)), when, h('a', { href: '#/amigos', class: 'small ni-link' }, t('invite_now'), ' →')));
  return null;
}

function bell() {
  const badge = h('span', { class: 'bell-badge' });
  const n0 = bellCount(); badge.textContent = n0 > 9 ? '9+' : n0; badge.hidden = !n0;
  const panel = h('div', { class: 'notif-panel', hidden: true });
  const wrap = h('div', { class: 'bell-wrap' });
  const draw = () => panel.replaceChildren(
    h('div', { class: 'np-head' }, h('strong', {}, t('notifications'))),
    N.invites_left > 0 ? h('a', { class: 'np-pinned', href: '#/amigos', onclick: () => close() }, h('div', { class: 'ni-dot inv' }, '+'),
      h('span', {}, t('n_invites_left').replace('{n}', N.invites_left)), h('span', { class: 'np-cta' }, t('invite_now'), ' →')) : null,
    N.items.length ? h('ul', { class: 'np-list' }, N.items.map(notifItem)) : (N.invites_left > 0 ? null : h('p', { class: 'muted small np-empty' }, t('no_notifications'))));
  const close = () => { panel.hidden = true; document.removeEventListener('click', outside); };
  const outside = (e) => { if (!wrap.contains(e.target)) close(); };
  const btn = h('button', { class: 'bell', 'aria-label': t('notifications'), onclick: async (e) => {
    e.stopPropagation();
    if (!panel.hidden) return close();
    await loadNotifications(); draw(); panel.hidden = false;
    setTimeout(() => document.addEventListener('click', outside), 0);
    if (N.invites_left > 0) store.set(invitesKey(), N.invites_left);
    if (N.unread) { api('notifications/read', { method: 'POST' }).catch(() => {}); N.unread = 0; }
    badge.hidden = true;
  } }, h('span', { html: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>' }), badge);
  wrap.append(btn, panel);
  return wrap;
}

// ================= navegación =================
function nav(active) {
  const items = [['#/', 'nav_timeline', 'home'], ['#/subir', 'nav_upload', 'plus'], ['#/amigos', 'nav_friends', 'users'], ['#/perfil', 'nav_profile', 'user']];
  const link = ([hash, key, ic]) => h('a', { href: hash, class: (active === key ? 'active ' : '') + (key === 'nav_upload' ? 'up' : ''), 'aria-current': active === key ? 'page' : null },
    key === 'nav_profile' ? avatar(S.me, 26) : icon(ic, 21), h('span', {}, t(key)));
  return h('div', { class: 'chrome' },
    h('header', { class: 'top' },
      h('a', { href: '#/', class: 'brand', 'aria-label': 'Meleko' }, h('span', { class: 'logo', role: 'img', 'aria-label': 'Meleko' })),
      h('span', { class: 'tagline' }, 'wave by wave'),
      h('nav', { class: 'topnav' }, items.slice(0, 3).map(link)),
      bell(),
      h('a', { href: '#/perfil', class: 'me-link' + (active === 'nav_profile' ? ' active' : ''), title: t('nav_profile') }, avatar(S.me, 30))),
    h('nav', { class: 'tabbar' }, items.map(link)));
}

// amigos cuyos videos puedo ver (sin mí); favoritos primero
function visibleFriends() {
  const others = S.members.filter((m) => m.email !== S.me.email && S.grantsToMe.get(m.email)?.can_view);
  others.sort((a, b) => (S.myGrants.get(b.email)?.favorite || 0) - (S.myGrants.get(a.email)?.favorite || 0) || a.name.localeCompare(b.name));
  return others;
}
// en Amigos: amigos (por defecto), todos (incluye mis videos) o un amigo
function friendsFilter(onChange) {
  const sc = S.friendsScope;
  const chip = (key, ...kids) => h('button', { class: 'chip' + (key.includes('@') ? ' person' : '') + (sc === key ? ' on' : ''), onclick: () => { S.friendsScope = key; onChange(); } }, ...kids);
  return h('div', { class: 'chips' },
    chip('friends', t('tl_friends')), chip('all', t('all_surfers')),
    visibleFriends().map((m) => chip(m.email, avatar(m, 20), m.name, S.myGrants.get(m.email)?.favorite ? h('span', { class: 'fav' }, '★') : null)));
}
// ================= línea de tiempo =================

async function loadVideos(force = false) { if (!S.videos || force) S.videos = await api('videos'); return S.videos; }
const ownerOf = (v) => v.surfer_email || v.uploader_email;
const canEditV = (v) => v.uploader_email === S.me.email || v.surfer_email === S.me.email;
function filtered(scope = 'me') {
  const f = S.filters, me = S.me.email;
  const who = scope === 'me' ? (o) => o === me : scope === 'friends' ? (o) => o !== me : scope === 'all' ? () => true : (o) => o === scope;
  return (S.videos || []).filter((v) => who(ownerOf(v)) && (!f.spot || v.spot_id === f.spot)
    && (!f.board || (f.board === '_none' ? !v.board_id : v.board_id === f.board)) && (!f.dir || v.wave_dir === f.dir));
}
// frontside/backside según la postura del surfista y hacia dónde fue la ola
function sideOf(v) {
  if (!v.wave_dir || !['regular', 'goofy'].includes(v.surfer_stance)) return null;
  return (v.surfer_stance === 'regular') === (v.wave_dir === 'right') ? 'frontside' : 'backside';
}
const dirLabel = (d) => (d === 'left' ? '← ' + t('dir_left') : d === 'right' ? t('dir_right') + ' →' : '');
// una sesión = mismo día, misma persona, mismo spot y misma tabla
const sessionKey = (v) => [(v.recorded_at || v.created_at).slice(0, 10), ownerOf(v), v.spot_id || '', v.board_id || ''].join('|');
const sortSession = (list) => [...list].sort((a, b) => (b.featured || 0) - (a.featured || 0) || (a.recorded_at || '').localeCompare(b.recorded_at || '') || a.created_at.localeCompare(b.created_at));

async function toggleFeatured(v, after) {
  v.featured = v.featured ? 0 : 1;
  await api('videos/' + v.id, { method: 'PATCH', body: { featured: v.featured } });
  after && after();
}

function filterBar(onChange) {
  const vids = S.videos || [];
  const uniq = (arr) => [...new Map(arr.filter((x) => x[0]).map((x) => [x[0], x[1]])).entries()];
  const spots = uniq(vids.map((v) => [v.spot_id, v.spot_name]));
  const boards = uniq(vids.map((v) => [v.board_id, v.board_name]));
  const sel = (key, label, opts) => h('label', { class: 'fsel' + (S.filters[key] ? ' on' : '') }, h('span', {}, label),
    h('select', { onchange: (e) => { S.filters[key] = e.target.value; onChange(); } }, h('option', { value: '' }, t('all')), opts.map(([v, n]) => h('option', { value: v, selected: S.filters[key] === v }, n))));
  const any = S.filters.spot || S.filters.board || S.filters.dir;
  return h('div', { class: 'filters' },
    sel('spot', t('spot'), spots),
    sel('board', t('board'), [...boards, ['_none', t('no_board')]]),
    sel('dir', t('wave_dir'), [['left', dirLabel('left')], ['right', dirLabel('right')]]),
    any ? h('button', { class: 'link-btn', onclick: () => { S.filters.spot = S.filters.board = S.filters.dir = ''; onChange(); } }, t('clear_filters')) : null);
}

function videoCard(v, num, rerender) {
  const side = sideOf(v);
  const mine = canEditV(v);
  return h('a', { class: 'tile' + (v.featured ? ' featured' : ''), href: `#/v/${v.id}`, 'aria-label': `${t('video_1')} ${num}` },
    loopVideo(v),
    h('span', { class: 'glass num' }, num),
    mine || v.featured ? h('button', { class: 'glass feat-btn' + (v.featured ? ' on' : ''), title: t(v.featured ? 'unfeature' : 'feature'), disabled: !mine,
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); toggleFeatured(v, rerender); } }, '★') : null,
    (v.flags || []).length ? h('div', { class: 'tile-flags' }, flagChips(v.flags)) : null,
    h('div', { class: 'tile-foot' },
      h('div', { class: 'tf-left' },
        v.wave_dir ? h('span', { class: 'glass pill' }, dirLabel(v.wave_dir), side ? h('small', {}, ' · ', t(side)) : null) : null),
      h('div', { class: 'tf-right' },
        v.liked || (mine && v.n_likes) ? h('span', { class: 'glass pill' + (v.liked ? ' liked' : '') }, icon('heart', 14), mine && v.n_likes ? ` ${v.n_likes}` : '') : null,
        v.n_general ? h('span', { class: 'glass pill' }, icon('message', 14), ` ${v.n_general}`) : null)));
}

function sessionPills(c) {
  if (!c || c.swell_height == null) return null;
  return [
    h('span', { class: 'cp' }, icon('waves', 14), `${c.swell_height} m · ${c.swell_period}s ${compass(c.swell_direction)}`),
    c.wind_speed != null ? h('span', { class: 'cp' }, arrow(c.wind_direction), ` ${c.wind_speed} km/h${c.wind_state ? ' · ' + t(WS[c.wind_state]) : ''}`) : null,
    c.tide_height != null ? h('span', { class: 'cp' }, `${t('tide')} ${c.tide_height} m${c.tide_trend ? ' ' + t(c.tide_trend) : ''}`) : null,
  ];
}

function sessionConditions(list) {
  const v0 = list.find((v) => v.conditions && v.conditions.day) || list.find((v) => v.conditions && v.conditions.swell_height != null);
  if (!v0) return null;
  const c = v0.conditions;
  const mine = list.find(canEditV);
  const onSave = mine ? async (next) => {
    await api('videos/' + mine.id, { method: 'PATCH', body: { conditions: next } });
    for (const v of S.videos) if (v.spot_id === mine.spot_id && canEditV(v) && (v.recorded_at || '').slice(0, 10) === (mine.recorded_at || '').slice(0, 10)) v.conditions = next;
  } : null;
  return h('details', { class: 'sess-fc' },
    h('summary', {}, h('span', { class: 'cps' }, sessionPills(c)), h('span', { class: 'fc-more' }, t('fc_see_day'), icon('chevron', 14))),
    forecastTable(c, (v0.recorded_at || '').slice(11, 16), v0.spot_id, onSave ? { onSave } : {}));
}

function sessionBlock(list, rerender) {
  const ordered = sortSession(list);
  const v0 = ordered[0];
  const times = list.map((v) => (v.recorded_at || '').slice(11, 16)).filter(Boolean).sort();
  const owner = ownerOf(v0);
  const profileHref = memberBy(owner) ? `#/u/${encodeURIComponent(owner)}` : null;
  return h('section', { class: 'session', id: 's-' + sessionKey(v0).replace(/[^a-z0-9]/gi, '') },
    h('header', { class: 'session-head' },
      h(profileHref ? 'a' : 'span', { href: profileHref, class: 'sh-who' }, avatar({ name: surferName(v0), avatar_key: v0.surfer_avatar }, 38)),
      h('div', { class: 'grow' },
        h('div', { class: 'sh-title' }, h(profileHref ? 'a' : 'span', { href: profileHref }, surferName(v0))),
        h('div', { class: 'sh-meta' },
          h('span', {}, icon('pin', 14), v0.spot_name || '–'),
          h('span', {}, v0.board_photo ? h('img', { class: 'sh-board', src: media(v0.board_photo), alt: '' }) : icon('board', 14), v0.board_name || t('no_board')),
          times.length ? h('span', {}, icon('clock', 14), times[0] + (times.length > 1 && times.at(-1) !== times[0] ? '–' + times.at(-1) : '')) : null))),
    sessionConditions(list),
    h('div', { class: 'tiles' }, ordered.map((v, i) => videoCard(v, i + 1, rerender))),
    sessionPostits(ordered, rerender));
}

function sessionPostits(ordered, rerender) {
  const all = ordered.flatMap((v, i) => (v.postits || []).map((c) => ({ ...c, num: i + 1 })));
  if (!all.length) return null;
  return h('div', { class: 'collage' }, all.map((c) => {
    const rot = ((c.id.charCodeAt(0) + c.id.charCodeAt(2)) % 7) - 3;
    return h('a', { class: `postit mini ${c.kind}`, style: `--r:${rot * 0.7}deg;background:${postitBg(c.author_email)}`, href: `#/v/${c.video_id}${c.at_seconds != null ? '?t=' + c.at_seconds : ''}` },
      h('span', { class: 'pi-num' }, c.num),
      c.kind === 'rec' ? h('div', { class: 'pi-head' }, avatar(c, 22), h('small', {}, c.author_name)) : null,
      h('p', {}, c.body.length > 140 ? c.body.slice(0, 140) + '…' : c.body),
      h('div', { class: 'pi-foot' }, c.at_seconds != null ? h('span', { class: 'ts' }, '▶ ', fmtSec(c.at_seconds)) : h('span'),
        itemActions(c, { canDelete: c.author_email === S.me.email || canEditV(ordered[c.num - 1]), onDelete: async () => {
          await api('comments/' + c.id, { method: 'DELETE' });
          const v = ordered[c.num - 1]; v.postits = v.postits.filter((x) => x.id !== c.id); if (rerender) rerender();
        } })));
  }));
}

// ================= borrador: línea de tiempo tipo recorrido (#/borrador) =================
function gapLabel(fromDay, toDay) {
  const d = Math.abs(Math.round((Date.parse(toDay) - Date.parse(fromDay)) / 86400000));
  if (d <= 0) return null;
  const L = { es: { day: ['día', 'días'], week: ['semana', 'semanas'], month: ['mes', 'meses'], year: ['año', 'años'], later: '{x} antes', next: 'El día anterior' },
    en: { day: ['day', 'days'], week: ['week', 'weeks'], month: ['month', 'months'], year: ['year', 'years'], later: '{x} earlier', next: 'The day before' },
    pt: { day: ['dia', 'dias'], week: ['semana', 'semanas'], month: ['mês', 'meses'], year: ['ano', 'anos'], later: '{x} antes', next: 'No dia anterior' } }[getLang()] || {};
  if (d === 1) return L.next;
  const [n, u] = d < 14 ? [d, 'day'] : d < 60 ? [Math.round(d / 7), 'week'] : d < 365 ? [Math.round(d / 30), 'month'] : [Math.round(d / 365), 'year'];
  return L.later.replace('{x}', `${n} ${L[u][n === 1 ? 0 : 1]}`);
}
function journeyMedia(ordered, rerender) {
  const shown = ordered.slice(0, 5), extra = ordered.length - shown.length;
  return h('div', { class: 'jr-media n' + Math.min(shown.length, 5) }, shown.map((v, i) => {
    const card = videoCard(v, i + 1, rerender);
    if (extra > 0 && i === shown.length - 1) card.append(h('span', { class: 'jr-more' }, '+' + extra));
    return card;
  }));
}
// rizo de la línea entre sesiones (como el diseño de referencia), alterna recto y con vuelta
function journeyGap(label, loop) {
  const path = loop ? 'M20 0 V40 C20 70, 2 62, 4 50 C6 38, 26 40, 20 72 V120' : 'M20 0 V120';
  return h('div', { class: 'jr-gap' },
    h('span', { class: 'jr-line', html: `<svg viewBox="0 0 40 120" preserveAspectRatio="none" width="40" height="120"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>` }),
    label ? h('span', { class: 'jr-gap-label' }, label) : null);
}
async function viewJourney() {
  const root = $app(); root.replaceChildren(nav('nav_timeline'), h('main', { class: 'wrap' }, h('p', { class: 'muted' }, t('loading'))));
  await loadVideos();
  const render = () => {
    const vids = filtered('me');
    const sessions = new Map();
    for (const v of vids) { const k = sessionKey(v); if (!sessions.has(k)) sessions.set(k, []); sessions.get(k).push(v); }
    const list = [...sessions.values()].map((l) => ({ list: l, ord: sortSession(l), day: (l[0].recorded_at || l[0].created_at).slice(0, 10) }))
      .sort((a, b) => b.day.localeCompare(a.day));
    const me = memberBy(S.me.email) || S.me;
    const rows = [];
    list.forEach((s, i) => {
      const v0 = s.ord[0];
      const times = s.list.map((v) => (v.recorded_at || '').slice(11, 16)).filter(Boolean).sort();
      if (i > 0) rows.push(journeyGap(gapLabel(list[i - 1].day, s.day), i % 2 === 1));
      const info = h('div', { class: 'jr-info' },
        h('span', { class: 'jr-pill' }, fmtDate(s.day + 'T12:00', { day: 'numeric', month: 'short', year: 'numeric' })),
        h('h3', { class: 'jr-title' }, v0.spot_name || '–'),
        h('div', { class: 'jr-meta' },
          h('span', {}, v0.board_photo ? h('img', { class: 'sh-board', src: media(v0.board_photo), alt: '' }) : icon('board', 14), v0.board_name || t('no_board')),
          times.length ? h('span', {}, icon('clock', 14), times[0] + (times.length > 1 && times.at(-1) !== times[0] ? '–' + times.at(-1) : '')) : null,
          h('span', {}, s.list.length, ' ', t(s.list.length === 1 ? 'video_1' : 'videos_n'))),
        sessionConditions(s.list));
      const notes = sessionPostits(s.ord, render);
      rows.push(h('section', { class: 'jr-row ' + (i % 2 ? 'media-left' : 'media-right'), id: 's-' + sessionKey(v0).replace(/[^a-z0-9]/gi, '') },
        h('span', { class: 'jr-dot' }), info, journeyMedia(s.ord, render), notes ? h('div', { class: 'jr-notes' }, notes) : null));
    });
    root.replaceChildren(nav('nav_timeline'), h('main', { class: 'wrap journey' },
      h('header', { class: 'jr-head' },
        h('span', { class: 'logo jr-logo', role: 'img', 'aria-label': 'Meleko' }),
        h('p', { class: 'jr-tag' }, 'wave by wave'),
        h('h1', { class: 'jr-name serif' }, me.name)),
      filterBar(render),
      rows.length ? h('div', { class: 'jr-track' }, h('div', { class: 'jr-lead' }), rows, h('span', { class: 'jr-end' }))
        : h('div', { class: 'empty card' }, t('empty'), ' ', h('a', { href: '#/subir' }, t('nav_upload'), ' →'))));
  };
  render();
  const target = S.scrollTo; S.scrollTo = null;
  if (target) requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

async function viewTimeline(mode = 'me') {
  const navKey = mode === 'friends' ? 'nav_friends' : 'nav_timeline';
  const root = $app(); root.replaceChildren(nav(navKey), h('main', { class: 'wrap' }, h('p', { class: 'muted' }, t('loading'))));
  await loadVideos();
  const panel = mode === 'friends' ? friendsPanel(() => render()) : null;
  const render = () => {
    const scope = mode === 'friends' ? S.friendsScope : 'me';
    const vids = filtered(scope);
    const days = new Map();
    for (const v of vids) {
      const day = (v.recorded_at || v.created_at).slice(0, 10);
      if (!days.has(day)) days.set(day, new Map());
      const sk = sessionKey(v), ss = days.get(day);
      if (!ss.has(sk)) ss.set(sk, []);
      ss.get(sk).push(v);
    }
    const anyInScope = filtered(scope).length || (S.videos || []).some((v) => scope === 'me' ? ownerOf(v) === S.me.email : true);
    root.replaceChildren(nav(navKey), h('main', { class: 'wrap' },
      panel,
      mode === 'friends' ? friendsFilter(render) : null,
      filterBar(render),
      vids.length ? h('div', { class: 'timeline' }, [...days].map(([day, sessions]) => h('section', { class: 'day' },
        h('div', { class: 'dot' }),
        h('h2', { class: 'day-title' }, h('span', { class: 'cap' }, fmtDate(day + 'T12:00', { weekday: 'long', day: 'numeric', month: 'long' })),
          h('span', { class: 'day-year' }, day.slice(0, 4)), sessions.size > 1 ? h('span', { class: 'day-count' }, `${sessions.size} ${t('sessions_n')}`) : null),
        [...sessions.values()].map((list) => sessionBlock(list, render)))))
        : mode === 'friends' ? h('div', { class: 'empty card' }, S.filters.spot || S.filters.board || S.filters.dir ? t('no_match') : t('friends_empty'))
        : h('div', { class: 'empty card' }, anyInScope ? t('no_match') : t('empty'), ' ', anyInScope ? null : h('a', { href: '#/subir' }, t('nav_upload'), ' →'))));
  };
  render();
  const target = S.scrollTo; S.scrollTo = null;
  if (target) requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

// ================= condiciones =================
function tideCurve(c) {
  if (!c?.tide_curve?.length) return null;
  const W = 260, H = 70, P = 6;
  const vals = c.tide_curve.map(([, v]) => v).filter((v) => v != null);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const X = (i) => P + (i / (c.tide_curve.length - 1)) * (W - 2 * P);
  const Y = (v) => H - P - ((v - lo) / Math.max(0.01, hi - lo)) * (H - 2 * P);
  const d = c.tide_curve.map(([, v], i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v ?? lo).toFixed(1)}`).join(' ');
  const [hh, mm] = c.at.slice(11, 16).split(':').map(Number);
  const xi = X((hh + mm / 60) * ((c.tide_curve.length - 1) / 23));
  return h('div', { html: `<svg viewBox="0 0 ${W} ${H}" class="tidecurve"><path d="${d}"/><line x1="${xi}" x2="${xi}" y1="0" y2="${H}"/><circle cx="${xi}" cy="${Y(c.tide_height ?? lo)}" r="4"/></svg>` });
}
function conditionsPanel(c) {
  if (!c || (c.swell_height == null && c.wind_speed == null)) return h('p', { class: 'muted small' }, t('no_conditions'));
  const row = (k, v) => h('div', { class: 'kv' }, h('span', {}, k), h('b', {}, v));
  return h('div', { class: 'cond' },
    row(t('swell'), h('span', {}, `${c.swell_height ?? '–'} m · ${c.swell_period ?? '–'} s `, arrow(c.swell_direction), ` ${compass(c.swell_direction)}`)),
    row(t('waves'), `${c.wave_height ?? '–'} m · ${c.wave_period ?? '–'} s`),
    row(t('wind'), h('span', {}, `${c.wind_speed ?? '–'} km/h (${c.wind_gusts ?? '–'}) `, arrow(c.wind_direction), ` ${compass(c.wind_direction)}`, c.wind_state ? ` · ${t(WS[c.wind_state])}` : '')),
    row(t('tide'), `${c.tide_height ?? '–'} m ${c.tide_trend ? '· ' + t(c.tide_trend) : ''}`),
    c.tide_day_min != null ? h('div', { class: 'muted small' }, `${t('tide_range')}: ${c.tide_day_min} → ${c.tide_day_max} m`) : null,
    tideCurve(c),
    c.sea_temp != null ? row(t('sea_temp'), `${c.sea_temp} °C`) : null,
    h('p', { class: 'muted small' }, c.edited ? t('fc_edited').replace('{s}', c.source_label) + ' ' : '', t('tide_note')));
}
function condLine(c) {
  if (!c || c.swell_height == null) return '';
  return `${t('swell')} ${c.swell_height} m · ${c.swell_period}s ${compass(c.swell_direction)} — ${t('wind')} ${c.wind_speed ?? '–'} km/h ${compass(c.wind_direction)} — ${t('tide')} ${c.tide_height ?? '–'} m ${c.tide_trend ? t(c.tide_trend) : ''}`;
}

// ================= tablas: ficha técnica =================
const CONSTRUCTIONS = ['PU', 'Epoxy (EPS)', 'PE', 'Soft top', 'Carbono', 'Madera'];
function boardSpecs(b) {
  const dims = [b.length, b.width, b.thickness].filter(Boolean).join(' × ');
  return [dims, b.volume ? `${b.volume} L` : null, b.construction].filter(Boolean).join(' · ');
}
function boardForm(init = {}, onSave, onCancel) {
  const v = { brand: init.brand || '', model: init.model || '', length: init.length || '', width: init.width || '', thickness: init.thickness || '', volume: init.volume ?? '', construction: init.construction || '', details: init.details || '', name: init.name || '' };
  const inp = (k, ph, type = 'text', extra = {}) => h('label', { class: 'field' }, h('span', {}, t('b_' + k)), h('input', { type, value: v[k], placeholder: ph, oninput: (e) => (v[k] = e.target.value), ...extra }));
  const consList = h('datalist', { id: 'cons-list' }, CONSTRUCTIONS.map((c) => h('option', { value: c })));
  const msg = h('p', { class: 'small err' });
  return h('form', { class: 'board-form', onsubmit: async (e) => {
    e.preventDefault();
    if (![v.name, v.brand, v.model, v.length].some((x) => String(x).trim())) { msg.textContent = t('b_need_one'); return; }
    if (!init.id) v.name = ''; // en tablas nuevas el nombre se arma con marca, modelo y largo
    await onSave(v);
  } },
    h('div', { class: 'bf-grid' },
      inp('brand', 'Pyzel'), inp('model', 'Ghost'),
      inp('length', `5'10"`), inp('width', '19 1/4"'), inp('thickness', '2 3/8"'),
      inp('volume', '30', 'number', { step: 0.1, min: 0 }),
      h('label', { class: 'field' }, h('span', {}, t('b_construction')), h('input', { type: 'text', list: 'cons-list', value: v.construction, placeholder: 'PU, Epoxy…', oninput: (e) => (v.construction = e.target.value) }), consList),
      init.id ? inp('name', '') : null),
    inp('details', t('b_details_ph')),
    msg,
    h('div', { class: 'actions' }, h('button', { class: 'btn small' }, t('save')), onCancel ? h('button', { type: 'button', class: 'link-btn', onclick: onCancel }, t('cancel')) : null));
}

// ================= selectores: pico y tabla =================
function spotPicker(value, onChange) {
  const box = h('div', { class: 'picker' });
  let adding = false;
  const draw = () => {
    const favs = S.spots.filter((s) => S.favSpots.has(s.id));
    const others = S.spots.filter((s) => !S.favSpots.has(s.id));
    const name = h('input', { type: 'text', placeholder: t('spot_name') });
    const coords = h('input', { type: 'text', placeholder: t('spot_coords') });
    const shown = favs.length ? favs : S.spots.slice(0, 4);
    if (value && !shown.some((s) => s.id === value)) { const cur = S.spots.find((s) => s.id === value); if (cur) shown.push(cur); }
    box.replaceChildren(
      h('div', { class: 'chips' },
        shown.map((s) => h('button', { type: 'button', class: 'chip' + (value === s.id ? ' on' : ''), onclick: () => { value = s.id; onChange(value); draw(); } }, S.favSpots.has(s.id) ? h('span', { class: 'fav' }, '★') : null, s.name)),
        others.length ? h('select', { class: 'chip-select', onchange: (e) => { if (e.target.value) { value = e.target.value; onChange(value); draw(); } } },
          h('option', { value: '' }, t('more_spots')), others.map((s) => h('option', { value: s.id }, s.name))) : null,
        h('button', { type: 'button', class: 'chip add', onclick: () => { adding = !adding; draw(); } }, '+ ', t('new_spot'))),
      adding ? h('div', { class: 'inline-add' }, name, coords, h('button', { type: 'button', class: 'btn small', onclick: async () => {
        if (!name.value.trim()) return;
        const [lat, lon] = coords.value.split(',').map((x) => parseFloat(x));
        const s = await api('spots', { method: 'POST', body: { name: name.value, lat, lon } });
        S.spots.push(s); S.favSpots.add(s.id); value = s.id; adding = false; onChange(value); draw();
      } }, t('add')), h('small', { class: 'muted' }, t('spot_coords_help'))) : null);
  };
  draw();
  return box;
}

function boardPicker(getOwner, value, onChange) {
  const box = h('div', { class: 'picker' });
  let adding = false;
  const draw = () => {
    const mine = S.boards.filter((b) => b.owner_email === getOwner());
    if (value && !mine.some((b) => b.id === value)) { value = ''; onChange(null); }
    box.replaceChildren(
      h('div', { class: 'chips' },
        h('button', { type: 'button', class: 'chip' + (!value ? ' on' : ''), onclick: () => { value = ''; onChange(null); draw(); } }, t('no_board')),
        mine.map((b) => h('button', { type: 'button', class: 'chip board-chip' + (value === b.id ? ' on' : ''), title: boardSpecs(b), onclick: () => { value = b.id; onChange(b.id); draw(); } },
          b.photo_key ? h('img', { src: media(b.photo_key), alt: '' }) : null, b.name)),
        h('button', { type: 'button', class: 'chip add', onclick: () => { adding = !adding; draw(); } }, '+ ', t('new_board'))),
      adding ? h('div', { class: 'card inset' }, boardForm({}, async (vals) => {
        const b = await api('boards', { method: 'POST', body: { ...vals, owner_email: getOwner() } });
        S.boards.push(b); value = b.id; adding = false; onChange(b.id); draw();
      }, () => { adding = false; draw(); })) : null);
  };
  box.redraw = draw;
  draw();
  return box;
}
function defaultSpot() {
  const last = store.get('sc_last_spot', null);
  if (last && S.spots.some((s) => s.id === last)) return last;
  return [...S.favSpots][0] || S.spots[0]?.id || null;
}

// ================= forecast del día (tabla tipo surf forecast, editable) =================
const WS = { onshore: 'ws_on', 'cross-on': 'ws_crosson', cross: 'ws_cross', 'cross-off': 'ws_crossoff', offshore: 'ws_off' };
const COMPASS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const windBg = (k) => (k == null ? 'transparent' : k < 10 ? '#cfeed6' : k < 20 ? '#e8f2b0' : k < 30 ? '#f7dc95' : k < 40 ? '#f4b385' : '#ec8f80');
const waveBg = (m) => (m == null ? 'transparent' : `rgba(42,127,140,${Math.min(0.85, 0.12 + m * 0.32).toFixed(2)})`);
const isPipa = (spotId) => { const s = S.spots.find((x) => x.id === spotId); return s && Math.abs(s.lat + 6.22) < 0.15 && Math.abs(s.lon + 35.04) < 0.15; };
const f1 = (v) => (v != null ? Number(v).toFixed(1) : '–');

// recalcula el resumen de la hora de la sesión a partir de la franja editada
function applySlot(c, atTime) {
  if (!c?.day?.length || !atTime) return c;
  const d = c.day[Math.min(c.day.length - 1, Math.floor(parseInt(atTime.slice(0, 2), 10) / 3))];
  return { ...c, wave_height: d.wave, swell_height: d.swell, swell_period: d.period, swell_direction: d.swell_dir, wind_speed: d.wind, wind_gusts: d.gust ?? c.wind_gusts, wind_direction: d.wind_dir, wind_state: d.wind_state };
}

function forecastTable(c, atTime, spotId, opts = {}) {
  const box = h('div', { class: 'fc' });
  let editing = false;
  const draw = () => {
    if (!c?.day?.length) { box.replaceChildren(h('p', { class: 'muted small' }, t('no_conditions'))); return; }
    const hh = atTime ? parseInt(atTime.slice(0, 2), 10) + parseInt(atTime.slice(3, 5), 10) / 60 : null;
    const hi = hh == null ? -1 : Math.min(7, Math.floor(hh / 3)); // franja de 3 h que contiene la hora
    const draft = editing ? c.day.map((d) => ({ ...d })) : null;
    const srcIn = h('input', { type: 'text', value: c.edited ? c.source_label : 'Surf-Forecast', class: 'fc-src-in' });
    const td = (i, ...k) => h('td', { class: i === hi ? 'now' : '' }, ...k);
    const numIn = (i, k, step) => h('input', { type: 'number', step, min: 0, value: draft[i][k] ?? '', class: 'fc-in', oninput: (e) => (draft[i][k] = e.target.value === '' ? null : Number(e.target.value)) });
    const dirIn = (i, k) => h('select', { class: 'fc-in', onchange: (e) => (draft[i][k] = e.target.value === '' ? null : Number(e.target.value)) },
      h('option', { value: '' }, '–'), COMPASS16.map((n, j) => h('option', { value: j * 22.5, selected: draft[i][k] != null && Math.round(((draft[i][k] % 360) / 22.5)) % 16 === j }, n)));
    const stateIn = (i) => h('select', { class: 'fc-in', onchange: (e) => (draft[i].wind_state = e.target.value || null) },
      h('option', { value: '' }, '–'), Object.keys(WS).map((k) => h('option', { value: k, selected: draft[i].wind_state === k }, t(WS[k]))));
    const curve = c.tide_curve?.length ? (() => {
      const vals = c.tide_curve.map(([, v]) => v).filter((v) => v != null);
      const lo = Math.min(...vals), hi2 = Math.max(...vals), W = 800, H = 46;
      const d = c.tide_curve.map(([, v], i) => `${i ? 'L' : 'M'}${((i + 0.5) / 24 * W).toFixed(1)},${(H - 4 - ((v ?? lo) - lo) / Math.max(0.01, hi2 - lo) * (H - 8)).toFixed(1)}`).join(' ');
      const x = hh == null ? null : ((hh + 0.5) / 24) * W;
      return h('div', { html: `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="fc-tide"><path d="${d} L${W},${H} L0,${H} Z" class="area"/><path d="${d}" class="line"/>${x != null ? `<line x1="${x}" x2="${x}" y1="0" y2="${H}"/>` : ''}</svg>` });
    })() : null;
    box.replaceChildren(
      h('div', { class: 'fc-scroll' }, h('table', { class: 'fc-table' + (editing ? ' editing' : '') },
        h('thead', {}, h('tr', {}, h('th', {}, ''), c.day.map((d, i) => h('th', { class: i === hi ? 'now' : '' }, `${String(d.h).padStart(2, '0')}h`)))),
        h('tbody', {},
          h('tr', {}, h('th', {}, t('waves'), h('small', {}, 'm')), c.day.map((d, i) => td(i, editing ? numIn(i, 'wave', 0.1)
            : h('span', { class: 'cell', style: `background:${waveBg(d.wave)};color:${d.wave > 1.2 ? '#fff' : 'inherit'}` }, f1(d.wave))))),
          h('tr', {}, h('th', {}, t('swell'), h('small', {}, 'm · s')), c.day.map((d, i) => td(i, editing ? h('div', { class: 'stack' }, numIn(i, 'swell', 0.1), numIn(i, 'period', 1), dirIn(i, 'swell_dir'))
            : h('div', { class: 'stack' }, arrow(d.swell_dir), h('b', {}, f1(d.swell)), h('small', {}, d.period != null ? d.period + 's' : ''))))),
          h('tr', {}, h('th', {}, t('wind'), h('small', {}, 'km/h')), c.day.map((d, i) => td(i, editing ? h('div', { class: 'stack' }, numIn(i, 'wind', 1), dirIn(i, 'wind_dir'))
            : h('span', { class: 'cell', style: `background:${windBg(d.wind)}` }, arrow(d.wind_dir), ' ', d.wind ?? '–')))),
          h('tr', {}, h('th', {}, t('wind_state')), c.day.map((d, i) => td(i, editing ? stateIn(i) : h('small', { class: 'ws ws-' + (d.wind_state || '') }, d.wind_state ? t(WS[d.wind_state]) : '–')))),
          h('tr', {}, h('th', {}, t('tide'), h('small', {}, 'm')), h('td', { colspan: 8, class: 'tide-cell' }, curve))))),
      editing
        ? h('div', { class: 'fc-edit-bar' }, h('label', { class: 'small' }, t('fc_source_label'), ' ', srcIn),
            h('button', { class: 'btn small', onclick: async () => {
              const next = applySlot({ ...c, day: draft, edited: true, source_label: srcIn.value.trim() || 'Usuario' }, atTime);
              await opts.onSave(next); c = next; editing = false; draw();
            } }, t('save')),
            h('button', { class: 'link-btn', onclick: () => { editing = false; draw(); } }, t('cancel')))
        : h('p', { class: 'fc-source' },
            c.edited ? h('span', { class: 'edited-badge' }, t('fc_edited').replace('{s}', c.source_label)) : t('fc_source'), ' ',
            isPipa(spotId) ? h('a', { href: 'https://www.surf-forecast.com/breaks/Praia-de-Pipa/forecasts/latest', target: '_blank', rel: 'noopener' }, t('fc_compare'), ' ↗') : null,
            opts.onSave ? h('button', { class: 'link-btn fc-edit-btn', onclick: () => { editing = true; draw(); } }, '✎ ', t('fc_edit')) : null));
  };
  draw();
  return box;
}

// ================= selector del loop: inicio y fin =================
const fmtSecD = (x) => `${Math.floor(x / 60)}:${(x % 60).toFixed(1).padStart(4, '0')}`;
const LOOP_MIN = 1, LOOP_MAX = 10;
// Dos manillas sobre la línea del video. Al moverlas, el reproductor salta a ese punto;
// "Probar" reproduce el tramo en bucle.
function loopRange(player, sel, onChange) {
  const box = h('div', { class: 'loop-range' });
  let dur = player.duration || 0, testing = false;
  const a = h('input', { type: 'range', min: 0, step: 0.1, 'aria-label': t('loop_start') });
  const b = h('input', { type: 'range', min: 0, step: 0.1, 'aria-label': t('loop_end') });
  const fill = h('div', { class: 'lr-fill' });
  const label = h('span', { class: 'lr-label' });
  const testBtn = h('button', { type: 'button', class: 'chip lr-test' });
  const clamp = (moved) => {
    let s = Math.max(0, Math.min(sel.start, dur - LOOP_MIN)), e = Math.max(sel.end, s + LOOP_MIN);
    if (e - s > LOOP_MAX) { if (moved === 'start') e = s + LOOP_MAX; else s = e - LOOP_MAX; }
    e = Math.min(e, dur); if (e - s < LOOP_MIN) s = Math.max(0, e - LOOP_MIN);
    sel.start = Math.round(s * 10) / 10; sel.end = Math.round(e * 10) / 10;
  };
  const paint = () => {
    a.max = b.max = dur; a.value = sel.start; b.value = sel.end;
    const p = (x) => (dur ? (x / dur) * 100 : 0);
    fill.style.left = p(sel.start) + '%'; fill.style.width = p(sel.end - sel.start) + '%';
    label.textContent = `${fmtSecD(sel.start)} → ${fmtSecD(sel.end)} · ${(sel.end - sel.start).toFixed(1)} s`;
    testBtn.textContent = testing ? '■ ' + t('loop_stop') : '▶ ' + t('loop_test');
  };
  const move = (which) => (e) => {
    sel[which] = Number(e.target.value); clamp(which); paint();
    testing = false; player.pause(); player.currentTime = sel[which];
    onChange && onChange(sel);
  };
  a.oninput = move('start'); b.oninput = move('end');
  player.addEventListener('timeupdate', () => { if (testing && player.currentTime >= sel.end) player.currentTime = sel.start; });
  testBtn.onclick = () => { testing = !testing; if (testing) { player.currentTime = sel.start; player.play(); } else player.pause(); paint(); };
  const init = () => { dur = player.duration || dur; if (!dur) return; clamp('start'); paint(); };
  if (player.readyState >= 1) init(); else player.addEventListener('loadedmetadata', init, { once: true });
  box.append(h('div', { class: 'lr-track' }, h('div', { class: 'lr-rail' }), fill, a, b), h('div', { class: 'lr-foot' }, h('span', { class: 'small muted' }, t('loop_label')), label, testBtn));
  box.refresh = () => { clamp('start'); paint(); };
  paint();
  return box;
}

// ================= selector izquierda / derecha =================
function dirInput(value, onChange) {
  const box = h('div', { class: 'seg' });
  const draw = () => box.replaceChildren(['left', 'right'].map((d) => h('button', { type: 'button', class: value === d ? 'on' : '',
    onclick: () => { value = value === d ? null : d; onChange(value); draw(); } }, dirLabel(d))));
  draw();
  return box;
}

// ================= subir: una sesión = un día =================
function viewUpload() {
  const root = $app();
  const shared = { surfer_email: S.me.email, surfer_name: '', spot_id: defaultSpot(), board_id: store.get('sc_last_board', null), date: '', time: '', conditions: null };
  const items = [];
  const list = h('div', { class: 'queue' });
  const status = h('div', { class: 'status muted' });
  const uploadBtn = h('button', { class: 'btn big', disabled: true }, t('up_save'));
  const fcBox = h('div', { class: 'session-fc' });
  const dateWarn = h('p', { class: 'small date-warn', hidden: true });
  let busy = false, userSetDate = false;

  const dateIn = h('input', { type: 'date', max: localIso(new Date()).slice(0, 10), onchange: (e) => { shared.date = e.target.value; userSetDate = true; changed(); } });
  const timeIn = h('input', { type: 'time', step: 900, onchange: (e) => { shared.time = e.target.value; changed(); } });
  const otherName = h('input', { type: 'text', placeholder: t('up_other_name'), hidden: true, oninput: (e) => (shared.surfer_name = e.target.value) });
  const boardBox = boardPicker(() => shared.surfer_email || S.me.email, shared.board_id, (id) => { shared.board_id = id; });
  const surferSel = h('select', { onchange: (e) => { shared.surfer_email = e.target.value; otherName.hidden = !!shared.surfer_email; boardBox.redraw(); } },
    S.members.map((m) => h('option', { value: m.email, selected: m.email === S.me.email }, m.email === S.me.email ? `${m.name} (${t('me')})` : m.name)),
    h('option', { value: '' }, t('up_other_surfer')));
  const spotBox = spotPicker(shared.spot_id, (id) => { shared.spot_id = id; changed(); });

  // hora de cada video: la del archivo si es confiable y del mismo día; si no, la de la sesión
  const videoTime = (it) => (it.fileTime && it.fileDate === shared.date ? it.fileTime : shared.time || '');
  const recordedAt = (it) => (shared.date && videoTime(it) ? `${shared.date}T${videoTime(it)}` : null);

  let fcKey = '';
  async function changed() {
    items.forEach((it) => it.draw());
    refreshBtn();
    const at = shared.date && shared.time ? `${shared.date}T${shared.time}` : null;
    if (!at || !shared.spot_id) { fcBox.replaceChildren(h('p', { class: 'muted small' }, t('fc_need_date'))); return; }
    const key = shared.spot_id + at; if (key === fcKey) return; fcKey = key;
    fcBox.replaceChildren(h('p', { class: 'muted small' }, h('span', { class: 'spinner' }), ' ', t('fc_loading')));
    shared.conditions = null;
    try {
      const c = await api(`conditions?spot=${shared.spot_id}&at=${at}`);
      if (fcKey === key) fcBox.replaceChildren(h('h3', {}, t('fc_title')), forecastTable(c, shared.time, shared.spot_id, { onSave: (next) => { shared.conditions = next; } }));
    }
    catch { fcBox.replaceChildren(h('p', { class: 'muted small' }, '–')); }
  }

  // propone el día y la hora de la sesión a partir de los archivos confiables
  function suggestSession() {
    const reliable = items.filter((i) => i.fileDate);
    const days = [...new Set(reliable.map((i) => i.fileDate))];
    if (!userSetDate && days.length) {
      shared.date = days.sort()[0]; dateIn.value = shared.date;
      const first = reliable.filter((i) => i.fileDate === shared.date).map((i) => i.fileTime).sort()[0];
      if (first && !shared.time) { shared.time = first; timeIn.value = first; }
    }
    const unreliable = items.filter((i) => i.dateChecked && !i.fileDate);
    dateWarn.hidden = !(days.length > 1 || unreliable.length);
    dateWarn.textContent = days.length > 1 ? t('date_multi_days') : unreliable.length ? t('date_no_meta') : '';
    changed();
  }

  const refreshBtn = () => {
    const pending = items.filter((i) => i.status === 'ready' || i.status === 'error');
    const missing = !shared.date || !shared.time;
    uploadBtn.disabled = busy || !pending.length || items.some((i) => i.status === 'analyzing') || missing;
    uploadBtn.textContent = missing && items.length ? t('up_need_date') : pending.length > 1 ? t('up_save_n').replace('{n}', pending.length) : t('up_save');
    uploadBtn.hidden = !items.length;
  };

  function card(it) {
    const el = h('article', { class: 'qcard card' });
    const player = h('video', { class: 'qplayer', src: it.url, controls: true, playsInline: true, preload: 'metadata' });
    player.muted = true;
    it.player = player;
    const noteBox = h('textarea', { rows: 2, placeholder: t('note_placeholder'), hidden: true, oninput: (e) => (it.note = e.target.value) });
    let noteOpen = false;
    const removeBtn = h('button', { class: 'icon-btn', title: t('remove'), onclick: () => { items.splice(items.indexOf(it), 1); el.remove(); URL.revokeObjectURL(it.url); suggestSession(); } }, '✕');
    const timeLine = h('p', { class: 'small qtime' });
    const dynamic = h('div', { class: 'qdyn' });
    it.draw = () => {
      if (!it.dateChecked) timeLine.replaceChildren(h('span', { class: 'spinner' }), ' ', t('reading_date'));
      else {
        const tm = videoTime(it);
        const src = it.fileTime && it.fileDate === shared.date ? t('time_from_file') : t('time_from_session');
        timeLine.replaceChildren(h('b', {}, tm || '–:–'), ' ', h('span', { class: 'muted' }, src),
          it.fileDate && shared.date && it.fileDate !== shared.date ? h('span', { class: 'err' }, ' · ', t('date_other_day').replace('{d}', fmtDate(it.fileDate + 'T12:00', { dateStyle: 'medium' }))) : null);
      }
      dynamic.replaceChildren(
        it.status === 'analyzing' ? h('p', { class: 'small muted' }, h('span', { class: 'spinner' }), ' ', it.progressText || t('up_analyzing')) : h('div', { class: 'qflags' }, flagChips(it.flags)),
        h('div', { class: 'qactions' },
          h('button', { type: 'button', class: 'link-btn', onclick: () => { noteOpen = !noteOpen; noteBox.hidden = !noteOpen; it.draw(); if (noteOpen) noteBox.focus(); } }, noteOpen ? t('hide_note') : '+ ' + t('add_note')),
),
        it.status === 'uploading' ? h('div', { class: 'up-prog' }, h('progress', { max: 1, value: it.progress || 0 }),
          h('span', { class: 'small muted' }, it.step || '', it.progress ? ` · ${Math.round(it.progress * 100)}%` : '', it.speed ? ` · ${it.speed.toFixed(1)} MB/s` : '', it.eta != null && it.eta > 1 ? ` · ${t('eta').replace('{s}', fmtSec(it.eta))}` : '')) : null,
        it.status === 'done' ? h('p', { class: 'ok small' }, '✓ ', t('up_done_one')) : null,
        it.status === 'error' ? h('p', { class: 'err small' }, t('up_error'), ': ', it.error) : null);
      removeBtn.hidden = it.status === 'uploading' || it.status === 'done';
    };
    it.range = loopRange(player, it.loop, () => { clearTimeout(it.pvTimer); it.pvTimer = setTimeout(() => it.status === 'ready' && preparePreview(it), 800); });
    el.append(h('div', { class: 'qmedia' }, player, it.range), h('div', { class: 'qbody' },
      h('div', { class: 'qhead' }, h('strong', { class: 'fname', title: it.file.name }, it.file.name), removeBtn),
      timeLine,
      h('div', { class: 'rate-row' },
        h('div', { class: 'field' }, h('span', {}, t('rating_wave')), starInput(it.wave_rating, (n) => (it.wave_rating = n))),
        h('div', { class: 'field' }, h('span', {}, t('rating_surf')), starInput(it.surf_rating, (n) => (it.surf_rating = n)))),
      h('div', { class: 'rate-row' },
        h('div', { class: 'field' }, h('span', {}, t('wave_dir')), dirInput(it.wave_dir, (d) => (it.wave_dir = d))),
        h('div', { class: 'field' }, h('span', {}, t('feature')), (() => { const b = h('button', { type: 'button', class: 'feat-toggle', onclick: () => { it.featured = !it.featured; b.classList.toggle('on', it.featured); } }, '★ ', t('feature_short')); return b; })())),
      dynamic, noteBox));
    it.draw();
    return el;
  }

  // 1) fecha de todos los archivos de inmediato; 2) detección del surfista de a uno
  let analyzing = Promise.resolve();
  function addFiles(files) {
    const added = [];
    for (const file of files) {
      if (!file.type.startsWith('video/') && !/\.(mp4|mov|m4v|webm)$/i.test(file.name)) continue;
      const it = { file, url: URL.createObjectURL(file), status: 'analyzing', wave_rating: null, surf_rating: null, note: '', flags: [], loop: { start: 0, end: 4 } };
      items.push(it); added.push(it);
      list.append(card(it));
    }
    refreshBtn();
    Promise.all(added.map(async (it) => {
      const d = await detectRecordedAt(it.file).catch(() => null);
      // solo se confía en la fecha del propio archivo o de nombres de cámara/celular; WhatsApp y "modificado" no sirven
      if (d && (d.source === 'meta' || d.source === 'name')) { const iso = localIso(d.date); it.fileDate = iso.slice(0, 10); it.fileTime = iso.slice(11, 16); }
      it.dateChecked = true; it.draw();
    })).then(suggestSession);
    for (const it of added) analyzing = analyzing.then(() => analyze(it));
  }
  async function analyze(it) {
    if (!items.includes(it)) return;
    try {
      const v = await loadVideo(it.url);
      it.meta = { duration: v.duration, width: v.videoWidth, height: v.videoHeight, size_bytes: it.file.size };
      const a = await detectSubject(v, (p) => { it.progressText = `${t('up_detect')} ${Math.round(p * 100)}%`; it.draw(); });
      it.ratio = a.ratio;
      it.loop.start = Math.max(0, a.bestTime - 1.5); it.loop.end = it.loop.start + 4;
      if (it.range) it.range.refresh();
      it.flags = computeFlags(a, { width: it.meta.width, height: it.meta.height, size: it.file.size, duration: it.meta.duration });
      v.removeAttribute('src'); v.load();
    } catch (e) { console.warn(e); }
    if (it.player) it.player.currentTime = it.loop.start;
    it.status = 'ready'; it.draw(); refreshBtn();
    preparePreview(it);
  }
  // el clip se prepara en segundo plano mientras completas los datos; si mueves el tramo, se rehace
  function preparePreview(it) {
    const key = `${it.loop.start}-${it.loop.end}`;
    if (it.pvKey === key && it.pvPromise) return it.pvPromise;
    it.pvKey = key;
    const p = (async () => { await (window.__pvQueue || Promise.resolve()); return makePreview(it.url, it.loop.start, it.loop.end - it.loop.start); })();
    window.__pvQueue = p.catch(() => {});
    it.pvPromise = p;
    p.catch(() => {});
    return p;
  }

  async function uploadOne(it) {
    it.status = 'uploading'; it.progress = 0; it.draw();
    const ext = (it.file.name.split('.').pop() || 'mp4').toLowerCase();
    const body = { surfer_email: shared.surfer_email || null, surfer_name: shared.surfer_email ? null : shared.surfer_name, spot_id: shared.spot_id, board_id: shared.board_id || null,
      recorded_at: recordedAt(it), conditions: shared.conditions ? applySlot(shared.conditions, videoTime(it)) : undefined, wave_rating: it.wave_rating, surf_rating: it.surf_rating, wave_dir: it.wave_dir || null, featured: it.featured ? 1 : 0, note: it.note,
      ...(it.meta || {}), subject_ratio: it.ratio ?? null, flags: it.flags, highlight_at: it.loop.start, loop_end: it.loop.end };
    const res = await fetch('/api/videos', { method: 'POST', headers: { 'content-type': 'application/json', 'x-ext': ext }, body: JSON.stringify(body) });
    const { id, keys, error } = await res.json(); if (!id) throw new Error(error || res.status);
    it.step = t('step_clip'); it.draw();
    const pv = await preparePreview(it);
    const previewKey = `videos/${id}/preview.${pv.ext}`;
    await api(`upload/put?key=${encodeURIComponent(previewKey)}`, { method: 'PUT', raw: pv.preview });
    await api(`upload/put?key=${encodeURIComponent(keys.poster)}`, { method: 'PUT', raw: pv.poster });
    it.step = t('step_upload'); it.t0 = Date.now();
    await uploadMultipart(api, keys.original, it.file, (p) => {
      it.progress = p;
      const secs = (Date.now() - it.t0) / 1000, mb = (p * it.file.size) / 1e6;
      it.speed = secs > 1 ? mb / secs : null;
      it.eta = it.speed ? ((it.file.size / 1e6) - mb) / it.speed : null;
      it.draw(); overall();
    });
    await api('videos/' + id, { method: 'PATCH', body: { status: 'ready', original_key: keys.original, preview_key: previewKey, poster_key: keys.poster } });
    it.status = 'done'; it.draw();
  }

  const overall = () => {
    const todo = items.filter((i) => i.status !== 'ready');
    const tot = items.reduce((a, i) => a + i.file.size, 0);
    const done = items.reduce((a, i) => a + (i.status === 'done' ? i.file.size : i.status === 'uploading' ? (i.progress || 0) * i.file.size : 0), 0);
    const sp = items.find((i) => i.status === 'uploading')?.speed;
    status.textContent = `${t('up_uploading')} ${(done / 1e6).toFixed(0)} / ${(tot / 1e6).toFixed(0)} MB` + (sp ? ` · ${t('eta').replace('{s}', fmtSec((tot - done) / 1e6 / sp))}` : '') + ` · ${t('keep_tab')}`;
    return todo;
  };
  uploadBtn.onclick = async () => {
    busy = true; refreshBtn();
    let lock = null; try { lock = await navigator.wakeLock?.request('screen'); } catch {}
    store.set('sc_last_spot', shared.spot_id); store.set('sc_last_board', shared.board_id);
    const todo = items.filter((i) => i.status === 'ready' || i.status === 'error');
    for (const [k, it] of todo.entries()) {
      overall();
      try { await uploadOne(it); } catch (e) { console.error(e); it.status = 'error'; it.error = e.message; it.draw(); }
    }
    busy = false; S.videos = null;
    try { await lock?.release(); } catch {}
    const allDone = items.every((i) => i.status === 'done');
    status.textContent = allDone ? t('up_done') : '';
    refreshBtn();
    if (allDone) setTimeout(() => (location.hash = '#/'), 900);
  };

  const fileIn = h('input', { type: 'file', accept: 'video/*,.mov,.mp4', multiple: true, hidden: true, onchange: (e) => { addFiles(e.target.files); e.target.value = ''; } });
  const drop = h('div', { class: 'drop', tabindex: 0, role: 'button', onclick: () => fileIn.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') fileIn.click(); } },
    h('div', { class: 'drop-icon' }, '⇪'), h('strong', {}, t('drop_title')), h('span', { class: 'muted small' }, t('drop_help')), fileIn);
  root.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  root.ondragleave = (e) => { if (!e.relatedTarget || !root.contains(e.relatedTarget)) drop.classList.remove('over'); };
  root.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); };

  refreshBtn(); changed();
  root.replaceChildren(nav('nav_upload'), h('main', { class: 'wrap' },
    h('h1', {}, t('up_title')),
    h('section', { class: 'card shared' },
      h('h3', { class: 'step' }, h('span', { class: 'num' }, '1'), t('session_title')),
      h('div', { class: 'session-row' },
        h('label', { class: 'field' }, h('span', {}, t('session_day')), dateIn),
        h('label', { class: 'field' }, h('span', {}, t('session_time')), timeIn),
        h('label', { class: 'field' }, h('span', {}, t('surfer')), surferSel, otherName)),
      dateWarn,
      h('div', { class: 'field' }, h('span', {}, t('spot')), spotBox),
      h('div', { class: 'field' }, h('span', {}, t('board')), boardBox),
      fcBox),
    h('h3', { class: 'step' }, h('span', { class: 'num' }, '2'), t('videos_step')),
    drop, list, status, uploadBtn));
}

// ================= detalle =================
let seekPlayer = () => {};
const TRASH = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
// botones editar / eliminar para notas, recomendaciones y comentarios
function itemActions(c, { canEdit, canDelete, onEdit, onDelete }) {
  if (!canEdit && !canDelete) return null;
  return h('span', { class: 'item-actions' },
    canEdit ? h('button', { class: 'icon-btn', title: t('edit'), 'aria-label': t('edit'), html: PENCIL, onclick: (e) => { e.preventDefault(); e.stopPropagation(); onEdit(); } }) : null,
    canDelete ? h('button', { class: 'icon-btn del', title: t('delete'), 'aria-label': t('delete'), html: TRASH, onclick: (e) => { e.preventDefault(); e.stopPropagation(); if (confirm(t(c.kind === 'general' ? 'confirm_del_comment' : 'confirm_del_note'))) onDelete(); } }) : null);
}
// edición en el lugar: reemplaza el texto por un cuadro con Guardar/Cancelar
function inlineEdit(pEl, c, onSaved) {
  const ta = h('textarea', { rows: 3, value: c.body });
  const box = h('div', { class: 'inline-edit' }, ta, h('div', { class: 'pi-foot' },
    h('button', { class: 'link-btn', onclick: () => box.replaceWith(pEl) }, t('cancel')),
    h('button', { class: 'btn small', onclick: async () => {
      const body = ta.value.trim(); if (!body) return;
      await api('comments/' + c.id, { method: 'PATCH', body: { body } }); c.body = body; pEl.textContent = body; box.replaceWith(pEl); onSaved && onSaved();
    } }, t('save'))));
  pEl.replaceWith(box); ta.focus();
}
// post-its: amarillo los míos, un color fijo por cada amigo
const PI_COLORS = ['#cdeefd', '#d6f2e4', '#ffd6e0', '#e3d9ff', '#ffdcc2', '#d4f0ee', '#f0e0c8', '#e9f5c4'];
function postitBg(email) {
  if (!email || email === S.me.email) return '#fff3a6';
  let hsh = 0; for (const ch of email) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
  return PI_COLORS[hsh % PI_COLORS.length];
}
function postit(c, canDelete, onDelete) {
  const rot = ((c.id.charCodeAt(0) + c.id.charCodeAt(1)) % 5) - 2;
  const p = h('p', {}, c.body);
  return h('div', { class: `postit ${c.kind}`, style: `--r:${rot * 0.6}deg;background:${postitBg(c.author_email)}` },
    c.kind === 'rec' ? h('div', { class: 'pi-head' }, avatar(c, 26), h('div', {}, h('strong', {}, c.author_name), h('small', {}, t('recommendation')))) : null,
    p,
    h('div', { class: 'pi-foot' },
      c.at_seconds != null ? h('button', { class: 'ts', onclick: () => seekPlayer(c.at_seconds) }, '▶ ', fmtSec(c.at_seconds)) : h('span'),
      itemActions(c, { canEdit: c.author_email === S.me.email, canDelete, onEdit: () => inlineEdit(p, c), onDelete })));
}

async function viewDetail(id, startAt = null) {
  const root = $app(); root.replaceChildren(nav(''), h('main', { class: 'wrap' }, h('p', { class: 'muted' }, t('loading'))));
  let v;
  try { v = await api('videos/' + id); }
  catch (e) { root.replaceChildren(nav(''), h('main', { class: 'wrap' }, h('div', { class: 'card' }, e.status === 403 ? t('no_access') : t('not_found')))); return; }
  const player = h('video', { class: 'player', controls: true, playsInline: true, preload: 'metadata', poster: media(v.poster_key), src: media(v.original_key) });
  player.muted = true; player.defaultMuted = true; player.setAttribute('muted', ''); // sin sonido por defecto; se activa desde el control del video
  if (startAt != null) player.addEventListener('loadedmetadata', () => { player.currentTime = startAt; }, { once: true });
  // cámara lenta y avance cuadro a cuadro
  const speeds = [0.25, 0.5, 1];
  const speedBar = h('div', { class: 'speed-bar' });
  const drawSpeed = () => speedBar.replaceChildren(h('span', { class: 'small muted' }, t('speed')),
    speeds.map((r) => h('button', { class: 'chip' + (player.playbackRate === r ? ' on' : ''), onclick: () => { player.playbackRate = r; player.defaultPlaybackRate = r; drawSpeed(); } }, r === 1 ? '1x' : r + 'x')),
    h('span', { class: 'sb-sep' }),
    h('button', { class: 'chip', title: t('frame_back'), onclick: () => { player.pause(); player.currentTime = Math.max(0, player.currentTime - 1 / 30); } }, '‹ 1'),
    h('button', { class: 'chip', title: t('frame_fwd'), onclick: () => { player.pause(); player.currentTime = player.currentTime + 1 / 30; } }, '1 ›'));
  player.addEventListener('ratechange', drawSpeed);
  drawSpeed();
  seekPlayer = (s) => { player.currentTime = s; player.play(); };
  const canDel = (c) => c.author_email === S.me.email || v.can_edit;

  const delComment = (c) => async () => { await api('comments/' + c.id, { method: 'DELETE' }); v.comments = v.comments.filter((x) => x.id !== c.id); S.videos = null; renderAll(); };
  const addComment = async (kind, body, at) => {
    const { id: cid } = await api(`videos/${v.id}/comments`, { method: 'POST', body: { body, kind, at_seconds: at } });
    v.comments.push({ id: cid, video_id: v.id, author_email: S.me.email, author_name: S.me.name, author_avatar: S.me.avatar_key, kind, body, at_seconds: at, created_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
    S.videos = null; renderAll();
  };

  // --- post-its: notas propias (amarillas) y recomendaciones (verdes, con foto de quien recomienda) ---
  const boardEl = h('section', { class: 'postits-wrap' });
  let composer = null; // 'note' | 'rec'
  const renderPostits = () => {
    const notes = v.comments.filter((c) => c.kind === 'note' || c.kind === 'rec');
    const ta = h('textarea', { rows: 3, placeholder: t(composer === 'rec' ? 'rec_placeholder' : 'note_placeholder') });
    const mark = h('input', { type: 'checkbox', checked: player.currentTime > 0.5 });
    boardEl.replaceChildren(
      h('div', { class: 'sec-head' }, h('h3', {}, t('notes_title')),
        h('div', { class: 'sec-actions' },
          v.can_edit ? h('button', { class: 'chip note-btn', onclick: () => { composer = 'note'; renderPostits(); } }, '+ ', t('add_note')) : null,
          v.can_interact && !v.can_edit ? h('button', { class: 'chip rec-btn', onclick: () => { composer = 'rec'; renderPostits(); } }, '+ ', t('recommend')) : null)),
      h('div', { class: 'postits' },
        v.notes ? h('div', { class: 'postit note', style: '--r:-1deg' }, h('p', {}, v.notes), v.can_edit ? h('div', { class: 'pi-foot' }, h('span'), itemActions({ kind: 'note' }, { canDelete: true, onDelete: async () => { await api('videos/' + v.id, { method: 'PATCH', body: { clear_notes: true } }); v.notes = null; renderPostits(); } })) : null) : null,
        notes.map((c) => postit(c, canDel(c), delComment(c))),
        composer ? h('form', { class: `postit ${composer} composing`, onsubmit: async (e) => {
          e.preventDefault(); const body = ta.value.trim(); if (!body) return;
          const kind = composer; composer = null;
          await addComment(kind, body, mark.checked ? Math.round(player.currentTime * 10) / 10 : null);
        } }, ta, h('label', { class: 'small' }, mark, ' ', t('at_second'), ' ', fmtSec(player.currentTime)),
          h('div', { class: 'pi-foot' }, h('button', { type: 'button', class: 'link-btn', onclick: () => { composer = null; renderPostits(); } }, t('cancel')), h('button', { class: 'btn small' }, t('save')))) : null,
        !notes.length && !composer && !v.notes ? h('p', { class: 'muted small' }, t('no_notes')) : null));
    if (composer) ta.focus();
  };

  // --- likes ---
  const likeBox = h('div', { class: 'likes' });
  const renderLikes = () => likeBox.replaceChildren(
    h('button', { class: 'like-btn' + (v.liked ? ' on' : ''), disabled: !v.can_interact, title: t('like'), 'aria-pressed': v.liked ? 'true' : 'false', onclick: async () => {
      const r = await api(`videos/${v.id}/like`, { method: 'POST' });
      v.liked = r.liked; v.n_likes = r.n_likes;
      v.likers = r.liked ? [...v.likers, { name: S.me.name, avatar_key: S.me.avatar_key }] : v.likers.filter((l) => l.name !== S.me.name);
      S.videos = null; renderLikes();
    } }, icon('heart', 18)),
    h('span', { class: 'like-faces' }, v.likers.slice(0, 6).map((l) => avatar(l, 22))),
    h('span', { class: 'muted small' }, v.can_edit ? (v.n_likes ? `${v.n_likes} ${t(v.n_likes === 1 ? 'like_one' : 'like_many')} · ${t('likes_private')}` : t('no_likes')) : v.liked ? t('you_liked') : ''));

  // --- comentarios estilo red social ---
  const commentsEl = h('section', { class: 'comments' });
  const renderComments = () => {
    const list = v.comments.filter((c) => c.kind === 'general');
    const ta = h('textarea', { rows: 1, placeholder: t('comment_placeholder'), oninput: (e) => { e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 'px'; } });
    commentsEl.replaceChildren(
      h('h3', {}, t('comments'), list.length ? ` (${list.length})` : ''),
      h('ul', { class: 'feed' }, list.map((c) => { const p = h('p', {}, c.body); return h('li', {},
        avatar(c, 34),
        h('div', { class: 'bubble' },
          h('div', { class: 'chead' }, h('strong', {}, c.author_name), h('span', { class: 'muted small' }, ago(c.created_at)),
            c.at_seconds != null ? h('button', { class: 'ts', onclick: () => seekPlayer(c.at_seconds) }, '▶ ', fmtSec(c.at_seconds)) : null,
            itemActions(c, { canEdit: c.author_email === S.me.email, canDelete: canDel(c), onEdit: () => inlineEdit(p, c), onDelete: delComment(c) })),
          p)); })),
      !list.length ? h('p', { class: 'muted small' }, t('no_comments')) : null,
      v.can_interact ? h('form', { class: 'composer', onsubmit: async (e) => { e.preventDefault(); const b = ta.value.trim(); if (b) await addComment('general', b, null); } },
        avatar(S.me, 34), ta, h('button', { class: 'btn small' }, t('send'))) : null);
  };

  // --- panel lateral ---
  const side = h('aside', { class: 'side card' });
  const renderSide = () => side.replaceChildren(
    h('div', { class: 'surfer-head' }, avatar({ name: surferName(v), avatar_key: v.surfer_avatar }, 44), h('div', {}, h('h1', {}, surferName(v)), h('span', { class: 'muted' }, fmtDate(v.recorded_at)))),
    h('div', { class: 'kv' }, h('span', {}, t('spot')), h('b', {}, v.spot_name || '–')),
    h('div', { class: 'kv' }, h('span', {}, t('board')), h('b', { class: 'board-val', title: (() => { const bb = S.boards.find((x) => x.id === v.board_id); return bb ? boardSpecs(bb) : ''; })() }, v.board_photo ? h('img', { src: media(v.board_photo), alt: '' }) : null, v.board_name || t('no_board'))),
    (() => { const bb = S.boards.find((x) => x.id === v.board_id); const sp = bb && boardSpecs(bb); return sp ? h('div', { class: 'muted small board-specs' }, sp) : null; })(),
    h('div', { class: 'kv' }, h('span', {}, t('wave')), stars(v.wave_rating, 'big')),
    h('div', { class: 'kv' }, h('span', {}, t('surf')), stars(v.surf_rating, 'big')),
    v.wave_dir ? h('div', { class: 'kv' }, h('span', {}, t('wave_dir')), h('b', {}, dirLabel(v.wave_dir), sideOf(v) ? ` · ${t(sideOf(v))}` : '')) : null,
    v.can_edit ? h('button', { class: 'feat-toggle wide' + (v.featured ? ' on' : ''), onclick: async () => { await toggleFeatured(v); S.videos = null; renderSide(); } }, '★ ', t(v.featured ? 'featured_on' : 'feature')) : v.featured ? h('p', { class: 'small feat-note' }, '★ ', t('featured_on')) : null,
    (v.flags || []).length ? h('div', { class: 'flags-help' }, flagChips(v.flags, true)) : null,
    h('h3', {}, t('conditions')), conditionsPanel(v.conditions),
    v.can_edit ? h('div', { class: 'actions' },
      h('button', { class: 'btn ghost', onclick: editForm }, t('edit')),
      h('button', { class: 'btn ghost', onclick: () => { loopEditor.hidden = !loopEditor.hidden; } }, '⟲ ', t('regen')),
      h('button', { class: 'btn danger', onclick: async () => { if (!confirm(t('confirm_delete'))) return; await api('videos/' + v.id, { method: 'DELETE' }); S.videos = null; location.hash = '#/'; } }, t('delete'))) : null);

  function editForm() {
    const val = { recorded_at: v.recorded_at, spot_id: v.spot_id, board_id: v.board_id, wave_rating: v.wave_rating, surf_rating: v.surf_rating, wave_dir: v.wave_dir };
    side.replaceChildren(h('h3', {}, t('edit')),
      h('label', { class: 'field' }, h('span', {}, t('date')), h('input', { type: 'datetime-local', value: val.recorded_at || '', onchange: (e) => (val.recorded_at = e.target.value.slice(0, 16)) })),
      h('div', { class: 'field' }, h('span', {}, t('spot')), spotPicker(val.spot_id, (sid) => (val.spot_id = sid))),
      h('div', { class: 'field' }, h('span', {}, t('board')), boardPicker(() => v.surfer_email || v.uploader_email, val.board_id, (bid) => (val.board_id = bid))),
      h('div', { class: 'field' }, h('span', {}, t('rating_wave')), starInput(val.wave_rating, (n) => (val.wave_rating = n))),
      h('div', { class: 'field' }, h('span', {}, t('rating_surf')), starInput(val.surf_rating, (n) => (val.surf_rating = n))),
      h('div', { class: 'field' }, h('span', {}, t('wave_dir')), dirInput(val.wave_dir, (d) => (val.wave_dir = d))),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: async () => { await api('videos/' + v.id, { method: 'PATCH', body: val }); S.videos = null; viewDetail(v.id); } }, t('save')),
        h('button', { class: 'btn ghost', onclick: renderSide }, t('cancel'))));
  }

  // editor del loop (solo dueño)
  const loopSel = { start: v.highlight_at || 0, end: v.loop_end || (v.highlight_at || 0) + 4 };
  const loopMsg = h('span', { class: 'small muted' });
  const loopEditor = h('div', { class: 'card loop-editor', hidden: true },
    h('strong', {}, t('regen')), h('p', { class: 'small muted' }, t('regen_help')),
    loopRange(player, loopSel),
    h('div', { class: 'actions' }, h('button', { class: 'btn small', onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true; loopMsg.textContent = t('regen_working');
      try {
        const pv = await makePreview(media(v.original_key), loopSel.start, loopSel.end - loopSel.start);
        const key = `videos/${v.id}/preview.${pv.ext}`;
        await api(`upload/put?key=${encodeURIComponent(key)}`, { method: 'PUT', raw: pv.preview });
        await api(`upload/put?key=${encodeURIComponent(`videos/${v.id}/poster.jpg`)}`, { method: 'PUT', raw: pv.poster });
        await api('videos/' + v.id, { method: 'PATCH', body: { preview_key: key, highlight_at: loopSel.start, loop_end: loopSel.end } });
        S.videos = null; loopMsg.textContent = '✓ ' + t('regen_done'); loopEditor.hidden = true;
      } catch (x) { loopMsg.textContent = x.message; }
      btn.disabled = false;
    } }, t('save_loop')), h('button', { class: 'link-btn', onclick: () => { loopEditor.hidden = true; } }, t('cancel')), loopMsg));

  const renderAll = () => { renderPostits(); renderComments(); renderLikes(); };
  renderAll(); renderSide();
  root.replaceChildren(nav(''), h('main', { class: 'wrap detail' },
    h('a', { href: '#/', class: 'back' }, '← ', t('back')),
    h('div', { class: 'dgrid' }, h('div', {}, player, speedBar, v.can_edit ? loopEditor : null, likeBox,
      v.conditions?.day ? h('details', { class: 'fc-details' }, h('summary', {}, t('fc_title'), ' · ', h('span', { class: 'muted small' }, condLine(v.conditions))), forecastTable(v.conditions, (v.recorded_at || '').slice(11, 16), v.spot_id, v.can_edit ? { onSave: async (next) => { await api('videos/' + v.id, { method: 'PATCH', body: { conditions: next } }); v.conditions = next; S.videos = null; renderSide(); } } : {})) : null,
      boardEl, commentsEl), side)));
}

// ================= amigos =================
function toggle(label, checked, onChange) {
  return h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked, onchange: (e) => onChange(e.target.checked) }), h('span', { class: 'track' }), label);
}
function viewFriends() { return viewTimeline('friends'); }

// desplegable sobre la línea de tiempo de amigos: solicitudes, invitar, amigos con sus permisos y sugerencias
function friendsPanel(onChange) {
  const det = h('details', { class: 'card friends-panel', open: S.friendsPanelOpen || S.reqIn.length > 0 || null, ontoggle: (e) => { S.friendsPanelOpen = e.target.open; } });
  const draw = () => {
    const linked = S.members.filter((m) => m.email !== S.me.email && (S.myGrants.has(m.email) || S.grantsToMe.has(m.email)));
    linked.sort((a, b) => (S.myGrants.get(b.email)?.favorite || 0) - (S.myGrants.get(a.email)?.favorite || 0) || a.name.localeCompare(b.name));
    const set = async (m, patch) => {
      await api('friends/' + encodeURIComponent(m.email), { method: 'PUT', body: patch });
      const cur = S.myGrants.get(m.email) || { can_view: 1, can_interact: 1, favorite: 0 };
      S.myGrants.set(m.email, { ...cur, friend_email: m.email, ...Object.fromEntries(Object.entries(patch).map(([k, x]) => [k, x ? 1 : 0])) });
      draw(); onChange();
    };
    const refresh = async () => { await boot(); draw(); onChange(); };
    const reqs = S.reqIn.map((r) => memberBy(r.email)).filter(Boolean);
    const sugg = S.suggestions.map((x) => ({ ...memberBy(x.email), mutual: x.mutual })).filter((x) => x.email);
    det.replaceChildren(
      h('summary', {}, icon('users', 18), h('span', { class: 'grow' }, t('manage_friends')),
        reqs.length ? h('span', { class: 'fp-badge' }, reqs.length) : null, h('span', { class: 'muted small' }, linked.length || '')),
      h('div', { class: 'fp-body' },
        reqs.length ? h('section', {}, h('h3', {}, t('requests_title')), reqs.map((m) => h('div', { class: 'fp-row' }, avatar(m, 40),
          h('div', { class: 'grow' }, h('strong', {}, m.name), h('div', { class: 'muted small' }, m.username ? '@' + m.username : '')),
          h('button', { class: 'btn small', onclick: async () => { await api(`friend-requests/${encodeURIComponent(m.email)}/accept`, { method: 'POST' }); S.videos = null; await loadVideos(); refresh(); } }, t('accept')),
          h('button', { class: 'btn small ghost', onclick: async () => { await api(`friend-requests/${encodeURIComponent(m.email)}/decline`, { method: 'POST' }); refresh(); } }, t('decline'))))) : null,
        S.me.role === 'admin' || S.me.invite_quota > 0 ? (S.inviteCardEl ||= inviteCard()) : null,
        h('section', {}, h('h3', {}, t('my_friends')), h('p', { class: 'muted small' }, t('friends_help')),
          linked.length ? linked.map((m) => {
            const g = S.myGrants.get(m.email), theirs = S.grantsToMe.get(m.email);
            return h('div', { class: 'friend' + (g ? ' is-friend' : '') },
              h('div', { class: 'friend-head' }, avatar(m, 40),
                h('div', { class: 'grow' }, theirs?.can_view ? h('a', { href: `#/u/${encodeURIComponent(m.email)}`, class: 'friend-name' }, m.name) : h('strong', {}, m.name), h('div', { class: 'muted small' }, m.username ? '@' + m.username : '', theirs?.can_view ? ` · ${t('shares_with_you')}` : '')),
                g ? h('button', { class: 'star-btn' + (g.favorite ? ' on' : ''), title: t('favorite'), onclick: () => set(m, { favorite: !g.favorite }) }, '★') : null,
                g ? null : h('button', { class: 'btn small', onclick: () => set(m, { can_view: true, can_interact: true }) }, t('add_friend'))),
              g ? h('div', { class: 'perms' },
                toggle(t('perm_view'), !!g.can_view, (x) => set(m, { can_view: x })),
                toggle(t('perm_interact'), !!g.can_interact, (x) => set(m, { can_interact: x })),
                h('button', { class: 'link-btn danger-text', onclick: async () => { await api('friends/' + encodeURIComponent(m.email), { method: 'DELETE' }); S.myGrants.delete(m.email); draw(); onChange(); } }, t('remove_friend'))) : null);
          }) : h('p', { class: 'muted small' }, t('no_friends_yet'))),
        h('section', {}, h('h3', {}, t('suggestions_title')),
          sugg.length ? h('div', { class: 'fp-sugg' }, sugg.map((m) => {
            const sent = S.reqOut.has(m.email);
            return h('div', { class: 'fp-card' }, avatar(m, 52), h('strong', {}, m.name),
              h('span', { class: 'muted small' }, m.mutual ? (m.mutual === 1 ? t('mutual_1') : t('mutual_n').replace('{n}', m.mutual)) : (m.username ? '@' + m.username : ' ')),
              sent ? h('button', { class: 'btn small ghost', title: t('cancel_request'), onclick: async () => { await api(`friend-requests/${encodeURIComponent(m.email)}/cancel`, { method: 'POST' }); S.reqOut.delete(m.email); draw(); } }, '✓ ', t('request_sent'))
                : h('button', { class: 'btn small', onclick: async () => { const r = await api('friend-requests', { method: 'POST', body: { to: m.email } }); if (r.accepted) { S.videos = null; await loadVideos(); return refresh(); } S.reqOut.add(m.email); draw(); } }, '+ ', t('send_request')));
          })) : h('p', { class: 'muted small' }, t('no_suggestions')))));
  };
  draw();
  return det;
}

// ================= perfil público (portafolio) =================
async function viewPerson(email) {
  const root = $app();
  const isMe = email === S.me.email;
  root.replaceChildren(nav(isMe ? 'nav_profile' : ''), h('main', { class: 'wrap' }, h('p', { class: 'muted' }, t('loading'))));
  const [info] = await Promise.all([isMe ? Promise.resolve({ person: memberBy(S.me.email) || S.me, boards: S.boards.filter((b) => b.owner_email === S.me.email) }) : api('people/' + encodeURIComponent(email)), loadVideos()]);
  const p = { ...info.person, ...(isMe ? { stance: S.me.stance, avatar_key: S.me.avatar_key, name: S.me.name } : {}) };
  if (info.locked) {
    root.replaceChildren(nav(''), h('main', { class: 'wrap narrow' }, h('section', { class: 'person-head' }, avatar(p, 96), h('h1', { class: 'serif' }, p.name)),
      h('div', { class: 'card locked' }, icon('lock', 20), h('p', {}, t('profile_locked')))));
    return;
  }
  const vids = (S.videos || []).filter((v) => ownerOf(v) === email);
  const sessions = new Map();
  for (const v of vids) { const k = sessionKey(v); if (!sessions.has(k)) sessions.set(k, []); sessions.get(k).push(v); }
  const featured = vids.filter((v) => v.featured);
  const spots = new Set(vids.map((v) => v.spot_id).filter(Boolean));
  const stat = (n, label) => h('div', { class: 'stat' }, h('strong', {}, n), h('span', {}, label));
  const goSession = (list) => {
    S.filters = { surfer: '', spot: '', board: '', dir: '' };
    S.scrollTo = 's-' + sessionKey(list[0]).replace(/[^a-z0-9]/gi, '');
    if (email === S.me.email) location.hash = '#/';
    else { S.friendsScope = email; location.hash = '#/amigos'; }
  };
  root.replaceChildren(nav(isMe ? 'nav_profile' : ''), h('main', { class: 'wrap person' },
    h('section', { class: 'person-head' },
      avatar(p, 104),
      h('div', { class: 'ph-text' },
        h('h1', { class: 'serif' }, p.name),
        h('p', { class: 'muted' }, [p.stance ? t('stance_' + p.stance) : null, ...(info.boards || []).slice(0, 3).map((b) => b.name)].filter(Boolean).join(' · ') || ' '),
        h('div', { class: 'stats' }, stat(sessions.size, t('sessions_n')), stat(vids.length, t('videos_n')), stat(spots.size, t('spots_n')))),
      isMe ? h('div', { class: 'ph-actions' },
        h('a', { class: 'btn', href: '#/subir' }, icon('plus', 16), ' ', t('nav_upload')),
        h('a', { class: 'btn ghost', href: '#/ajustes' }, icon('settings', 16), ' ', t('settings'))) : null),

    h('section', {},
      h('h2', { class: 'sec-title' }, '★ ', t('featured_title')),
      featured.length ? h('div', { class: 'tiles feat-grid' }, featured.map((v, i) => videoCard(v, i + 1, () => viewPerson(email))))
        : h('p', { class: 'muted small empty-line' }, isMe ? t('featured_empty_me') : t('featured_empty'))),

    h('section', {},
      h('h2', { class: 'sec-title' }, t('sessions_title')),
      sessions.size ? h('div', { class: 'series' }, [...sessions.values()].map((list) => {
        const ord = sortSession(list), cover = ord[0];
        return h('button', { class: 'serie', onclick: () => goSession(list) },
          h('div', { class: 'serie-cover', style: cover.poster_key ? `background-image:url('${media(cover.poster_key)}')` : '' }, h('span', { class: 'glass pill' }, list.length, ' ', t(list.length === 1 ? 'video_1' : 'videos_n'))),
          h('div', { class: 'serie-text' },
            h('strong', {}, fmtDate((cover.recorded_at || cover.created_at).slice(0, 10) + 'T12:00', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })),
            h('span', { class: 'muted small' }, [cover.spot_name, cover.board_name].filter(Boolean).join(' · '))),
          icon('chevron', 18, 'serie-go'));
      })) : h('p', { class: 'muted small empty-line' }, t('empty')))));
}

// ================= ajustes =================
function viewSettings() {
  const root = $app();
  const msg = h('p', { class: 'small muted' });
  const filePick = (onFile) => h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: (e) => e.target.files[0] && onFile(e.target.files[0]) });

  const avatarIn = filePick(async (f) => {
    const r = await api('me/avatar', { method: 'PUT', raw: await resizeImage(f, 256) });
    S.me.avatar_key = r.avatar_key; const mm = memberBy(S.me.email); if (mm) mm.avatar_key = r.avatar_key; viewSettings();
  });
  const nameIn = h('input', { type: 'text', value: S.me.name });
  const langSel = h('select', { onchange: async (e) => { await api('me', { method: 'PATCH', body: { lang: e.target.value } }); setLang(e.target.value); viewSettings(); } },
    [['es', 'Español'], ['en', 'English'], ['pt', 'Português']].map(([k, n]) => h('option', { value: k, selected: getLang() === k }, n)));
  const newPw = h('input', { type: 'password', placeholder: t('new_password'), autocomplete: 'new-password' });

  // tablas con foto y ficha técnica
  const myBoards = S.boards.filter((b) => b.owner_email === S.me.email);
  let addingBoard = false, editingBoard = null;
  const boardsBox = h('div', {});
  const drawBoards = () => boardsBox.replaceChildren(
    myBoards.length ? h('div', { class: 'boards' }, myBoards.map((b) => {
      if (editingBoard === b.id) return h('div', { class: 'card inset' }, boardForm(b, async (vals) => { Object.assign(b, await api('boards/' + b.id, { method: 'PATCH', body: vals })); editingBoard = null; drawBoards(); }, () => { editingBoard = null; drawBoards(); }));
      const pic = filePick(async (f) => { const r = await api(`boards/${b.id}/photo`, { method: 'PUT', raw: await resizeImage(f, 900, false) }); b.photo_key = r.photo_key; drawBoards(); });
      return h('div', { class: 'board-card' },
        h('button', { class: 'board-photo', title: t('board_photo'), onclick: () => pic.click() },
          b.photo_key ? h('img', { src: media(b.photo_key), alt: b.name }) : h('span', { class: 'ph' }, '+', h('small', {}, t('board_photo'))), pic),
        h('div', { class: 'grow' }, h('strong', {}, b.name), h('div', { class: 'muted small' }, boardSpecs(b) || t('b_no_specs')), b.details ? h('div', { class: 'muted small' }, b.details) : null),
        h('button', { class: 'icon-btn', title: t('edit'), onclick: () => { editingBoard = b.id; drawBoards(); } }, '✎'),
        h('button', { class: 'icon-btn', title: t('remove'), onclick: async () => { await api('boards/' + b.id, { method: 'PATCH', body: { active: 0 } }); S.boards = S.boards.filter((x) => x.id !== b.id); viewSettings(); } }, '✕'));
    })) : h('p', { class: 'muted small' }, t('no_boards')),
    addingBoard ? h('div', { class: 'card inset' }, boardForm({}, async (vals) => { const nb = await api('boards', { method: 'POST', body: vals }); S.boards.push(nb); myBoards.push(nb); addingBoard = false; drawBoards(); }, () => { addingBoard = false; drawBoards(); }))
      : h('button', { class: 'chip add', onclick: () => { addingBoard = true; drawBoards(); } }, '+ ', t('new_board')));
  drawBoards();

  // datos del surfista (historial con fecha, privado)
  const metricsBox = h('div', {});
  const mv = { recorded_on: localIso(new Date()).slice(0, 10), height_cm: '', weight_kg: '', age: '' };
  const drawMetrics = async () => {
    const rows = await api('me/metrics');
    const mIn = (k, ph, step) => h('label', { class: 'field' }, h('span', {}, t('m_' + k)), h('input', { type: k === 'recorded_on' ? 'date' : 'number', step, value: mv[k], placeholder: ph, oninput: (e) => (mv[k] = e.target.value) }));
    metricsBox.replaceChildren(
      h('form', { class: 'metrics-form', onsubmit: async (e) => { e.preventDefault(); try { await api('me/metrics', { method: 'POST', body: mv }); mv.height_cm = mv.weight_kg = mv.age = ''; drawMetrics(); } catch {} } },
        mIn('recorded_on'), mIn('height_cm', '178', 1), mIn('weight_kg', '75', 0.1), mIn('age', '38', 1), h('button', { class: 'btn small' }, t('add'))),
      rows.length ? h('table', { class: 'metrics' },
        h('thead', {}, h('tr', {}, h('th', {}, t('m_recorded_on')), h('th', {}, t('m_height_cm')), h('th', {}, t('m_weight_kg')), h('th', {}, t('m_age')), h('th', {}))),
        h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, fmtDate(r.recorded_on + 'T12:00', { dateStyle: 'medium' })), h('td', {}, r.height_cm ?? '–'), h('td', {}, r.weight_kg ?? '–'), h('td', {}, r.age ?? '–'),
          h('td', {}, h('button', { class: 'icon-btn', title: t('delete'), onclick: async () => { await api('me/metrics/' + r.id, { method: 'DELETE' }); drawMetrics(); } }, '✕'))))))
        : h('p', { class: 'muted small' }, t('m_none')));
  };
  drawMetrics();

  // picos favoritos
  const spotChip = (s) => h('button', { class: 'chip' + (S.favSpots.has(s.id) ? ' on' : ''), onclick: async () => {
    const fav = !S.favSpots.has(s.id);
    await api(`spots/${s.id}/favorite`, { method: 'PUT', body: { favorite: fav } });
    fav ? S.favSpots.add(s.id) : S.favSpots.delete(s.id); viewSettings();
  } }, h('span', { class: 'fav' }, S.favSpots.has(s.id) ? '★' : '☆'), s.name);
  const spotName = h('input', { type: 'text', placeholder: t('spot_name') });
  const spotCoords = h('input', { type: 'text', placeholder: t('spot_coords') });

  const admin = S.me.role === 'admin' ? (() => {
    const un = h('input', { type: 'text', placeholder: t('username'), autocapitalize: 'off' });
    const pw = h('input', { type: 'text', placeholder: t('password') });
    const nm = h('input', { type: 'text', placeholder: t('name') });
    const rl = h('select', {}, ['member', 'coach', 'admin'].map((r) => h('option', { value: r }, t('role_' + r))));
    const amsg = h('p', { class: 'small muted' });
    const resetBox = h('div', {});
    const memberRows = h('ul', { class: 'plain members-admin' }, S.members.filter((x) => x.email !== S.me.email).map((x) => h('li', {},
      avatar(x, 28), h('span', { class: 'grow' }, h('strong', {}, x.name), ' ', h('span', { class: 'muted small' }, x.username ? '@' + x.username : x.email.endsWith('@surfclub.local') ? '' : x.email)),
      x.role === 'admin' ? h('span', { class: 'small muted' }, t('role_admin'), ' · ', t('unlimited')) : (() => {
        const used = h('span', { class: 'small muted' }, t('quota_used').replace('{n}', x.invites_used || 0));
        const val = h('strong', { class: 'q-val' }, String(x.invite_quota || 0));
        const ok = h('span', { class: 'small q-ok' });
        let timer;
        const set = (n) => {
          n = Math.max(0, Math.min(100, n)); x.invite_quota = n; val.textContent = n; ok.textContent = '…';
          clearTimeout(timer);
          timer = setTimeout(async () => {
            try { const r = await api(`members/${encodeURIComponent(x.email)}/invite_quota`, { method: 'PUT', body: { quota: n } }); x.invite_quota = r.quota; val.textContent = r.quota; ok.textContent = '✓ ' + t('saved'); }
            catch (e) { ok.textContent = t('err_' + e.message); }
          }, 400);
        };
        return h('div', { class: 'quota-edit small' }, h('span', {}, t('invitations')),
          h('div', { class: 'stepper' },
            h('button', { type: 'button', 'aria-label': '−', onclick: () => set((x.invite_quota || 0) - 1) }, '−'), val,
            h('button', { type: 'button', 'aria-label': '+', onclick: () => set((x.invite_quota || 0) + 1) }, '+')),
          used, ok);
      })(),
      h('button', { class: 'link-btn', onclick: async () => {
        const r = await api(`members/${encodeURIComponent(x.email)}/reset`, { method: 'POST' });
        resetBox.replaceChildren(h('p', { class: 'small' }, t('reset_link_for').replace('{n}', x.name)), shareBox(r.url, t('reset_message').replace('{n}', x.name.split(' ')[0])));
      } }, t('reset_password')))));
    return h('section', { class: 'card' }, h('h3', {}, t('admin_members')), memberRows, resetBox, h('h3', {}, t('admin_users')),
      h('p', { class: 'small muted' }, t('admin_help')),
      h('form', { class: 'inline', onsubmit: async (e) => {
        e.preventDefault();
        try { await api('members', { method: 'POST', body: { username: un.value, password: pw.value, name: nm.value, role: rl.value } }); await boot(); amsg.textContent = t('user_created'); un.value = pw.value = nm.value = ''; }
        catch (x) { amsg.textContent = t('err_' + x.message); }
      } }, nm, un, pw, rl, h('button', { class: 'btn' }, t('create_user'))), amsg);
  })() : null;

  root.replaceChildren(nav('nav_profile'), h('main', { class: 'wrap narrow' },
    h('a', { href: '#/perfil', class: 'back' }, '← ', t('nav_profile')),
    h('section', { class: 'card profile-head' },
      h('button', { class: 'avatar-edit', onclick: () => avatarIn.click() }, avatar(S.me, 84), h('span', {}, t('change_photo')), avatarIn),
      h('div', { class: 'grow' },
        h('form', { class: 'inline', onsubmit: async (e) => { e.preventDefault(); await api('me', { method: 'PATCH', body: { name: nameIn.value } }); S.me.name = nameIn.value; const mm = memberBy(S.me.email); if (mm) mm.name = nameIn.value; msg.textContent = t('saved'); } },
          nameIn, h('button', { class: 'btn small' }, t('save'))),
        h('p', { class: 'muted small' }, S.me.username ? '@' + S.me.username : S.me.email), msg)),

    h('section', { class: 'card' }, h('h3', {}, t('my_boards')), boardsBox),

    h('section', { class: 'card' }, h('h3', {}, t('my_body')), h('p', { class: 'small muted' }, t('my_body_help')),
      h('div', { class: 'field' }, h('span', {}, t('stance')), (() => {
        const box = h('div', { class: 'seg' });
        const draw = () => box.replaceChildren(['regular', 'goofy', 'both'].map((st) => h('button', { type: 'button', class: S.me.stance === st ? 'on' : '',
          onclick: async () => { S.me.stance = S.me.stance === st ? null : st; await api('me', { method: 'PATCH', body: { stance: S.me.stance } }); S.videos = null; draw(); } }, t('stance_' + st))));
        draw(); return box;
      })(), h('small', { class: 'muted' }, t('stance_help'))),
      metricsBox),

    h('section', { class: 'card' }, h('h3', {}, t('my_spots')), h('p', { class: 'small muted' }, t('my_spots_help')),
      h('div', { class: 'chips' }, S.spots.map(spotChip)),
      h('form', { class: 'inline', onsubmit: async (e) => {
        e.preventDefault(); if (!spotName.value.trim()) return;
        const [lat, lon] = spotCoords.value.split(',').map((x) => parseFloat(x));
        const s = await api('spots', { method: 'POST', body: { name: spotName.value, lat, lon } });
        S.spots.push(s); S.favSpots.add(s.id); viewSettings();
      } }, spotName, spotCoords, h('button', { class: 'btn small' }, t('add'))),
      h('p', { class: 'small muted' }, t('spot_coords_help'))),

    h('section', { class: 'card' }, h('h3', {}, t('account')),
      h('label', { class: 'field' }, h('span', {}, t('language')), langSel),
      h('div', { class: 'field' }, h('span', {}, t('appearance')), (() => {
        const box = h('div', { class: 'seg' });
        const draw = () => box.replaceChildren(['light', 'dark', 'system'].map((m) => h('button', { type: 'button', class: store.get('sc_theme', 'light') === m ? 'on' : '',
          onclick: () => { store.set('sc_theme', m); applyTheme(m); draw(); } }, t('theme_' + m))));
        draw(); return box;
      })()),
      h('form', { class: 'inline', onsubmit: async (e) => { e.preventDefault(); try { await api('me', { method: 'PATCH', body: { password: newPw.value } }); newPw.value = ''; msg.textContent = t('saved'); } catch { msg.textContent = t('err_short_password'); } } },
        newPw, h('button', { class: 'btn small' }, t('change_password'))),
      h('p', { class: 'row-btns' }, h('button', { class: 'btn ghost', onclick: () => showOnboarding(true) }, t('ob_again')),
        h('button', { class: 'btn ghost', onclick: async () => { await api('logout', { method: 'POST' }); location.hash = '#/'; location.reload(); } }, t('logout')))),
    admin));
}

// ================= compartir enlaces (invitación / nueva clave) =================
function shareBox(url, message) {
  const copied = h('span', { class: 'small ok' });
  const input = h('input', { type: 'text', value: url, readOnly: true, onclick: (e) => e.target.select() });
  return h('div', { class: 'share-box' }, input,
    h('div', { class: 'share-actions' },
      h('button', { class: 'btn small', onclick: async () => { try { await navigator.clipboard.writeText(url); } catch { input.select(); document.execCommand('copy'); } copied.textContent = t('copied'); } }, t('copy_link')),
      h('a', { class: 'btn small wa', href: `https://wa.me/?text=${encodeURIComponent(message + ' ' + url)}`, target: '_blank', rel: 'noopener' }, t('share_whatsapp')),
      navigator.share ? h('button', { class: 'btn small ghost', onclick: () => navigator.share({ text: message, url }).catch(() => {}) }, t('share')) : null,
      copied));
}

function inviteCard() {
  const box = h('section', { class: 'card invite-card' });
  const draw = async (link) => {
    const st = await api('invites/status').catch(() => ({ unlimited: true }));
    const left = st.unlimited ? null : st.left;
    box.replaceChildren(
      h('div', { class: 'invite-head' }, h('div', { class: 'invite-icon' }, '+'),
        h('div', { class: 'grow' }, h('strong', {}, t('invite_title')), h('p', { class: 'small muted' }, t('invite_help'))),
        left != null ? h('span', { class: 'quota' + (left ? '' : ' empty') }, t('invites_left').replace('{n}', left).replace('{q}', st.quota)) : null),
      link ? shareBox(link, t('invite_message').replace('{n}', S.me.name)) : null,
      left === 0 ? h('p', { class: 'small muted' }, t('no_invites_left'))
        : h('button', { class: link ? 'btn ghost' : 'btn', onclick: async () => { const r = await api('invites', { method: 'POST' }); draw(r.url); } }, link ? t('invite_another') : t('invite_create')));
  };
  draw(null);
  return box;
}

// ================= pantallas públicas: aceptar invitación y nueva clave =================
function publicShell(...kids) {
  setLang(['es', 'en', 'pt'].includes((navigator.language || 'es').slice(0, 2)) ? (navigator.language || 'es').slice(0, 2) : 'es');
  $app().replaceChildren(h('main', { class: 'login' }, h('div', { class: 'card login-card' }, h('div', { class: 'login-mark logo', role: 'img', 'aria-label': 'Meleko' }), ...kids)));
}
async function signupScreen(tk) {
  setLang('es');
  let inv;
  try { inv = await api('invite/' + tk); }
  catch { return publicShell(h('h1', {}, t('invite_invalid_title')), h('p', { class: 'muted' }, t('invite_invalid')), h('a', { class: 'btn big', href: '#/' }, t('enter'))); }
  const v = { name: '', email: '', password: '' };
  const msg = h('p', { class: 'small err' });
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minLength: 6, required: true, oninput: (e) => (v.password = e.target.value) });
  publicShell(
    h('div', { class: 'invited-by' }, avatar({ name: inv.inviter_name, avatar_key: inv.inviter_avatar }, 52), h('p', {}, h('strong', {}, inv.inviter_name), ' ', t('invites_you'))),
    h('h1', {}, t('signup_title')),
    h('form', { class: 'login-form', onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = '';
      try { await api('signup', { method: 'POST', body: { token: tk, ...v } }); location.hash = '#/'; await boot(); route(); }
      catch (x) { msg.textContent = t('err_' + x.message); }
    } },
      h('label', { class: 'field' }, h('span', {}, t('your_name')), h('input', { type: 'text', autocomplete: 'name', required: true, oninput: (e) => (v.name = e.target.value) })),
      h('label', { class: 'field' }, h('span', {}, t('email')), h('input', { type: 'email', autocomplete: 'email', required: true, oninput: (e) => (v.email = e.target.value) })),
      h('label', { class: 'field' }, h('span', {}, t('password')), pw,
        h('label', { class: 'small show-pw' }, h('input', { type: 'checkbox', onchange: (e) => (pw.type = e.target.checked ? 'text' : 'password') }), ' ', t('show_password'))),
      msg, h('button', { class: 'btn big' }, t('signup_cta'))),
    h('p', { class: 'small muted center' }, t('have_account'), ' ', h('a', { href: '#/' }, t('enter'))));
}
async function resetScreen(tk) {
  setLang('es');
  let r;
  try { r = await api('reset/' + tk); }
  catch { return publicShell(h('h1', {}, t('reset_invalid_title')), h('p', { class: 'muted' }, t('reset_invalid')), h('a', { class: 'btn big', href: '#/' }, t('enter'))); }
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minLength: 6, required: true });
  const msg = h('p', { class: 'small err' });
  publicShell(h('h1', {}, t('reset_title').replace('{n}', r.name)), h('p', { class: 'muted small' }, t('reset_help')),
    h('form', { class: 'login-form', onsubmit: async (e) => {
      e.preventDefault();
      try { await api('reset', { method: 'POST', body: { token: tk, password: pw.value } }); location.hash = '#/'; await boot(); route(); }
      catch (x) { msg.textContent = t('err_' + x.message); }
    } }, h('label', { class: 'field' }, h('span', {}, t('new_password')), pw), msg, h('button', { class: 'btn big' }, t('save'))));
}

// ================= bienvenida (primera vez) =================
function onboardingIllustration(i) {
  const svg = [
    // 1. ola
    `<svg viewBox="0 0 320 180" class="ob-art"><defs><linearGradient id="ob-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6f1e7"/><stop offset="1" stop-color="#e9f1ef"/></linearGradient></defs>
      <rect width="320" height="180" rx="18" fill="url(#ob-sky)"/><circle cx="250" cy="52" r="22" fill="#f2b866"/>
      <path class="ob-wave w1" d="M0 120 C40 95 80 95 120 120 S200 145 240 120 S300 95 320 110 V180 H0Z" fill="#2a7f8c"/>
      <path class="ob-wave w2" d="M0 140 C50 120 90 125 130 140 S210 160 250 142 S300 128 320 135 V180 H0Z" fill="#1d4652"/>
      <path d="M150 98 l28 -10 l-4 6 z" fill="#0e2a33"/></svg>`,
    // 2. subir sesión
    `<svg viewBox="0 0 320 180" class="ob-art"><rect width="320" height="180" rx="18" fill="#e9f1ef"/>
      <rect x="28" y="26" width="120" height="30" rx="8" fill="#fff"/><text x="40" y="46" font-size="13" fill="#0e2a33" font-weight="600">22 nov · 07:30</text>
      <g class="ob-float"><rect x="40" y="72" width="112" height="70" rx="10" fill="#1d4652"/><rect x="172" y="72" width="112" height="70" rx="10" fill="#2a7f8c"/></g>
      <rect x="40" y="152" width="244" height="8" rx="4" fill="#dfe6e3"/><rect x="100" y="150" width="70" height="12" rx="5" fill="#f2b866"/></svg>`,
    // 3. forecast
    `<svg viewBox="0 0 320 180" class="ob-art"><rect width="320" height="180" rx="18" fill="#fff"/>
      ${[0, 1, 2, 3, 4, 5].map((k) => `<rect x="${26 + k * 46}" y="34" width="40" height="26" rx="6" fill="rgba(42,127,140,${0.25 + k * 0.1})"/><rect x="${26 + k * 46}" y="68" width="40" height="22" rx="6" fill="${['#cfeed6', '#e8f2b0', '#e8f2b0', '#f7dc95', '#e8f2b0', '#cfeed6'][k]}"/>`).join('')}
      <rect x="116" y="28" width="52" height="68" rx="8" fill="none" stroke="#f2b866" stroke-width="3"/>
      <path d="M26 150 C70 110 110 110 150 140 S240 170 294 120" fill="none" stroke="#2a7f8c" stroke-width="4"/></svg>`,
    // 4. amigos y post-its
    `<svg viewBox="0 0 320 180" class="ob-art"><rect width="320" height="180" rx="18" fill="#f6f1e7"/>
      <g class="ob-float"><rect x="34" y="34" width="110" height="90" rx="4" fill="#fff3a6" transform="rotate(-4 89 79)"/><rect x="170" y="44" width="110" height="90" rx="4" fill="#d6f2e4" transform="rotate(3 225 89)"/></g>
      <circle cx="188" cy="64" r="11" fill="#3a8f6a"/><rect x="52" y="58" width="70" height="7" rx="3" fill="#d9c96a"/><rect x="52" y="74" width="52" height="7" rx="3" fill="#d9c96a"/>
      <rect x="206" y="60" width="56" height="7" rx="3" fill="#a9dcc4"/><rect x="186" y="86" width="74" height="7" rx="3" fill="#a9dcc4"/>
      <path d="M150 156 a10 10 0 0 1 20 0 a10 10 0 0 1 20 0 q0 14 -20 24 q-20 -10 -20 -24z" fill="#d9623b" transform="translate(0 -22) scale(1)"/></svg>`,
    // 5. perfil
    `<svg viewBox="0 0 320 180" class="ob-art"><rect width="320" height="180" rx="18" fill="#e9f1ef"/>
      <circle cx="90" cy="80" r="34" fill="#6b4aa8"/><circle cx="90" cy="70" r="12" fill="#efe6ff"/><path d="M68 102 a22 18 0 0 1 44 0z" fill="#efe6ff"/>
      <rect x="150" y="50" width="130" height="16" rx="6" fill="#fff"/><rect x="150" y="76" width="96" height="12" rx="5" fill="#dfe6e3"/>
      <path d="M160 128 q60 -26 120 0 q-60 14 -120 0z" fill="#f2b866"/><line x1="166" y1="128" x2="274" y2="128" stroke="#0e2a33" stroke-width="2"/></svg>`,
  ][i];
  return h('div', { class: 'ob-illu', html: svg });
}

function showOnboarding(force = false) {
  if (!force && S.me.onboarded) return;
  let step = 0;
  const steps = [
    { title: t('ob1_title').replace('{n}', S.me.name.split(' ')[0]), body: S.me.invited_by_name ? t('ob1_body_inv').replace('{i}', S.me.invited_by_name) : t('ob1_body') },
    { title: t('ob2_title'), body: t('ob2_body') },
    { title: t('ob3_title'), body: t('ob3_body') },
    { title: t('ob4_title'), body: t('ob4_body') },
    { title: t('ob5_title'), body: t('ob5_body') },
  ];
  const overlay = h('div', { class: 'ob', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('ob_aria') });
  const finish = async (to) => {
    overlay.classList.add('out'); document.removeEventListener('keydown', onKey);
    setTimeout(() => overlay.remove(), 250);
    if (!S.me.onboarded) { S.me.onboarded = 1; api('me', { method: 'PATCH', body: { onboarded: 1 } }).catch(() => {}); }
    if (to) location.hash = to;
  };
  const go = (n) => { step = Math.max(0, Math.min(steps.length - 1, n)); draw(); };
  const onKey = (e) => { if (e.key === 'ArrowRight') go(step + 1); else if (e.key === 'ArrowLeft') go(step - 1); else if (e.key === 'Escape') finish(); };
  document.addEventListener('keydown', onKey);
  let x0 = null;
  overlay.addEventListener('touchstart', (e) => (x0 = e.touches[0].clientX), { passive: true });
  overlay.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) go(step + (dx < 0 ? 1 : -1)); x0 = null; });
  const draw = () => {
    const s = steps[step], last = step === steps.length - 1;
    overlay.replaceChildren(h('div', { class: 'ob-card' },
      h('div', { class: 'ob-top' },
        h('div', { class: 'ob-progress' }, steps.map((_, i) => h('span', { class: i <= step ? 'on' : '' }))),
        !last ? h('button', { class: 'link-btn ob-skip', onclick: () => finish() }, t('ob_skip')) : null),
      h('div', { class: 'ob-slide', key: step }, onboardingIllustration(step), h('h2', {}, s.title), h('p', {}, s.body)),
      h('div', { class: 'ob-actions' },
        step > 0 ? h('button', { class: 'btn ghost', onclick: () => go(step - 1) }, t('back')) : h('span'),
        last ? h('div', { class: 'ob-final' },
          h('button', { class: 'btn ghost', onclick: () => finish('#/perfil') }, t('ob_profile')),
          h('button', { class: 'btn', onclick: () => finish('#/subir') }, t('ob_upload')))
          : h('button', { class: 'btn', onclick: () => go(step + 1) }, t('ob_next')))));
    overlay.querySelector('.ob-actions .btn:last-child')?.focus();
  };
  draw();
  document.body.append(overlay);
}

// ================= login =================
function loginScreen() {
  setLang('es');
  const u = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'off', required: true });
  const p = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const msg = h('p', { class: 'small err' });
  const who = h('input', { type: 'text', placeholder: t('email_or_user'), autocapitalize: 'off' });
  const forgotMsg = h('p', { class: 'small muted' }, t('forgot_help'));
  const forgot = h('div', { class: 'forgot', hidden: true }, forgotMsg, who,
    h('button', { type: 'button', class: 'btn small', onclick: async () => {
      if (!who.value.trim()) return who.focus();
      await api('forgot', { method: 'POST', body: { who: who.value } }).catch(() => {});
      forgot.replaceChildren(h('p', { class: 'small ok' }, t('forgot_sent')));
    } }, t('forgot_send')));
  $app().replaceChildren(h('main', { class: 'login' },
    h('form', { class: 'card login-card', onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = '';
      try { await api('login', { method: 'POST', body: { username: u.value, password: p.value } }); await boot(); route(); }
      catch { msg.textContent = t('bad_login'); }
    } },
      h('div', { class: 'login-mark logo', role: 'img', 'aria-label': 'Meleko' }), h('h1', {}, t('login_title')),
      h('label', { class: 'field' }, h('span', {}, t('email_or_user')), u),
      h('label', { class: 'field' }, h('span', {}, t('password')), p),
      msg, h('button', { class: 'btn big' }, t('enter')),
      h('button', { type: 'button', class: 'link-btn center', onclick: () => { forgot.hidden = !forgot.hidden; if (!forgot.hidden) who.value = u.value; } }, t('forgot')), forgot,
      h('p', { class: 'small muted center' }, t('invite_only')))));
  u.focus();
}

// ================= rutas =================
async function route() {
  if (S.me && !S.me.onboarded && !document.querySelector('.ob')) setTimeout(() => showOnboarding(), 300);
  document.querySelectorAll('video.loop').forEach((v) => io.unobserve(v));
  const root = $app(); root.ondragover = root.ondrop = root.ondragleave = null;
  const hash = location.hash || '#/';
  let m;
  try {
    if ((m = /^#\/v\/([a-f0-9]{16})(?:\?t=([\d.]+))?/.exec(hash))) return await viewDetail(m[1], m[2] ? Number(m[2]) : null);
    if (hash.startsWith('#/subir')) return viewUpload();
    if (hash.startsWith('#/amigos')) return viewFriends();
    if (hash.startsWith('#/perfil')) return await viewPerson(S.me.email);
    if (hash.startsWith('#/ajustes')) return viewSettings();
    if ((m = /^#\/u\/(.+)/.exec(hash))) return await viewPerson(decodeURIComponent(m[1]));
    return await viewJourney();
  } catch (e) {
    console.error(e);
    if (e.status === 401) return loginScreen();
    root.replaceChildren(nav(''), h('main', { class: 'wrap' }, h('div', { class: 'card' }, String(e.message || e))));
  }
}
// evita que soltar un archivo fuera de la zona lo abra en el navegador
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
function publicRoute() {
  let m;
  if ((m = /^#\/invitacion\/([a-f0-9]{40})/.exec(location.hash))) { signupScreen(m[1]); return true; }
  if ((m = /^#\/clave\/([a-f0-9]{40})/.exec(location.hash))) { resetScreen(m[1]); return true; }
  return false;
}
window.addEventListener('hashchange', () => { if (!publicRoute()) route(); });
(async () => {
  try {
    if (publicRoute()) return;
    try { await boot(); }
    catch (e) {
      if (e.status === 401) return loginScreen();
      $app().replaceChildren(h('main', { class: 'wrap narrow' }, h('div', { class: 'card' }, String(e.message))));
      return;
    }
    await route();
  } finally { window.hideLoader?.(); }
})();
