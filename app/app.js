// Mes Rendus — app iPhone (PWA). JavaScript simple, sans outil de compilation.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, VAPID_PUBLIC_KEY } from './config.js';

const DEMO = new URLSearchParams(location.search).has('demo');
const CACHE_KEY = 'mr-cache-v2';
const TZ = 'Europe/Paris';
const H = 36e5, D = 864e5;

const settings = Object.assign({ urgentHours: 48, weekDays: 7 }, JSON.parse(localStorage.getItem('mr-settings') || '{}'));

let sb = null;
let session = null;
let data = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
let offline = false;
let loading = false;

const $app = document.getElementById('app');
const $tabbar = document.getElementById('tabbar');

// ================================================================== utilitaires
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtShort = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, day: 'numeric', month: 'short' });
const fmtDay = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const dateStr = (iso) => (iso ? fmtDate.format(new Date(iso)) : '—');
const num = (v, d = 1) => (v == null || !isFinite(v) ? '—' : v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }));
const KIND = { devoir: 'Devoir', quiz: 'Quiz', examen: 'Examen', tache: 'Tâche perso' };

function firstName() {
  const em = session?.user?.email || localStorage.getItem('mr-email') || '';
  const n = em.split('@')[0].split(/[._-]/)[0];
  return n ? n[0].toUpperCase() + n.slice(1) : '';
}

function countdownParts(ms) {
  const a = Math.abs(ms);
  const d = Math.floor(a / D), h = Math.floor((a % D) / H), m = Math.floor((a % H) / 6e4);
  if (d) return [[d, 'j'], [String(h).padStart(2, '0'), 'h']];
  if (h) return [[h, 'h'], [String(m).padStart(2, '0'), 'min']];
  return [[m, 'min']];
}
const countdown = (ms) => {
  const s = countdownParts(ms).map(([v, u]) => `${v} ${u}`).join(' ');
  return ms >= 0 ? `dans ${s}` : `retard ${s}`;
};
function jLabel(ms) {
  if (ms < 0) return 'En retard';
  const d = Math.floor(ms / D);
  return d === 0 ? "Aujourd'hui" : `J-${d}`;
}

function ago(iso) {
  if (!iso) return 'jamais';
  const m = Math.round((Date.now() - new Date(iso)) / 6e4);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `il y a ${h} h`;
  return `il y a ${Math.round(h / 24)} j`;
}

// Icônes par type
const ICON = {
  devoir: '<path d="M7 3.5h6.5L18 8v12.5H7z"/><path d="M13.5 3.5V8H18M10 12.5h5M10 16h5"/>',
  quiz: '<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="M7.5 9.2l1.6 1.6 2.6-2.8M7.5 15.2l1.6 1.6 2.6-2.8M14.5 9.6h2.5M14.5 15.6h2.5"/>',
  examen: '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5v4.2c1.6 1.3 3.5 2 5.5 2s3.9-.7 5.5-2v-4.2M21.5 9.5v5"/>',
  tache: '<path d="M6.5 21V4h10.5l-1.8 4.2L17 12.5H6.5"/>',
};
const tile = (kind, big = false) => `<span class="tile ${esc(kind)}${big ? ' big' : ''}" aria-hidden="true"><svg viewBox="0 0 24 24">${ICON[kind] || ICON.devoir}</svg></span>`;

// Une couleur stable et distincte par cours
const PALETTE = ['#8b8cf8', '#34d399', '#f472b6', '#fbbf24', '#22d3ee', '#a78bfa', '#fb923c', '#60a5fa', '#4ade80', '#e879f9', '#f87171', '#2dd4bf'];
function courseColor(name) {
  const names = [...new Set((data?.courses || []).filter((c) => c.active !== false).map((c) => c.name).sort())];
  const i = names.indexOf(name);
  if (i >= 0) return PALETTE[i % PALETTE.length];
  let h = 2166136261;
  for (const ch of String(name || '')) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return PALETTE[h % PALETTE.length];
}
const courseTag = (name) => (name ? `<span class="course-tag"><i style="background:${courseColor(name)};box-shadow:0 0 8px ${courseColor(name)}"></i>${esc(name)}</span>` : '');
const initials = (name) => String(name || '?').split(/\s+/).filter((w) => /^[A-Za-zÀ-ÿ]/.test(w) && w.length > 2).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '•';
function courseTile(name) {
  const c = courseColor(name);
  return `<span class="tile course" style="color:${c};background:${c}22;border-color:${c}44">${esc(initials(name))}</span>`;
}

