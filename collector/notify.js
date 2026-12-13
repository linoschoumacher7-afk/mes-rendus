// Notifications push (Web Push / VAPID).
// Chaque événement a une clé unique enregistrée dans notif_log : jamais deux fois la même notification.
import webpush from 'web-push';
import { norm } from './normalize.js';
import { log } from './log.js';

const MAX_PER_RUN = 8; // au-delà, une notification « + N autres » résume le reste
const fmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const when = (iso) => fmt.format(new Date(iso));
const num = (n) => (Math.round(n * 10) / 10).toLocaleString('fr-FR');
const KIND = { devoir: '📄 Nouveau devoir', quiz: '📝 Nouveau quiz', examen: '🎓 Nouvel examen', tache: '📌 Nouvelle tâche' };

function itemUrl(id) { return `./#/item/${encodeURIComponent(id)}`; }

// ------------------------------------------------------------------ événements
export function itemEvents({ prev, rows, now }) {
  const ev = [];
  if (!prev.length) return ev; // tout premier passage : on ne notifie pas l'existant
  const prevById = new Map(prev.map((p) => [p.id, p]));
  // Un même devoir peut passer de la source iCal à l'API : on le reconnaît à son titre + cours.
  const known = new Set(prev.map((p) => `${norm(p.title)}|${norm(p.course_name || '')}`));
  for (const r of rows) {
    const p = prevById.get(r.id);
    if (!p) {
      if (r.submitted || known.has(`${norm(r.title)}|${norm(r.course_name || '')}`)) continue;
      if (r.due_at && new Date(r.due_at) < now) continue; // déjà passé : sans intérêt
      ev.push({
        key: `new:${r.id}`,
        title: `${KIND[r.kind] || KIND.devoir}`,
        body: `${r.title}${r.course_name ? ` · ${r.course_name}` : ''}\n${r.due_at ? `Pour le ${when(r.due_at)}` : 'Sans date limite'}`,
        url: itemUrl(r.id),
      });
      continue;
    }
    if (r.submitted || !r.due_at || !p.due_at) continue;
    if (Math.abs(new Date(r.due_at) - new Date(p.due_at)) < 60e3) continue;
    ev.push({
      key: `due:${r.id}:${r.due_at}`,
      title: '🗓️ Date limite modifiée',
      body: `${r.title}${r.course_name ? ` · ${r.course_name}` : ''}\nAvant : ${when(p.due_at)} → maintenant : ${when(r.due_at)}`,
      url: itemUrl(r.id),
    });
  }
  return ev;
}

export function reminderEvents({ items, doneIds, remindDays, now }) {
  const ev = [];
  const horizon = now.getTime() + remindDays * 864e5;
  for (const it of items) {
    if (it.removed || it.submitted || doneIds.has(it.id) || !it.due_at) continue;
    const due = new Date(it.due_at).getTime();
    if (due <= now.getTime() || due > horizon) continue;
    const days = Math.round((due - now.getTime()) / 864e5);
    ev.push({
      key: `remind:${it.id}:${it.due_at}`,
      title: `⏰ ${days <= 1 ? 'Demain' : `Dans ${days} jours`} : ${it.title}`,
      body: `${it.course_name ? `${it.course_name}\n` : ''}À rendre le ${when(it.due_at)}`,
      url: itemUrl(it.id),
    });
  }
  return ev;
}

export function gradeEvents({ prevGrades, grades }) {
  const ev = [];
  if (!prevGrades.length) return ev;
  const prevById = new Map(prevGrades.map((g) => [g.id, g]));
  for (const g of grades) {
    if (!['item', 'final'].includes(g.kind) || g.points_num == null || !g.points_den) continue;
    const p = prevById.get(g.id);
    if (p && Number(p.points_num) === Number(g.points_num) && Number(p.points_den) === Number(g.points_den)) continue;
    const on20 = (g.points_num / g.points_den) * 20;
    ev.push({
      key: `grade:${g.id}:${g.points_num}/${g.points_den}`,
      title: `${g.kind === 'final' ? '🏁 Note finale' : '🎯 Nouvelle note'} : ${num(on20)}/20`,
      body: `${g.kind === 'final' ? g.course_name : g.name}${g.kind === 'final' ? '' : `\n${g.course_name || ''}`}${g.points_den !== 20 ? ` (${num(g.points_num)}/${num(g.points_den)})` : ''}`,
      url: `./#/cours/${encodeURIComponent(g.course_id)}`,
    });
  }
  return ev;
}

