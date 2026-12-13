// Collecteur « Mes Rendus » — lancé toutes les 10 min par GitHub Actions.
//   node collector/index.js            → mode normal (écrit dans Supabase)
//   --dry      : n'écrit rien en base, affiche le résultat (test local)
//   --headed   : montre la fenêtre du navigateur pendant la connexion
//   --debug    : enregistre les réponses brutes de l'API dans ./debug (local uniquement)
//   --relogin  : connexion manuelle sur le Mac (si Microsoft demande une vérification)
import { Brightspace, SessionExpiredError } from './brightspace.js';
import { login, NeedsHumanError, BadCredentialsError } from './login.js';
import { fetchIcal, EXAM_RE } from './ical.js';
import { courseGrades } from './grades.js';
import { createDb, sessionStore } from './db.js';
import { fingerprint } from './crypto.js';
import { plainText, refFromUrl, row, dedupeIcal, priority, norm } from './normalize.js';
import { log, logPrivate, IS_CI } from './log.js';
import { itemEvents, reminderEvents, gradeEvents, healthEvents, sendAll } from './notify.js';

const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry');
const HEADED = args.has('--headed');
const RELOGIN = args.has('--relogin');
const DEBUG = args.has('--debug') && !IS_CI;
const FORCE_LOGIN = process.env.FORCE_LOGIN === '1' || RELOGIN;

const cfg = {
  base: (process.env.BRIGHTSPACE_URL || '').replace(/\/+$/, ''),
  email: process.env.BRIGHTSPACE_EMAIL || '',
  password: process.env.BRIGHTSPACE_PASSWORD || '',
  ical: process.env.BRIGHTSPACE_ICAL_URL || '',
};

const NOW = new Date();
const DAY = 864e5;

// ---------------------------------------------------------------- session / connexion
async function getClient({ db, store, status }) {
  let state = await store.load().catch(() => null);
  if (state && !FORCE_LOGIN) {
    const bs = new Brightspace({ base: cfg.base, storageState: state, debugDir: DEBUG ? 'debug' : null });
    try {
      await bs.init();
      return { bs, relogged: false };
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) throw e;
      log('Session expirée → reconnexion nécessaire');
    }
  }

  if (!cfg.email || !cfg.password) throw new Error('BRIGHTSPACE_EMAIL / BRIGHTSPACE_PASSWORD manquants');
  const fp = fingerprint(cfg.email, cfg.password);
  if (db && !RELOGIN) {
    if ((await db.getVault('bad_cred_fp')) === fp) {
      throw new BadCredentialsError('Ce mot de passe a déjà été refusé : mets à jour le secret BRIGHTSPACE_PASSWORD.');
    }
    if (!FORCE_LOGIN && status.login_blocked_until && new Date(status.login_blocked_until) > NOW) {
      throw new NeedsHumanError('Vérification Microsoft en attente (nouvel essai automatique plus tard).');
    }
  }

  try {
    state = await login({ ...cfg, storageState: state, headed: HEADED, interactive: RELOGIN, debugDir: IS_CI ? null : 'debug' });
  } catch (e) {
    if (e instanceof BadCredentialsError && db) await db.setVault('bad_cred_fp', fp);
    throw e;
  }
  await store.save(state);
  if (db) await db.setVault('bad_cred_fp', '');
  const bs = new Brightspace({ base: cfg.base, storageState: state, debugDir: DEBUG ? 'debug' : null });
  await bs.init();
  return { bs, relogged: true };
}

// ---------------------------------------------------------------- collecte via l'API
function isCurrent(c) {
  const start = c.start_at ? new Date(c.start_at).getTime() : null;
  const end = c.end_at ? new Date(c.end_at).getTime() : null;
  return (!end || end > NOW - 21 * DAY) && (!start || start < NOW.getTime() + 30 * DAY);
}