// ================================================================== priorités (date limite uniquement)
function classify(it, now = Date.now()) {
  const st = data?.stateById?.[it.id];
  if (it.submitted || st?.done) return 'done';
  const due = it.due_at ? Date.parse(it.due_at) : null;
  const end = it.end_at ? Date.parse(it.end_at) : null;
  if (!due) return 'later';
  if (due < now) {
    if (it.kind === 'examen') return 'past';
    const lateOpen = end ? end > now : now - due < 14 * D;
    return lateOpen ? 'urgent' : 'closed';
  }
  if (due - now < settings.urgentHours * H) return 'urgent';
  if (due - now < settings.weekDays * D) return 'week';
  return 'later';
}
const COLOR = { urgent: 'red', week: 'orange', later: '' };

function visibleItems() {
  if (!data) return [];
  const hidden = new Set((data.courses || []).filter((c) => c.hidden).map((c) => c.id));
  return (data.items || []).filter((i) => !i.removed && !(i.course_id && hidden.has(i.course_id)));
}
const byDue = (a, b) => (a.due_at ? Date.parse(a.due_at) : Infinity) - (b.due_at ? Date.parse(b.due_at) : Infinity);

// ================================================================== notes : calculs
const on20 = (g) => (g.points_den > 0 && g.points_num != null ? (g.points_num / g.points_den) * 20 : null);
const scoreColor = (v) => (v == null ? '' : v >= 14 ? 'green' : v >= 10 ? 'orange' : 'red');

function courseAverages(grades) {
  const by = new Map();
  for (const g of grades) {
    if (!by.has(g.course_id)) by.set(g.course_id, { id: g.course_id, name: g.course_name, items: [], final: null });
    const c = by.get(g.course_id);
    if (g.kind === 'final') c.final = g;
    else if (g.kind === 'item' && on20(g) != null) c.items.push(g);
  }
  const out = [];
  for (const c of by.values()) {
    let avg = null, approx = false, share = null;
    if (c.final && on20(c.final) != null) avg = on20(c.final);
    else if (c.items.length) {
      const w = c.items.filter((g) => g.weighted_den > 0 && g.weighted_num != null);
      if (w.length) {
        const n = w.reduce((s, g) => s + g.weighted_num, 0), d = w.reduce((s, g) => s + g.weighted_den, 0);
        avg = (n / d) * 20; share = d; approx = w.length < c.items.length;
      } else {
        avg = c.items.reduce((s, g) => s + on20(g), 0) / c.items.length; approx = true;
      }
    }
    if (avg != null) out.push({ ...c, avg, approx, share, count: c.items.length });
  }
  return out.sort((a, b) => b.avg - a.avg);
}

function generalAverage(courses) {
  if (!courses.length) return null;
  const coef = (id) => Number((data?.courses || []).find((c) => c.id === id)?.coef ?? 1) || 1;
  const n = courses.reduce((s, c) => s + c.avg * coef(c.id), 0), d = courses.reduce((s, c) => s + coef(c.id), 0);
  return d ? n / d : null;
}

function gradeStats() {
  const hidden = new Set((data?.courses || []).filter((c) => c.hidden).map((c) => c.id));
  const all = (data?.grades || []).filter((g) => !g.removed && !hidden.has(g.course_id));
  const items = all.filter((g) => g.kind === 'item' && on20(g) != null)
    .sort((a, b) => Date.parse(a.modified_at || 0) - Date.parse(b.modified_at || 0));
  const courses = courseAverages(all);
  const general = generalAverage(courses);
  // Évolution de la moyenne générale au fil des notes
  const timeline = [];
  items.forEach((g, i) => {
    const v = generalAverage(courseAverages(items.slice(0, i + 1)));
    if (v != null) timeline.push({ t: g.modified_at, v });
  });
  const prev = timeline.length > 1 ? timeline[timeline.length - 2].v : null;
  const best = items.reduce((m, g) => (!m || on20(g) > on20(m) ? g : m), null);
  return { all, items, courses, general, timeline, delta: prev != null && general != null ? general - prev : null, best };
}