// Alertes sur le collecteur lui-même.
export function healthEvents({ status, patch, errors, now }) {
  const ev = [];
  const lastOk = patch.last_api_success || status.last_api_success;
  if (patch.needs_human) {
    ev.push({
      key: `human:${lastOk || 'jamais'}`,
      title: '🔑 Reconnexion nécessaire',
      body: 'Microsoft demande une vérification. Sur ton Mac : npm run relogin (voir GUIDE.md).',
      url: './#/reglages',
    });
  } else if (errors.some((e) => /refusé|mot de passe/i.test(e))) {
    ev.push({ key: `badpw:${lastOk || 'jamais'}`, title: '🔒 Mot de passe refusé', body: 'Mets à jour le secret BRIGHTSPACE_PASSWORD sur GitHub (voir GUIDE.md).', url: './#/reglages' });
  } else if (!patch.last_api_success && lastOk && now - new Date(lastOk) > 36e5) {
    ev.push({
      key: `down:${lastOk}`,
      title: '⚠️ Mes Rendus ne se met plus à jour',
      body: `Dernière mise à jour réussie : ${when(lastOk)}. Ouvre Réglages pour voir l'erreur.`,
      url: './#/reglages',
    });
  }
  return ev;
}

// ------------------------------------------------------------------ envoi
export async function sendAll({ sb, events, tests = 0 }) {
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) { if (events.length || tests) log('Notifications : clés VAPID absentes, rien envoyé'); return { sent: 0 }; }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://github.com/', pub, priv);

  // Retire ce qui a déjà été envoyé
  let fresh = events;
  if (events.length) {
    const { data: done, error } = await sb.from('notif_log').select('key').in('key', events.map((e) => e.key));
    if (error) throw new Error(`notif_log : ${error.message}`);
    const doneKeys = new Set((done || []).map((d) => d.key));
    const seen = new Set();
    fresh = events.filter((e) => !doneKeys.has(e.key) && !seen.has(e.key) && seen.add(e.key));
  }
  const { data: subs, error: e2 } = await sb.from('push_subscriptions').select('*');
  if (e2) throw new Error(`push_subscriptions : ${e2.message}`);

  let outbox = fresh.slice(0, MAX_PER_RUN);
  if (fresh.length > MAX_PER_RUN) {
    outbox = fresh.slice(0, MAX_PER_RUN - 1);
    outbox.push({ title: `+ ${fresh.length - outbox.length} autres nouveautés`, body: 'Ouvre Mes Rendus pour tout voir.', url: './' });
  }
  for (let i = 0; i < tests; i++) {
    outbox.push({ title: '✅ Notifications opérationnelles', body: 'Envoyée par le robot en ligne : tu recevras tes alertes même app fermée.', url: './#/reglages' });
  }

  let sent = 0;
  for (const s of subs || []) {
    for (const n of outbox) {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: n.key || 'test' }),
          { TTL: 3 * 86400, urgency: 'high' },
        );
        sent++;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await sb.from('push_subscriptions').delete().eq('endpoint', s.endpoint);
          log('Notifications : un appareil désabonné a été retiré');
          break;
        }
        log(`Notifications : échec d'envoi (code ${err.statusCode ?? '?'})`);
      }
    }
  }
  // Tout ce qui a été vu est noté (même sans appareil abonné) pour ne jamais renvoyer de vieilles alertes.
  if (fresh.length) {
    const { error: e3 } = await sb.from('notif_log').upsert(fresh.map((e) => ({ key: e.key })));
    if (e3) throw new Error(`notif_log : ${e3.message}`);
  }
  return { sent, events: fresh.length, devices: subs?.length || 0 };
}
