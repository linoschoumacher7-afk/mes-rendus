// Mes Rendus — app iPhone (PWA). JavaScript simple, sans outil de compilation.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

const DEMO = new URLSearchParams(location.search).has('demo');
const CACHE_KEY = 'mr-cache-v1';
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

// ------------------------------------------------------------------ utilitaires
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const dateStr = (iso) => (iso ? fmtDate.format(new Date(iso)) : '—');
const KIND = { devoir: 'Devoir', quiz: 'Quiz', examen: 'Examen', tache: 'Tâche perso' };

function countdown(ms) {
  const a = Math.abs(ms);
  const d = Math.floor(a / D), h = Math.floor((a % D) / H), m = Math.floor((a % H) / 6e4);
  const s = d ? `${d} j ${h} h` : h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
  return ms >= 0 ? `dans ${s}` : `retard ${s}`;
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

// ------------------------------------------------------------------ priorités (date limite uniquement)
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

function visibleItems() {
  if (!data) return [];
  const hidden = new Set((data.courses || []).filter((c) => c.hidden).map((c) => c.id));
  return (data.items || []).filter((i) => !i.removed && !(i.course_id && hidden.has(i.course_id)));
}

const byDue = (a, b) => (a.due_at ? Date.parse(a.due_at) : Infinity) - (b.due_at ? Date.parse(b.due_at) : Infinity);

// ------------------------------------------------------------------ données
async function load() {
  if (loading) return;
  loading = true;
  try {
    if (DEMO) {
      data = demoData();
    } else {
      const [it, st, co, cs] = await Promise.all([
        sb.from('items').select('*').eq('removed', false),
        sb.from('item_state').select('*'),
        sb.from('courses').select('id,name,hidden,coef,active'),
        sb.from('collector_status').select('*').eq('id', 1).maybeSingle(),
      ]);
      for (const r of [it, st, co, cs]) if (r.error) throw r.error;
      data = {
        items: it.data,
        stateById: Object.fromEntries(st.data.map((s) => [s.item_id, s])),
        courses: co.data,
        status: cs.data || {},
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

// ------------------------------------------------------------------ rendu
function header(title) {
  const st = data?.status || {};
  const last = [st.last_api_success, st.last_ical_success].filter(Boolean).sort().pop();
  const apiStale = !st.last_api_success || Date.now() - Date.parse(st.last_api_success) > H;
  let badge = '';
  if (offline) badge = '<span class="badge warn">Hors ligne</span>';
  else if (st.needs_human) badge = '<span class="badge bad">Reconnexion nécessaire</span>';
  else if (apiStale && st.last_ical_success) badge = '<span class="badge warn">Brightspace injoignable · calendrier seul</span>';
  else if (apiStale) badge = '<span class="badge bad">Collecteur en panne</span>';
  return `
    <div class="eyebrow">${esc(fmtDay.format(new Date()))}</div>
    <h1>${esc(title)}</h1>
    <div class="sub">Mis à jour ${esc(ago(last))} ${badge}</div>`;
}

function rowHtml(it, bucket) {
  const due = it.due_at ? Date.parse(it.due_at) : null;
  const color = bucket === 'urgent' ? 'red' : bucket === 'week' ? 'orange' : '';
  const right = due
    ? `<div class="cd ${color}">${esc(countdown(due - Date.now()))}</div><div>${esc(dateStr(it.due_at))}</div>`
    : '<div>sans date</div>';
  const meta = [KIND[it.kind], it.course_name].filter(Boolean).join(' · ');
  return `
    <a class="row" href="#/item/${encodeURIComponent(it.id)}">
      <span class="main"><div class="t">${esc(it.title)}</div><div class="m">${esc(meta)}</div></span>
      <span class="r">${right}</span>
    </a>`;
}

function viewHome() {
  const groups = { urgent: [], week: [], later: [] };
  for (const it of visibleItems()) {
    const b = classify(it);
    if (groups[b]) groups[b].push(it);
  }
  const sec = (key, title, dot, emptyText) => {
    const list = groups[key].sort(byDue);
    return `
      <section>
        <div class="sec-title"><span class="dot ${dot}"></span>${title}<span class="count">${list.length}</span></div>
        <div class="list">${list.length ? list.map((i) => rowHtml(i, key)).join('') : `<div class="empty">${emptyText}</div>`}</div>
      </section>`;
  };
  return header('À rendre')
    + sec('urgent', 'À rendre absolument', 'red', 'Rien d\'urgent 🎉')
    + sec('week', 'Cette semaine', 'orange', 'Rien cette semaine.')
    + sec('later', 'Peut attendre', '', 'Rien pour plus tard.');
}

function viewDone() {
  const items = visibleItems();
  const done = items.filter((i) => classify(i) === 'done').sort((a, b) => byDue(b, a));
  const closed = items.filter((i) => ['closed', 'past'].includes(classify(i))).sort((a, b) => byDue(b, a));
  const list = (arr, label) => `
    <div class="list">${arr.length ? arr.map((i) => `
      <a class="row" href="#/item/${encodeURIComponent(i.id)}">
        <span class="main"><div class="t">${esc(i.title)}</div><div class="m">${esc([KIND[i.kind], i.course_name].filter(Boolean).join(' · '))}</div></span>
        <span class="r"><div>${esc(label(i))}</div><div>${esc(dateStr(i.due_at))}</div></span>
      </a>`).join('') : '<div class="empty">Rien pour l\'instant.</div>'}</div>`;
  return header('Terminé')
    + `<section><div class="sec-title"><span class="dot green"></span>Rendu / fait<span class="count">${done.length}</span></div>
       ${list(done, (i) => (i.submitted ? 'Rendu' : 'Fait'))}</section>`
    + `<section><div class="sec-title"><span class="dot"></span>Échéance passée<span class="count">${closed.length}</span></div>
       ${list(closed, (i) => (i.kind === 'examen' ? 'Passé' : 'Clos, non rendu'))}</section>`;
}

function viewItem(id) {
  const it = (data?.items || []).find((i) => i.id === id);
  if (!it) return `<button class="back" onclick="history.back()">‹ Retour</button><p class="empty">Élément introuvable.</p>`;
  const b = classify(it);
  const status = { done: it.submitted ? '✅ Rendu' : '✅ Fait', urgent: '🔴 À rendre absolument', week: '🟠 Cette semaine', later: '⚪ Peut attendre', closed: 'Clos, non rendu', past: 'Passé' }[b];
  const rows = [
    ['Type', KIND[it.kind]],
    ['Cours', it.course_name || '—'],
    ['Statut', status],
    it.open_at && ['Ouverture', dateStr(it.open_at)],
    ['Date limite', it.due_at ? `${dateStr(it.due_at)}` : 'Aucune'],
    it.due_at && b !== 'done' && ['Compte à rebours', countdown(Date.parse(it.due_at) - Date.now())],
    it.end_at && it.end_at !== it.due_at && ['Fin du dépôt', dateStr(it.end_at)],
    it.meta?.timeLimitMin && ['Durée', `${it.meta.timeLimitMin} min`],
    it.meta?.attempts && ['Tentatives', String(it.meta.attempts)],
    it.submitted === null && b !== 'done' && ['Rendu détecté ?', 'Inconnu (source calendrier)'],
  ].filter(Boolean);
  return `
    <div class="detail">
      <button class="back" onclick="history.length > 1 ? history.back() : (location.hash = '#/')">‹ Retour</button>
      <div class="eyebrow">${esc(KIND[it.kind])}</div>
      <h1>${esc(it.title)}</h1>
      <div class="list kv">${rows.map(([k, v]) => `<div class="row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join('')}</div>
      ${it.url ? `<a class="btn" href="${esc(it.url)}" target="_blank" rel="noopener">Ouvrir sur Brightspace ↗</a>` : ''}
      ${it.description ? `<div class="group-label">Consignes</div><div class="prose">${esc(it.description)}</div>` : ''}
      <p class="caption">Marquer comme fait, reporter un rappel : bientôt (phase 3).</p>
    </div>`;
}

function viewSettings() {
  const st = data?.status || {};
  const c = st.counts || {};
  const line = (k, v) => `<div class="row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`;
  return header('Réglages')
    + `<div class="group-label">État du collecteur</div>
       <div class="list kv">
         ${line('Brightspace (API)', ago(st.last_api_success))}
         ${line('Calendrier (iCal)', ago(st.last_ical_success))}
         ${line('Dernier passage', ago(st.last_attempt))}
         ${line('Éléments suivis', c.items ?? '—')}
         ${line('Cours suivis', c.courses ?? '—')}
       </div>
       ${st.last_error ? `<p class="caption">Dernière erreur (${esc(ago(st.last_error_at))}) : ${esc(st.last_error)}</p>` : ''}
       ${st.needs_human ? '<p class="caption">⚠️ Microsoft demande une vérification. Sur ton Mac, lance <b>npm run relogin</b> dans le dossier du projet (voir GUIDE.md).</p>' : ''}
       <div class="group-label">Notifications</div>
       <div class="list"><div class="empty">Arrivent en phase 2.</div></div>
       ${DEMO ? '' : '<button class="btn danger" id="logout">Se déconnecter</button>'}
       <p class="caption">Mes Rendus · données privées, visibles par toi seul.</p>`;
}

// ------------------------------------------------------------------ connexion (code à 6 chiffres par e-mail)
function viewLogin(step = 'email', error = '') {
  const email = localStorage.getItem('mr-email') || '';
  $tabbar.hidden = true;
  $app.innerHTML = `
    <div class="login">
      <img src="icons/apple-touch-icon.png" alt="">
      <h1>Mes Rendus</h1>
      ${step === 'email' ? `
        <p>Entre ton adresse e-mail pour recevoir un code de connexion.</p>
        <form id="f-email">
          <input class="field" type="email" id="email" autocomplete="email" placeholder="prenom.nom@…" value="${esc(email)}" required>
          <button class="btn" type="submit">Recevoir un code</button>
        </form>` : `
        <p>Code envoyé à <b>${esc(email)}</b>.<br>Regarde aussi dans les courriers indésirables.</p>
        <form id="f-code">
          <input class="field code" id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="••••••" required>
          <button class="btn" type="submit">Valider</button>
          <button class="btn secondary" type="button" id="restart">Changer d'adresse</button>
        </form>`}
      ${error ? `<div class="error">${esc(error)}</div>` : ''}
    </div>`;

  document.getElementById('f-email')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const em = document.getElementById('email').value.trim().toLowerCase();
    localStorage.setItem('mr-email', em);
    e.submitter.disabled = true;
    const { error: err } = await sb.auth.signInWithOtp({ email: em, options: { shouldCreateUser: false } });
    if (err) return viewLogin('email', err.message.includes('Signups not allowed') ? 'Adresse non autorisée.' : err.message);
    viewLogin('code');
  });
  document.getElementById('f-code')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    e.submitter.disabled = true;
    const { data: d, error: err } = await sb.auth.verifyOtp({ email, token: document.getElementById('code').value.trim(), type: 'email' });
    if (err) return viewLogin('code', 'Code incorrect ou expiré.');
    session = d.session;
    route();
    load();
  });
  document.getElementById('restart')?.addEventListener('click', () => viewLogin('email'));
}

// ------------------------------------------------------------------ navigation
function render() {
  if (!DEMO && !session) return viewLogin();
  $tabbar.hidden = false;
  const hash = location.hash || '#/';
  let html, tab = 'home';
  if (hash.startsWith('#/item/')) { html = viewItem(decodeURIComponent(hash.slice(7))); tab = null; }
  else if (hash === '#/termine') { html = viewDone(); tab = 'done'; }
  else if (hash === '#/reglages') { html = viewSettings(); tab = 'settings'; }
  else html = viewHome();
  if (!data && !offline) html = header('À rendre') + '<div class="list"><div class="empty">Chargement…</div></div>';
  $app.innerHTML = html;
  for (const a of $tabbar.querySelectorAll('a')) a.classList.toggle('active', a.dataset.tab === tab);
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

// Rafraîchir quand on revient dans l'app, et le compte à rebours chaque minute
document.addEventListener('visibilitychange', () => { if (!document.hidden && (session || DEMO)) load(); });
setInterval(() => { if (!document.hidden && (session || DEMO)) render(); }, 60_000);

// ------------------------------------------------------------------ démarrage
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

// ------------------------------------------------------------------ données de démonstration (?demo)
function demoData() {
  const t = (h) => new Date(Date.now() + h * H).toISOString();
  const items = [
    { id: 'd1', kind: 'devoir', title: 'Case study — Market entry strategy', course_name: 'Strategic Management', due_at: t(19), submitted: false, url: '#', description: 'Rendre un PDF de 5 pages maximum.\nTravail en groupe de 4.' },
    { id: 'd2', kind: 'quiz', title: 'Quiz chapitre 4', course_name: 'Corporate Finance', due_at: t(-5), end_at: t(40), submitted: false, meta: { attempts: 2, timeLimitMin: 30 } },
    { id: 'd3', kind: 'devoir', title: 'Individual reflection paper', course_name: 'Leadership', due_at: t(4 * 24 + 6), submitted: false },
    { id: 'd4', kind: 'examen', title: 'Final exam', course_name: 'Accounting II', due_at: t(6 * 24), submitted: null },
    { id: 'd5', kind: 'devoir', title: 'Group project — Final deck', course_name: 'Marketing', due_at: t(16 * 24), submitted: false },
    { id: 'd6', kind: 'tache', title: 'Réunion BDS', course_name: null, due_at: null, submitted: false },
    { id: 'd7', kind: 'devoir', title: 'Problem set 3', course_name: 'Microeconomics', due_at: t(-50), submitted: true },
  ];
  return { items, stateById: {}, courses: [], status: { last_api_success: t(-0.07), last_ical_success: t(-0.07), last_attempt: t(-0.07), counts: { items: 7, courses: 6 } } };
}