// ================================================================== graphiques SVG
function smoothPath(pts) {
  if (pts.length < 2) return '';
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

function areaChart(series, { w = 340, h = 130, id = 'g1' } = {}) {
  if (series.length < 2) return '<p class="caption">La courbe apparaîtra dès la 2ᵉ note.</p>';
  const vals = series.map((p) => p.v);
  let lo = Math.max(0, Math.floor(Math.min(...vals) - 1)), hi = Math.min(20, Math.ceil(Math.max(...vals) + 1));
  if (hi - lo < 2) { lo = Math.max(0, lo - 1); hi = Math.min(20, hi + 1); }
  const pad = 6, bottom = h - 18;
  const x = (i) => pad + (i / (series.length - 1)) * (w - pad * 2);
  const y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (bottom - pad);
  const pts = series.map((p, i) => [x(i), y(p.v)]);
  const line = smoothPath(pts);
  const last = pts[pts.length - 1];
  const ticks = [...new Set([0, Math.floor((series.length - 1) / 2), series.length - 1])];
  return `
  <svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Évolution de la moyenne">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8b8cf8" stop-opacity=".45"/><stop offset="1" stop-color="#8b8cf8" stop-opacity="0"/></linearGradient></defs>
    ${[lo, (lo + hi) / 2, hi].map((v) => `<line class="grid" x1="${pad}" x2="${w - pad}" y1="${y(v)}" y2="${y(v)}"/><text class="lbl" x="${w - pad}" y="${y(v) - 4}" text-anchor="end">${num(v, 0)}</text>`).join('')}
    <path d="${line} L${last[0].toFixed(1)},${bottom} L${pts[0][0].toFixed(1)},${bottom} Z" fill="url(#${id})"/>
    <path class="line" d="${line}"/>
    <circle class="halo" cx="${last[0]}" cy="${last[1]}" r="9"/><circle class="pt" cx="${last[0]}" cy="${last[1]}" r="4"/>
    ${ticks.map((i) => `<text class="lbl" x="${x(i)}" y="${h - 3}" text-anchor="${i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle'}">${esc(series[i].t ? fmtShort.format(new Date(series[i].t)) : '')}</text>`).join('')}
  </svg>`;
}

// ================================================================== données
async function load() {
  if (loading) return;
  loading = true;
  try {
    if (DEMO) {
      // Aperçu local : tes vraies données si app/preview-data.json existe (jamais publié), sinon données fictives.
      data = await fetch('preview-data.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null) || demoData();
    } else {
      const [it, st, co, cs, gr, se] = await Promise.all([
        sb.from('items').select('*').eq('removed', false),
        sb.from('item_state').select('*'),
        sb.from('courses').select('id,name,hidden,coef,active'),
        sb.from('collector_status').select('*').eq('id', 1).maybeSingle(),
        sb.from('grades').select('*').eq('removed', false),
        sb.from('settings').select('*').eq('id', 1).maybeSingle(),
      ]);
      for (const r of [it, st, co, cs]) if (r.error) throw r.error;
      data = {
        items: it.data,
        grades: gr.error ? [] : gr.data,
        stateById: Object.fromEntries(st.data.map((s) => [s.item_id, s])),
        courses: co.data,
        status: cs.data || {},
        settings: se.error ? null : se.data,
        fetchedAt: new Date().toISOString(),
      };
      localStorage.setItem(CACHE_KEY, JSON.stringify(data));
    }
    offline = false;
  } catch (e) {
    console.warn('Chargement impossible', e);
    offline = true;
  } finally {
    loading = false;
    render();
  }
}

// ================================================================== écrans
function topBar() {
  const st = data?.status || {};
  const last = [st.last_api_success, st.last_ical_success].filter(Boolean).sort().pop();
  const apiStale = !st.last_api_success || Date.now() - Date.parse(st.last_api_success) > H;
  let cls = '', text = `Mis à jour <b>${esc(ago(last))}</b>`;
  if (offline) { cls = 'warn'; text = 'Hors ligne'; }
  else if (st.needs_human) { cls = 'bad'; text = 'Reconnexion nécessaire'; }
  else if (apiStale && st.last_ical_success) { cls = 'warn'; text = 'Calendrier seul'; }
  else if (apiStale) { cls = 'bad'; text = 'Collecteur en panne'; }
  return `
    <div class="top">
      <div class="brand"><img src="icons/apple-touch-icon.png" alt=""><div><b>Mes Rendus</b><small>${esc(fmtDay.format(new Date()).replace(/^./, (c) => c.toUpperCase()))}</small></div></div>
      <span class="chip ${cls}"><span class="led"></span>${text}</span>
    </div>`;
}

function rowHtml(it, bucket) {
  const due = it.due_at ? Date.parse(it.due_at) : null;
  const right = due
    ? `<span class="pill ${COLOR[bucket] || ''}">${esc(countdown(due - Date.now()))}</span><span>${esc(dateStr(it.due_at))}</span>`
    : '<span class="pill">sans date</span>';
  return `
    <a class="row" href="#/item/${encodeURIComponent(it.id)}">
      ${tile(it.kind)}
      <span class="main"><div class="t">${esc(it.title)}</div><div class="m">${courseTag(it.course_name) || esc(KIND[it.kind])}</div></span>
      <span class="r">${right}</span>
    </a>`;
}

function deadlineCard(it) {
  const b = classify(it);
  const due = Date.parse(it.due_at);
  const ms = due - Date.now();
  const start = Date.parse(it.open_at || it.first_seen || '') || due - 14 * D;
  const progress = Math.min(100, Math.max(4, ((Date.now() - start) / Math.max(1, due - start)) * 100));
  const parts = countdownParts(ms).map(([v, u]) => `${v}<span class="unit"> ${u}</span>`).join(' ');
  return `
    <a class="card dl ${b}" href="#/item/${encodeURIComponent(it.id)}">
      <div class="dl-head">${tile(it.kind)}<div><small>${esc(it.course_name || KIND[it.kind])}</small><div class="t">${esc(it.title)}</div></div></div>
      <div class="dl-label">${ms >= 0 ? 'Temps restant' : 'En retard depuis'}</div>
      <div class="dl-value">${parts}</div>
      <div class="dl-foot"><span class="pill ${COLOR[b] || ''}">${esc(jLabel(ms))}</span><span>${esc(dateStr(it.due_at))}</span></div>
      <div class="bar ${COLOR[b] || ''}"><i style="width:${progress.toFixed(0)}%"></i></div>
    </a>`;
}

function viewHome() {
  const groups = { urgent: [], week: [], later: [] };
  let doneCount = 0;
  for (const it of visibleItems()) {
    const b = classify(it);
    if (groups[b]) groups[b].push(it);
    if (b === 'done') doneCount++;
  }
  Object.values(groups).forEach((l) => l.sort(byDue));
  const next = [...groups.urgent, ...groups.week, ...groups.later].filter((i) => i.due_at).slice(0, 6);
  const gs = gradeStats();
  const tick = [
    `<span><i class="dot red"></i>À rendre <b>${groups.urgent.length}</b></span>`,
    `<span><i class="dot orange"></i>Cette semaine <b>${groups.week.length}</b></span>`,
    `<span><i class="dot"></i>Plus tard <b>${groups.later.length}</b></span>`,
    `<span><i class="dot green"></i>Rendus <b>${doneCount}</b></span>`,
    gs.general != null ? `<span><i class="dot accent"></i>Moyenne <b>${num(gs.general, 2)}/20</b></span>` : '',
    ...next.slice(0, 3).map((i) => `<span><i class="dot ${COLOR[classify(i)] || ''}"></i>${esc(i.title)} <b>${esc(jLabel(Date.parse(i.due_at) - Date.now()))}</b></span>`),
  ].join('');

  const section = (key, title, dot, emptyText) => `
    <div class="card list">
      <div class="list-head"><span class="dot ${dot}"></span><b>${title}</b><span class="pill ${dot}">${groups[key].length}</span></div>
      ${groups[key].length ? groups[key].map((i) => rowHtml(i, key)).join('') : `<div class="empty">${emptyText}</div>`}
    </div>`;

  const name = firstName();
  const n = groups.urgent.length;
  return topBar()
    + `<p class="hello">${name ? `Bonjour ${esc(name)} 👋` : 'Bonjour 👋'}</p>
       <h1>${n ? `${n} rendu${n > 1 ? 's' : ''} <span class="dim">urgent${n > 1 ? 's' : ''}</span>` : 'Rien d\'urgent <span class="dim">pour l\'instant</span>'}</h1>
       <div class="ticker"><div class="ticker-track">${tick}${tick}</div></div>
       ${next.length ? `<div class="sec-head"><div><div class="kicker"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>En direct</div><h2>Prochaines échéances</h2></div></div>
       <div class="carousel">${next.map(deadlineCard).join('')}</div>` : ''}
       <div class="sec-head"><div><div class="kicker">Par priorité</div><h2>Vue d'ensemble</h2></div></div>`
    + section('urgent', 'À rendre absolument', 'red', 'Rien d\'urgent 🎉')
    + section('week', 'Cette semaine', 'orange', 'Rien cette semaine.')
    + section('later', 'Peut attendre', '', 'Rien pour plus tard.');
}

function gradeRow(g) {
  const v = on20(g);
  return `
    <div class="row">
      ${courseTile(g.course_name)}
      <span class="main"><div class="t">${esc(g.name)}</div><div class="m">${esc(g.course_name || '')}</div></span>
      <span class="r"><span class="pill ${scoreColor(v)}">${num(v, 1)} /20</span><span>${g.modified_at ? esc(fmtShort.format(new Date(g.modified_at))) : ''}</span></span>
    </div>`;
}

function viewNotes() {
  const gs = gradeStats();
  if (!gs.items.length) {
    return topBar() + '<p class="hello">Résultats</p><h1>Mes notes</h1><div class="card pad"><p class="caption" style="margin:0">Aucune note publiée pour l\'instant. Elles apparaîtront ici dès que Brightspace les publiera.</p></div>';
  }
  const delta = gs.delta != null && Math.abs(gs.delta) >= 0.005
    ? `<span class="pill ${gs.delta > 0 ? 'green' : 'red'}">${gs.delta > 0 ? '↗ +' : '↘ '}${num(gs.delta, 2)}</span>` : '';
  const bins = [[0, 8], [8, 10], [10, 12], [12, 14], [14, 16], [16, 18], [18, 20.01]];
  const counts = bins.map(([a, b]) => gs.items.filter((g) => on20(g) >= a && on20(g) < b).length);
  const maxC = Math.max(1, ...counts);
  const latest = [...gs.items].reverse().slice(0, 8);
  const anyApprox = gs.courses.some((c) => c.approx);

  return topBar()
    + `<p class="hello">Résultats</p><h1>Mes notes</h1>
    <div class="card pad">
      <div class="kicker">Moyenne générale · ${gs.courses.length} cours</div>
      <div class="hero-num"><span class="big">${num(gs.general, 2)}</span><span class="unit">/20</span>${delta}</div>
      ${areaChart(gs.timeline, { id: 'gen' })}
    </div>
    <div class="stats">
      <div class="card stat"><small>Notes reçues</small><b>${gs.items.length}</b></div>
      <div class="card stat"><small>Meilleure</small><b>${num(on20(gs.best), 1)}<span>/20</span></b></div>
      <div class="card stat"><small>Cours notés</small><b>${gs.courses.length}</b></div>
    </div>

    <div class="sec-head"><div><div class="kicker">Détail</div><h2>Par cours</h2></div></div>
    <div class="card list">
      ${gs.courses.map((c) => `
        <a class="row" href="#/cours/${encodeURIComponent(c.id)}">
          ${courseTile(c.name)}
          <span class="main"><div class="t">${esc(c.name)}</div>
            <div class="m">${c.count} note${c.count > 1 ? 's' : ''}${c.approx ? ' · approx.' : ''}</div></span>
          <span class="avg"><b>${num(c.avg, 2)}<span> /20</span></b><span class="bar ${scoreColor(c.avg)}"><i style="width:${(c.avg / 20) * 100}%"></i></span></span>
        </a>`).join('')}
    </div>
    ${anyApprox ? '<p class="caption">« approx. » : certaines pondérations ne sont pas publiées, la moyenne est estimée.</p>' : ''}

    <div class="sec-head"><div><div class="kicker">Statistiques</div><h2>Répartition</h2></div></div>
    <div class="card pad"><div class="hist">
      ${counts.map((n, i) => `<div><em>${n || ''}</em><i class="${n ? '' : 'zero'}" style="height:${(n / maxC) * 80 + 3}%"></i><small>${bins[i][0]}${i === bins.length - 1 ? '+' : ''}</small></div>`).join('')}
    </div></div>

    <div class="sec-head"><div><div class="kicker">Récent</div><h2>Dernières notes</h2></div></div>
    <div class="card list">${latest.map(gradeRow).join('')}</div>`;
}

function viewCourse(id) {
  const gs = gradeStats();
  const c = gs.courses.find((x) => x.id === id);
  if (!c) return backBtn() + '<p class="empty">Cours introuvable.</p>';
  const items = c.items.slice().sort((a, b) => Date.parse(a.modified_at || 0) - Date.parse(b.modified_at || 0));
  const series = items.map((g, i) => ({ t: g.modified_at, v: courseAverages(items.slice(0, i + 1))[0]?.avg })).filter((p) => p.v != null);
  return backBtn()
    + `<div class="detail-head">${courseTile(c.name)}<div><div class="kicker">Cours</div><h2>${esc(c.name)}</h2></div></div>
    <div class="card pad">
      <div class="kicker">Moyenne du cours${c.approx ? ' · approx.' : ''}</div>
      <div class="hero-num"><span class="big">${num(c.avg, 2)}</span><span class="unit">/20</span></div>
      ${areaChart(series, { id: 'crs' })}
    </div>
    <div class="label">${items.length} note${items.length > 1 ? 's' : ''}</div>
    <div class="card list">${items.slice().reverse().map(gradeRow).join('')}</div>`;
}

function viewDone() {
  const items = visibleItems();
  const done = items.filter((i) => classify(i) === 'done').sort((a, b) => byDue(b, a));
  const closed = items.filter((i) => ['closed', 'past'].includes(classify(i))).sort((a, b) => byDue(b, a));
  const list = (arr, label, cls) => (arr.length ? arr.map((i) => `
      <a class="row" href="#/item/${encodeURIComponent(i.id)}">
        ${tile(i.kind)}
        <span class="main"><div class="t">${esc(i.title)}</div><div class="m">${courseTag(i.course_name) || esc(KIND[i.kind])}</div></span>
        <span class="r"><span class="pill ${cls}">${esc(label(i))}</span><span>${esc(i.due_at ? fmtShort.format(new Date(i.due_at)) : '')}</span></span>
      </a>`).join('') : '<div class="empty">Rien pour l\'instant.</div>');
  return topBar()
    + `<p class="hello">Historique</p><h1>Terminé</h1>
    <div class="card list"><div class="list-head"><span class="dot green"></span><b>Rendu / fait</b><span class="pill green">${done.length}</span></div>
      ${list(done, (i) => (i.submitted ? 'Rendu' : 'Fait'), 'green')}</div>
    <div class="card list"><div class="list-head"><span class="dot"></span><b>Échéance passée</b><span class="pill">${closed.length}</span></div>
      ${list(closed, (i) => (i.kind === 'examen' ? 'Passé' : 'Non rendu'), '')}</div>`;
}

const backBtn = () => '<button class="back" onclick="history.length > 1 ? history.back() : (location.hash = \'#/\')">‹ Retour</button>';

function viewItem(id) {
  const it = (data?.items || []).find((i) => i.id === id);
  if (!it) return backBtn() + '<p class="empty">Élément introuvable.</p>';
  const b = classify(it);
  const status = { done: it.submitted ? 'Rendu' : 'Fait', urgent: 'À rendre absolument', week: 'Cette semaine', later: 'Peut attendre', closed: 'Clos, non rendu', past: 'Passé' }[b];
  const pc = { done: 'green', urgent: 'red', week: 'orange' }[b] || '';
  const rows = [
    ['Statut', `<span class="pill ${pc}">${esc(status)}</span>`],
    it.open_at && ['Ouverture', esc(dateStr(it.open_at))],
    ['Date limite', esc(it.due_at ? dateStr(it.due_at) : 'Aucune')],
    it.due_at && b !== 'done' && ['Compte à rebours', esc(countdown(Date.parse(it.due_at) - Date.now()))],
    it.end_at && it.end_at !== it.due_at && ['Fin du dépôt', esc(dateStr(it.end_at))],
    it.meta?.timeLimitMin && ['Durée', `${esc(it.meta.timeLimitMin)} min`],
    it.meta?.attempts && ['Tentatives', esc(it.meta.attempts)],
    it.submitted === null && b !== 'done' && ['Rendu détecté ?', 'Inconnu (calendrier)'],
  ].filter(Boolean);
  return `<div class="detail">${backBtn()}
      <div class="detail-head">${tile(it.kind, true)}<div><div class="kicker">${esc(KIND[it.kind])}</div>${courseTag(it.course_name)}</div></div>
      <h1>${esc(it.title)}</h1>
      <div class="card list kv">${rows.map(([k, v]) => `<div class="row"><span class="k">${esc(k)}</span><span class="v">${v}</span></div>`).join('')}</div>
      ${it.url ? `<a class="btn" href="${esc(it.url)}" target="_blank" rel="noopener">Ouvrir sur Brightspace ↗</a>` : ''}
      ${it.description ? `<div class="label">Consignes</div><div class="card pad prose">${esc(it.description)}</div>` : ''}
      <p class="caption">Marquer comme fait, reporter un rappel : bientôt (phase 3).</p>
    </div>`;
}

function viewSettings() {
  const st = data?.status || {};
  const c = st.counts || {};
  const line = (k, v) => `<div class="row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`;
  return topBar()
    + `<p class="hello">Configuration</p><h1>Réglages</h1>
       <div class="label">État du collecteur</div>
       <div class="card list kv">
         ${line('Brightspace (API)', ago(st.last_api_success))}
         ${line('Calendrier (iCal)', ago(st.last_ical_success))}
         ${line('Dernier passage', ago(st.last_attempt))}
         ${line('Éléments suivis', c.items ?? '—')}
         ${line('Notes suivies', c.grades ?? '—')}
         ${line('Cours suivis', c.courses ?? '—')}
       </div>
       ${st.last_error ? `<p class="caption">Dernière erreur (${esc(ago(st.last_error_at))}) : ${esc(st.last_error)}</p>` : ''}
       ${st.needs_human ? '<p class="caption">⚠️ Microsoft demande une vérification. Sur ton Mac, lance <b>npm run relogin</b> dans le dossier du projet (voir GUIDE.md).</p>' : ''}
       <div class="label">Notifications</div>
       <div class="card pad" id="notif-box"><p class="caption" style="margin:0">Vérification…</p></div>
       <div class="card list kv" style="margin-top:12px">
         <div class="row"><span class="k">Relance avant échéance</span>
           <select id="remind" class="select" ${DEMO || !data?.settings ? 'disabled' : ''}>
             ${[1, 2, 3, 5, 7, 10, 14].map((d) => `<option value="${d}" ${(data?.settings?.remind_days ?? 7) === d ? 'selected' : ''}>${d === 1 ? '1 jour' : `${d} jours`}</option>`).join('')}
           </select></div>
       </div>
       <p class="caption">Tu es prévenu : nouveau devoir, quiz ou examen · date modifiée · nouvelle note · relance avant chaque échéance · robot en panne depuis plus d'1 h ou reconnexion Microsoft nécessaire.</p>
       ${DEMO ? '' : '<button class="btn danger" id="logout">Se déconnecter</button>'}
       <p class="caption">Mes Rendus · données privées, visibles par toi seul.</p>`;
}

// ================================================================== notifications push
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64ToBytes(b64) {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function saveSubscription(sub) {
  const j = sub.toJSON();
  const { error } = await sb.from('push_subscriptions').upsert({
    endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
    device: /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Navigateur',
  });
  if (error) throw error;
}

async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return paintNotifBox('Autorisation refusée. Réglages iPhone → Notifications → Mes Rendus → Autoriser.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription())
    || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC_KEY) });
  await saveSubscription(sub);
  paintNotifBox();
}

