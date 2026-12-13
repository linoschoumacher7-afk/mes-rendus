// Petites fonctions de mise en forme partagées.

export function plainText(htmlOrText, max = 600) {
  if (!htmlOrText) return null;
  const s = String(htmlOrText)
    .replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export const norm = (s) => (s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Référence stable d'un devoir/quiz à partir d'un lien Brightspace (pour éviter les doublons).
export function refFromUrl(url) {
  if (!url) return null;
  const ou = url.match(/[?&]ou=(\d+)/i)?.[1];
  const db = url.match(/[?&]db=(\d+)/i)?.[1];
  const qi = url.match(/[?&]qi=(\d+)/i)?.[1];
  if (ou && db) return `devoir:${ou}:${db}`;
  if (ou && qi) return `quiz:${ou}:${qi}`;
  return null;
}

export const iso = (d) => (d ? new Date(d).toISOString() : null);

export function row(p) {
  return {
    id: p.id,
    source: p.source,
    kind: p.kind,
    title: String(p.title || 'Sans titre').trim().slice(0, 300),
    course_id: p.course_id ?? null,
    course_name: p.course_name ?? null,
    open_at: iso(p.open_at),
    due_at: iso(p.due_at),
    end_at: iso(p.end_at),
    submitted: p.submitted ?? null,
    url: p.url ?? null,
    description: p.description ?? null,
    meta: p.meta ?? {},
    removed: false,
    updated_at: new Date().toISOString(),
  };
}

// Un même devoir vu dans l'API et dans le flux iCal ne doit apparaître qu'une fois : l'API gagne.
export function dedupeIcal(apiItems, icalItems) {
  const refs = new Set(apiItems.map((a) => a.meta?.ref).filter(Boolean));
  return icalItems.filter((it) => {
    if (it.meta?.ref && refs.has(it.meta.ref)) return false;
    const t = norm(it.title);
    const due = it.due_at ? new Date(it.due_at).getTime() : null;
    return !apiItems.some((a) => {
      if (norm(a.title) !== t) return false;
      const sameCourse = !it.course_name || !a.course_name
        || norm(a.course_name) === norm(it.course_name)
        || norm(a.course_name).includes(norm(it.course_name))
        || norm(it.course_name).includes(norm(a.course_name));
      const aDue = a.due_at ? new Date(a.due_at).getTime() : null;
      const closeDates = due && aDue ? Math.abs(due - aDue) < 3 * 60_000 : false;
      return sameCourse || closeDates;
    });
  });
}

// Priorité (date limite uniquement). Même logique que dans l'app.
export function priority(item, now = Date.now(), h48 = 48, d7 = 7) {
  if (item.submitted) return 'fait';
  const due = item.due_at ? new Date(item.due_at).getTime() : null;
  const end = item.end_at ? new Date(item.end_at).getTime() : null;
  if (!due) return 'peut attendre';
  if (due < now) {
    if (item.kind === 'examen') return 'passé';
    const lateOpen = end ? end > now : now - due < 14 * 864e5;
    return lateOpen ? 'à rendre absolument' : 'clos';
  }
  if (due - now < h48 * 36e5) return 'à rendre absolument';
  if (due - now < d7 * 864e5) return 'cette semaine';
  return 'peut attendre';
}
