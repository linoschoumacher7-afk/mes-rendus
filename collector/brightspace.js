// Client de l'API REST interne de Brightspace (/d2l/api/...), avec les cookies de session.
// Max 1 requête par seconde. Aucun téléchargement de fichier.
import fs from 'node:fs';
import path from 'node:path';

export class SessionExpiredError extends Error {
  constructor(m = 'Session Brightspace expirée') { super(m); this.name = 'SessionExpiredError'; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cookieHeader(storageState, base) {
  const host = new URL(base).hostname;
  const now = Date.now() / 1000;
  return (storageState?.cookies || [])
    .filter((c) => { const d = c.domain.replace(/^\./, ''); return host === d || host.endsWith(`.${d}`); })
    .filter((c) => !(c.expires > 0 && c.expires < now))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

export class Brightspace {
  constructor({ base, storageState, debugDir = null }) {
    this.base = base;
    this.cookie = cookieHeader(storageState, base);
    this.debugDir = debugDir;
    this.last = 0;
    this.requests = 0;
  }

  async get(p, { optional = false } = {}) {
    const wait = this.last + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
    this.requests++;
    const res = await fetch(this.base + p, {
      headers: { Cookie: this.cookie, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    const where = p.split('?')[0];
    if (res.status === 401 || (res.status >= 300 && res.status < 400)) throw new SessionExpiredError();
    if (res.status === 403 || res.status === 404) {
      if (optional) return null;
      const e = new Error(`HTTP ${res.status} sur ${where}`); e.status = res.status; throw e;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} sur ${where}`);
    if (!(res.headers.get('content-type') || '').includes('json')) throw new SessionExpiredError('Réponse non-JSON (page de connexion ?)');
    const data = await res.json();
    if (this.debugDir) {
      fs.mkdirSync(this.debugDir, { recursive: true });
      const name = where.replace(/^\/d2l\/api\//, '').replace(/[^\w.-]+/g, '_').slice(0, 120);
      fs.writeFileSync(path.join(this.debugDir, `${name}.json`), JSON.stringify(data, null, 2));
    }
    return data;
  }

  async init() {
    // Avec une session expirée, Brightspace répond 403 même ici → reconnexion.
    const versions = await this.get('/d2l/api/versions/', { optional: true });
    if (!Array.isArray(versions)) throw new SessionExpiredError();
    const pick = (code) => versions.find((v) => v.ProductCode === code)?.LatestVersion;
    this.lp = pick('lp') || '1.30';
    this.le = pick('le') || '1.60';
    try {
      this.me = await this.get(`/d2l/api/lp/${this.lp}/users/whoami`);
    } catch (e) {
      if (e.status === 403) throw new SessionExpiredError();
      throw e;
    }
    if (!this.me?.Identifier) throw new SessionExpiredError();
  }

  async enrollments() {
    const out = [];
    let bookmark = '';
    for (let i = 0; i < 20; i++) {
      const q = new URLSearchParams({ orgUnitTypeId: '3' });
      if (bookmark) q.set('bookmark', bookmark);
      const page = await this.get(`/d2l/api/lp/${this.lp}/enrollments/myenrollments/?${q}`);
      out.push(...(page.Items || []));
      if (!page.PagingInfo?.HasMoreItems) break;
      bookmark = page.PagingInfo.Bookmark;
    }
    return out;
  }

  course(ou) { return this.get(`/d2l/api/lp/${this.lp}/courses/${ou}`, { optional: true }); }

  dropboxFolders(ou) { return this.get(`/d2l/api/le/${this.le}/${ou}/dropbox/folders/`, { optional: true }); }

  mySubmissions(ou, folderId) {
    return this.get(`/d2l/api/le/${this.le}/${ou}/dropbox/folders/${folderId}/submissions/mysubmissions/`, { optional: true });
  }

  async quizzes(ou) {
    const out = [];
    let next = `/d2l/api/le/${this.le}/${ou}/quizzes/`;
    for (let i = 0; next && i < 10; i++) {
      const page = await this.get(next, { optional: true });
      if (!page) return i === 0 ? null : out;
      out.push(...(page.Objects || []));
      next = page.Next ? new URL(page.Next, this.base).pathname + new URL(page.Next, this.base).search : null;
    }
    return out;
  }

  // Éléments planifiés de l'utilisateur (sert à savoir si un quiz est déjà fait).
  async myItems(orgUnitIds) {
    if (!orgUnitIds.length) return [];
    const out = [];
    const start = new Date(Date.now() - 120 * 864e5).toISOString();
    const end = new Date(Date.now() + 240 * 864e5).toISOString();
    let q = new URLSearchParams({ startDateTime: start, endDateTime: end, orgUnitIdsCSV: orgUnitIds.join(',') });
    for (let i = 0; i < 10; i++) {
      const page = await this.get(`/d2l/api/le/${this.le}/content/myItems/?${q}`, { optional: true });
      if (!page) return i === 0 ? null : out;
      out.push(...(page.Objects || []));
      if (!page.Next) break;
      const n = new URL(page.Next, this.base);
      q = n.searchParams;
    }
    return out;
  }
}