async function testPush() {
  // 1) Demande au robot en ligne (la vraie preuve : arrive même app fermée)
  const { error } = await sb.from('push_requests').insert({ created_at: new Date().toISOString() });
  // 2) Notification locale immédiate (peut être refusée par iOS quand l'app est au premier plan : sans gravité)
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification('🔔 Test immédiat', { body: "L'affichage des notifications fonctionne sur cet appareil.", icon: 'icons/icon-192.png' });
  } catch { /* ignoré */ }
  paintNotifBox(error ? `Test en ligne impossible : ${error.message}` : 'Demande envoyée : le robot en ligne t\'enverra une notification à son prochain passage, même app fermée.');
}

async function paintNotifBox(msg = '') {
  const box = document.getElementById('notif-box');
  if (!box) return;
  const note = msg ? `<p class="caption">${esc(msg)}</p>` : '';
  if (DEMO) { box.innerHTML = '<p class="caption" style="margin:0">Indisponible en aperçu.</p>'; return; }
  if (!isStandalone() && /iPhone|iPad/.test(navigator.userAgent)) {
    box.innerHTML = '<p class="caption" style="margin:0">Sur iPhone, les notifications ne marchent que depuis l\'app installée : Safari → Partager → <b>Sur l\'écran d\'accueil</b>, puis ouvre-la depuis l\'icône.</p>';
    return;
  }
  if (!pushSupported()) { box.innerHTML = '<p class="caption" style="margin:0">Ce navigateur ne gère pas les notifications push.</p>'; return; }
  const sub = Notification.permission === 'granted' ? await currentSubscription().catch(() => null) : null;
  if (sub) {
    saveSubscription(sub).catch(() => {}); // garde l'abonnement à jour côté serveur
    box.innerHTML = `<div class="notif-on"><span class="pill green">● Activées</span><span class="caption" style="margin:0">sur cet appareil</span></div>
      <button class="btn ghost" id="push-test" style="margin-top:12px">Envoyer une notification test</button>${note}`;
    document.getElementById('push-test').onclick = (e) => { e.target.disabled = true; testPush().catch((err) => paintNotifBox(err.message)); };
  } else if (Notification.permission === 'denied') {
    box.innerHTML = '<p class="caption" style="margin:0">Notifications bloquées. Réglages iPhone → Notifications → Mes Rendus → Autoriser, puis reviens ici.</p>';
  } else {
    box.innerHTML = `<p class="caption" style="margin:0 0 12px">Reçois une alerte pour chaque nouveauté, même app fermée.</p>
      <button class="btn" id="push-on">Activer les notifications</button>${note}`;
    document.getElementById('push-on').onclick = (e) => { e.target.disabled = true; enablePush().catch((err) => paintNotifBox(err.message)); };
  }
}