async function collectApi(bs, { prevById, courseCache }) {
  // 1) Cours
  const enr = await bs.enrollments();
  const courses = [];
  for (const e of enr) {
    if (e.Access?.IsActive === false || e.Access?.CanAccess === false) continue;
    const id = String(e.OrgUnit.Id);
    const name = String(e.OrgUnit.Name || '').replace(/\s+/g, ' ').trim();
    const cached = courseCache.get(id);
    let c;
    if (cached && NOW - new Date(cached.fetched_at) < 7 * DAY) {
      c = { ...cached, name, code: e.OrgUnit.Code };
    } else {
      const info = await bs.course(id);
      c = {
        id, name, code: e.OrgUnit.Code ?? null,
        start_at: info?.StartDate ?? null, end_at: info?.EndDate ?? null,
        hidden: cached?.hidden ?? false, coef: cached?.coef ?? 1,
        item_count: cached?.item_count ?? null, scanned_at: cached?.scanned_at ?? null,
        fetched_at: NOW.toISOString(),
      };
      if (info && info.IsActive === false) c.end_at = c.end_at ?? new Date(0).toISOString();
    }
    c.active = isCurrent(c);
    courses.push(c);
  }
  const followed = courses.filter((c) => c.active && !c.hidden);

  // 2) Devoirs et quiz par cours
  const items = [];
  const grades = [];
  const scanned = new Set();
  const toCheck = [];
  let forbidden = 0;
  for (const c of followed) {
    // Cours sans aucun devoir/quiz : revérifié une fois par heure seulement (moins de requêtes).
    if (c.item_count === 0 && !c.grade_count && c.scanned_at && NOW - new Date(c.scanned_at) < 36e5) continue;
    scanned.add(c.id);
    const before = items.length;
    const folders = await bs.dropboxFolders(c.id);
    if (folders === null) forbidden++;
    for (const f of folders || []) {
      if (f.IsHidden) continue;
      const due = f.DueDate || null;
      const end = f.Availability?.EndDate || null;
      const start = f.Availability?.StartDate || null;
      const closeAt = new Date(end || due || NOW).getTime();
      if (NOW - closeAt > 60 * DAY) continue; // vieux devoir
      const id = `api:devoir:${c.id}:${f.Id}`;
      const it = {
        id, source: 'api', kind: EXAM_RE.test(f.Name) ? 'examen' : 'devoir',
        title: f.Name, course_id: c.id, course_name: c.name,
        open_at: start, due_at: due, end_at: end,
        submitted: prevById.get(id)?.submitted === true ? true : null,
        url: `${cfg.base}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${f.Id}&ou=${c.id}`,
        description: plainText(f.CustomInstructions?.Html || f.CustomInstructions?.Text),
        meta: { ref: `devoir:${c.id}:${f.Id}`, folderId: f.Id },
      };
      items.push(it);
      const notOpenYet = start && new Date(start) > NOW;
      if (it.submitted !== true && !notOpenYet) toCheck.push(it);
      else if (notOpenYet) it.submitted = false;
    }

    const quizzes = await bs.quizzes(c.id);
    for (const q of quizzes || []) {
      if (q.IsActive === false) continue;
      const due = q.DueDate || q.EndDate || null;
      if (due && NOW - new Date(due) > 60 * DAY) continue;
      const attempts = q.AttemptsAllowed?.IsUnlimited ? 'illimitées' : q.AttemptsAllowed?.NumberOfAttemptsAllowed ?? null;
      const limit = q.SubmissionTimeLimit?.IsEnforced ? q.SubmissionTimeLimit.TimeLimitValue : null;
      const id = `api:quiz:${c.id}:${q.QuizId}`;
      items.push({
        id, source: 'api', kind: EXAM_RE.test(q.Name) ? 'examen' : 'quiz',
        title: q.Name, course_id: c.id, course_name: c.name,
        open_at: q.StartDate || null, due_at: due, end_at: q.EndDate || null,
        submitted: prevById.get(id)?.submitted === true ? true : null,
        url: `${cfg.base}/d2l/lms/quizzing/user/quiz_summary.d2l?qi=${q.QuizId}&ou=${c.id}`,
        description: plainText(q.Description?.Text?.Html || q.Description?.Text?.Text || q.Instructions?.Text?.Html || q.Instructions?.Text?.Text),
        meta: { ref: `quiz:${c.id}:${q.QuizId}`, attempts, timeLimitMin: limit },
      });
    }
    c.item_count = items.length - before;
    const g = await courseGrades(bs, c);
    grades.push(...g);
    c.grade_count = g.filter((x) => x.kind === 'item').length;
    c.scanned_at = NOW.toISOString();
  }

  // 3) Rendu ou pas ? (dépôts)
  for (const it of toCheck) {
    const subs = await bs.mySubmissions(it.course_id, it.meta.folderId);
    if (!Array.isArray(subs)) continue;
    it.submitted = subs.some((s) => (s.Submissions?.length || 0) > 0 || s.Status === 1 || s.Status === 3);
  }

  // 4) Quiz faits ? (via les éléments planifiés de l'utilisateur, si l'école l'autorise)
  const scheduled = await bs.myItems(followed.map((c) => c.id)).catch(() => null);
  if (Array.isArray(scheduled)) {
    const done = scheduled.filter((s) => s.DateCompleted);
    const doneRefs = new Set(done.map((s) => refFromUrl(s.ItemUrl)).filter(Boolean));
    const doneNames = new Set(done.map((s) => `${s.OrgUnitId}|${norm(s.ItemName)}`));
    for (const it of items) {
      if (it.submitted === true) continue;
      if (doneRefs.has(it.meta.ref) || doneNames.has(`${it.course_id}|${norm(it.title)}`)) it.submitted = true;
    }
  }

  return { items, grades, scanned, courses, followed: followed.length, forbidden, requests: bs.requests };
}

