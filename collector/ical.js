// Source de secours : flux iCal personnel de Brightspace (aucune connexion nécessaire).
import crypto from 'node:crypto';
import ical from 'node-ical';
import { plainText, refFromUrl } from './normalize.js';

const SUFFIX_DEADLINE = /^(.*?)\s+[-–]\s+(due|due date|availability ends|ends|end date|date d.échéance|échéance|fin de (la )?disponibilité|fin)\s*$/i;
const SUFFIX_START = /^(.*?)\s+[-–]\s+(availability starts|starts|start date|début de (la )?disponibilité|début)\s*$/i;
const DEADLINE_RE = /\b(due|deadline|date limite|à rendre|rendu|dépôt|depot|submission|submit|assignment)\b/i;
export const EXAM_RE = /\b(exam|exams|examen|examens|partiel|partiels|midterm|mid-term|final exam|contr[oô]le|soutenance|oral exam)\b/i;

const decodeOnce = (t) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
const decode = (t) => { let prev; do { prev = t; t = decodeOnce(t); } while (t !== prev); return t; };
const str = (v) => decode((v && typeof v === 'object' && 'val' in v ? v.val : v ?? '').toString().trim());

export async function fetchIcal(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Flux iCal : HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('Flux iCal invalide (pas un calendrier)');
  const data = ical.sync.parseICS(text);

  const now = Date.now();
  const items = [];
  const seen = new Set();
  for (const ev of Object.values(data)) {
    if (ev.type !== 'VEVENT' || !ev.start) continue;
    const raw = str(ev.summary);
    if (!raw || SUFFIX_START.test(raw)) continue; // ouverture ≠ échéance

    const m = raw.match(SUFFIX_DEADLINE);
    const title = (m ? m[1] : raw).trim();
    const isExam = EXAM_RE.test(title);
    const isDeadline = !!m || DEADLINE_RE.test(raw);
    if (!isExam && !isDeadline) continue; // on ignore les séances de cours, etc.

    const when = new Date(ev.start);
    if (now - when.getTime() > 60 * 864e5) continue; // trop ancien

    const key = `${title}|${str(ev.location)}|${when.toISOString()}`;
    if (seen.has(key)) continue; // même événement en double dans le flux
    seen.add(key);

    const desc = str(ev.description);
    const link = str(ev.url) || (desc.match(/https?:\/\/\S+/) || [])[0] || null;
    const kind = isExam && !/quiz|qcm/i.test(title) ? 'examen' : /quiz|qcm/i.test(title) ? 'quiz' : 'devoir';

    items.push({
      id: `ical:${crypto.createHash('sha1').update(str(ev.uid) || raw + when.toISOString()).digest('hex').slice(0, 16)}`,
      source: 'ical',
      kind,
      title,
      course_id: null,
      course_name: str(ev.location) || null,
      open_at: null,
      due_at: when,
      end_at: null,
      submitted: null,
      url: link,
      description: plainText(desc),
      meta: { ref: refFromUrl(link), allDay: ev.datetype === 'date' },
    });
  }
  return items;
}