function bindSettings() {
  paintNotifBox();
  const sel = document.getElementById('remind');
  if (sel) sel.onchange = async () => {
    const v = Number(sel.value);
    const { error } = await sb.from('settings').update({ remind_days: v, updated_at: new Date().toISOString() }).eq('id', 1);
    if (!error && data?.settings) data.settings.remind_days = v;
  };
}

// ================================================================== connexion (code par e-mail)
function viewLogin(error = '') {
  const email = localStorage.getItem('mr-email') || '';
  $tabbar.hidden = true;
  $app.innerHTML = `
    <div class="login view">
      <img src="icons/apple-touch-icon.png" alt="">
      <h1>Mes Rendus</h1>
      <p>Connecte-toi une seule fois : l'app s'en souviendra.</p>
      <form id="f-login">
        <input class="field" type="email" id="email" autocomplete="username" placeholder="prenom.nom@…" value="${esc(email)}" required>
        <input class="field" type="password" id="pw" autocomplete="current-password" placeholder="Mot de passe de l'app" required>
        <button class="btn" type="submit">Se connecter</button>
      </form>
      ${error ? `<div class="error">${esc(error)}</div>` : ''}
    </div>`;

  document.getElementById('f-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const em = document.getElementById('email').value.trim().toLowerCase();
    localStorage.setItem('mr-email', em);
    e.submitter.disabled = true;
    const { data: d, error: err } = await sb.auth.signInWithPassword({ email: em, password: document.getElementById('pw').value });
    if (err) return viewLogin(/invalid/i.test(err.message) ? 'E-mail ou mot de passe incorrect.' : err.message);
    session = d.session;
    route();
    load();
  });
}