// ---------------------------------------------------------------- programme principal
async function main() {
  if (!cfg.base) throw new Error('BRIGHTSPACE_URL manquant');
  const db = DRY ? null : createDb();
  const store = sessionStore(db);
  const status = db ? await db.getStatus() : {};

  if (RELOGIN) {
    await getClient({ db, store, status });
    if (db) await db.setStatus({ needs_human: false, login_blocked_until: null, last_error: null });
    log('✅ Connexion réussie, session enregistrée. Le collecteur en ligne va la réutiliser.');
    return;
  }

  const prev = db ? await db.getItems() : [];
  const prevById = new Map(prev.map((i) => [i.id, i]));
  const courseCache = new Map((db ? await db.getCourses() : []).map((c) => [c.id, c]));
  const patch = { last_attempt: NOW.toISOString() };
  const errors = [];

  // A) Flux iCal
  let icalItems = null;
  if (cfg.ical) {
    try {
      icalItems = await fetchIcal(cfg.ical);
      patch.last_ical_success = NOW.toISOString();
    } catch (e) { errors.push(`iCal : ${e.message}`); }
  }

  // B) API Brightspace
  let api = null;
  try {
    const { bs, relogged } = await getClient({ db, store, status });
    if (relogged) log('🔑 Reconnexion Microsoft réussie');
    api = await collectApi(bs, { prevById, courseCache });
    Object.assign(patch, { last_api_success: NOW.toISOString(), needs_human: false, login_blocked_until: null });
  } catch (e) {
    if (e instanceof NeedsHumanError) {
      Object.assign(patch, { needs_human: true });
      if (!status.login_blocked_until || new Date(status.login_blocked_until) <= NOW) {
        patch.login_blocked_until = new Date(NOW.getTime() + 3 * 36e5).toISOString();
      }
    }
    errors.push(`Brightspace : ${e.message}`);
  }

  // C) Fusion + doublons
  const apiForDedup = api ? api.items : prev.filter((p) => p.source === 'api' && !p.removed);
  const icalKept = icalItems ? dedupeIcal(apiForDedup, icalItems) : null;
  const rows = [...(api?.items || []), ...(icalKept || [])].map(row);

  // D) Écriture
  let prevGrades = [];
  if (db) {
    await db.upsertItems(rows);
    const seen = new Set(rows.map((r) => r.id));
    const gone = prev.filter((p) => !p.removed && !seen.has(p.id)
      && ((p.source === 'api' && api) || (p.source === 'ical' && icalKept)));
    await db.markRemoved(gone.map((p) => p.id));
    if (api) {
      await db.upsertCourses(api.courses.map(({ id, name, code, start_at, end_at, active, fetched_at, item_count, grade_count, scanned_at }) =>
        ({ id, name, code, start_at, end_at, active, fetched_at, item_count, grade_count, scanned_at })));
      // Notes : mise à jour + retrait de celles qui ont disparu (seulement pour les cours relus ce passage)
      prevGrades = await db.getGrades();
      await db.upsertGrades(api.grades);
      const seenG = new Set(api.grades.map((g) => g.id));
      await db.markGradesRemoved(prevGrades.filter((g) => !g.removed && api.scanned.has(g.course_id) && !seenG.has(g.id)).map((g) => g.id));
    }
    patch.last_error = errors.length ? errors.join(' | ').slice(0, 500) : null;
    if (errors.length) patch.last_error_at = NOW.toISOString();
    patch.counts = {
      items: rows.length, api: api?.items.length ?? null, ical: icalKept?.length ?? null,
      courses: api?.followed ?? null, requests: api?.requests ?? null, grades: api?.grades.length ?? null,
    };
    await db.setStatus(patch);

    // F) Notifications push (une erreur ici ne doit jamais casser la collecte)
    try {
      const ctx = await db.getNotifContext();
      if (ctx.ready) {
        const live = [...rows, ...prev.filter((p) => p.source === 'perso' && !p.removed)];
        const events = [
          ...healthEvents({ status, patch, errors, now: NOW }),
          ...itemEvents({ prev, rows, now: NOW }),
          ...(api ? gradeEvents({ prevGrades, grades: api.grades }) : []),
          ...reminderEvents({ items: live, doneIds: ctx.doneIds, remindDays: ctx.remindDays, now: NOW }),
        ];
        const r = await sendAll({ sb: db.sb, events, tests: ctx.testIds.length });
        await db.markTestsDone(ctx.testIds);
        if (r.events || ctx.testIds.length) log(`Notifications : ${r.events ?? 0} nouvelles, ${ctx.testIds.length} test(s), ${r.sent} envoi(s) vers ${r.devices ?? 0} appareil(s)`);
      }
    } catch (e) { log(`⚠️ Notifications : ${e.message}`); }
  }

  // E) Résumé (les logs sont publics : uniquement des nombres)
  log(`Résumé : ${rows.length} éléments · API ${api ? `${api.items.length} (cours suivis ${api.followed}, ${api.requests} requêtes, accès refusé ${api.forbidden})` : 'échec'} · iCal ${icalKept ? `${icalItems.length} lus, ${icalKept.length} gardés` : cfg.ical ? 'échec' : 'non configuré'}`);
  for (const e of errors) log(`⚠️ ${e}`);

  if (!IS_CI && DRY) {
    if (api) {
      logPrivate(`\nCours trouvés : ${api.courses.length} (suivis : ${api.followed})`);
      for (const c of api.courses) logPrivate(`  ${c.active ? '✓' : '·'} ${c.name}${c.start_at ? `  [${c.start_at.slice(0, 10)} → ${c.end_at?.slice(0, 10) ?? '?'}]` : ''}`);
    }
    const order = ['à rendre absolument', 'cette semaine', 'peut attendre', 'fait', 'clos', 'passé'];
    const fmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'medium', timeStyle: 'short' });
    for (const p of order) {
      const list = rows.filter((r) => priority(r) === p).sort((a, b) => (a.due_at || '9').localeCompare(b.due_at || '9'));
      if (!list.length) continue;
      logPrivate(`\n== ${p.toUpperCase()} (${list.length})`);
      for (const r of list) logPrivate(`  [${r.kind}/${r.source}] ${r.title} — ${r.course_name ?? '?'} — ${r.due_at ? fmt.format(new Date(r.due_at)) : 'sans date'}${r.submitted === null ? ' (rendu ?)' : ''}`);
    }
  }
}

main().catch((e) => {
  log(`❌ Erreur inattendue : ${e.message}`);
  if (!IS_CI) console.error(e);
  process.exit(1);
});