// ================================================================== navigation
function render() {
  if (!DEMO && !session) return viewLogin();
  $tabbar.hidden = false;
  const hash = location.hash || '#/';
  let html, tab = 'home';
  if (hash.startsWith('#/item/')) { html = viewItem(decodeURIComponent(hash.slice(7))); tab = null; }
  else if (hash.startsWith('#/cours/')) { html = viewCourse(decodeURIComponent(hash.slice(8))); tab = 'notes'; }
  else if (hash === '#/notes') { html = viewNotes(); tab = 'notes'; }
  else if (hash === '#/termine') { html = viewDone(); tab = 'done'; }
  else if (hash === '#/reglages') { html = viewSettings(); tab = 'settings'; }
  else html = viewHome();
  if (!data && !offline) html = topBar() + '<div class="card pad"><p class="caption" style="margin:0">Chargement…</p></div>';
  $app.innerHTML = `<div class="view">${html}</div>`;
  for (const a of $tabbar.querySelectorAll('a')) a.classList.toggle('active', a.dataset.tab === tab);
  if (tab === 'settings') bindSettings();
  document.getElementById('logout')?.addEventListener('click', async () => {
    await sb.auth.signOut();
    localStorage.removeItem(CACHE_KEY);
    session = null; data = null;
    render();
  });
}

function route() { render(); window.scrollTo(0, 0); }
window.addEventListener('hashchange', route);

// Tirer pour rafraîchir
(() => {
  const ptr = document.getElementById('ptr');
  let y0 = null, pulled = false;
  addEventListener('touchstart', (e) => { y0 = window.scrollY <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    pulled = e.touches[0].clientY - y0 > 80;
    ptr.classList.toggle('show', pulled);
  }, { passive: true });
  addEventListener('touchend', async () => {
    if (pulled) {
      ptr.classList.add('spin');
      await load();
      ptr.classList.remove('show', 'spin');
    }
    y0 = null; pulled = false;
  });
})();

document.addEventListener('visibilitychange', () => { if (!document.hidden && (session || DEMO)) load(); });
setInterval(() => { if (!document.hidden && (session || DEMO) && !location.hash.startsWith('#/item/')) render(); }, 60_000);

// ================================================================== démarrage
async function start() {
  if ('serviceWorker' in navigator && !DEMO) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (DEMO) { render(); return load(); }
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    $app.innerHTML = '<div class="login"><h1>Mes Rendus</h1><p>Configuration manquante (config.js).</p></div>';
    return;
  }
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  const { data: s } = await sb.auth.getSession();
  session = s.session;
  sb.auth.onAuthStateChange((_e, s2) => { session = s2; });
  render();
  if (session) load();
}
start();

// ================================================================== données fictives (?demo sans preview-data.json)
function demoData() {
  const t = (h) => new Date(Date.now() + h * H).toISOString();
  const items = [
    { id: 'd1', kind: 'devoir', title: 'Case study — Market entry strategy', course_name: 'Strategic Management', due_at: t(19), submitted: false, url: '#', description: 'Rendre un PDF de 5 pages maximum.' },
    { id: 'd2', kind: 'quiz', title: 'Quiz chapitre 4', course_name: 'Corporate Finance', due_at: t(-5), end_at: t(40), submitted: false },
    { id: 'd3', kind: 'devoir', title: 'Individual reflection paper', course_name: 'Leadership', due_at: t(100), submitted: false },
    { id: 'd4', kind: 'examen', title: 'Final exam', course_name: 'Accounting II', due_at: t(144), submitted: null },
  ];
  const grades = [
    { id: 'g1', kind: 'item', name: 'Midterm', course_id: 'c1', course_name: 'Corporate Finance', points_num: 14, points_den: 20, weighted_num: 7, weighted_den: 10, modified_at: t(-600) },
    { id: 'g2', kind: 'item', name: 'Quiz 1', course_id: 'c2', course_name: 'Leadership', points_num: 17, points_den: 20, weighted_num: 4.25, weighted_den: 5, modified_at: t(-300) },
    { id: 'g3', kind: 'item', name: 'Essay', course_id: 'c1', course_name: 'Corporate Finance', points_num: 16, points_den: 20, weighted_num: 8, weighted_den: 10, modified_at: t(-50) },
  ];
  return { items, grades, stateById: {}, courses: [], status: { last_api_success: t(-0.07), last_ical_success: t(-0.07), last_attempt: t(-0.07), counts: { items: 4, courses: 3 } } };
}
