// Accès à la base Supabase (clé secrète « service », jamais utilisée dans l'app).
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { encrypt, decrypt } from './crypto.js';

export function createDb() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL ou SUPABASE_SECRET_KEY manquant');
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const ok = ({ data, error }) => { if (error) throw new Error(`Supabase : ${error.message}`); return data; };

  return {
    sb,
    async getVault(k) {
      const d = ok(await sb.from('vault').select('value').eq('key', k).maybeSingle());
      return d?.value ?? null;
    },
    async setVault(k, v) {
      ok(await sb.from('vault').upsert({ key: k, value: v, updated_at: new Date().toISOString() }));
    },
    async getStatus() {
      return ok(await sb.from('collector_status').select('*').eq('id', 1).maybeSingle()) || {};
    },
    async setStatus(patch) {
      ok(await sb.from('collector_status').upsert({ id: 1, ...patch }));
    },
    async getItems() {
      return ok(await sb.from('items').select('id,source,kind,title,course_id,course_name,due_at,submitted,meta,removed'));
    },
    async upsertItems(rows) {
      for (let i = 0; i < rows.length; i += 200) ok(await sb.from('items').upsert(rows.slice(i, i + 200)));
    },
    async markRemoved(ids) {
      for (let i = 0; i < ids.length; i += 100) {
        ok(await sb.from('items').update({ removed: true, updated_at: new Date().toISOString() }).in('id', ids.slice(i, i + 100)));
      }
    },
    async getGrades() {
      return ok(await sb.from('grades').select('id,course_id,removed,points_num,points_den,modified_at'));
    },
    async upsertGrades(rows) {
      for (let i = 0; i < rows.length; i += 200) ok(await sb.from('grades').upsert(rows.slice(i, i + 200)));
    },
    async markGradesRemoved(ids) {
      if (ids.length) ok(await sb.from('grades').update({ removed: true, updated_at: new Date().toISOString() }).in('id', ids));
    },
    async getNotifContext() {
      const [st, set, req] = await Promise.all([
        sb.from('item_state').select('item_id,done').eq('done', true),
        sb.from('settings').select('remind_days').eq('id', 1).maybeSingle(),
        sb.from('push_requests').select('id').is('done_at', null),
      ]);
      return {
        doneIds: new Set((st.data || []).map((x) => x.item_id)),
        remindDays: set.data?.remind_days ?? 7,
        testIds: (req.data || []).map((x) => x.id),
        ready: !set.error && !req.error,
      };
    },
    async markTestsDone(ids) {
      if (ids.length) ok(await sb.from('push_requests').update({ done_at: new Date().toISOString() }).in('id', ids));
    },
    async getCourses() {
      return ok(await sb.from('courses').select('*'));
    },
    async upsertCourses(rows) {
      if (rows.length) ok(await sb.from('courses').upsert(rows));
    },
  };
}

// Où ranger la session chiffrée : dans Supabase (en ligne) ou dans un fichier local (test).
export function sessionStore(db) {
  if (db) {
    return {
      async load() { const v = await db.getVault('bs_session'); return v ? decrypt(v).state : null; },
      async save(state) { await db.setVault('bs_session', encrypt({ state, savedAt: new Date().toISOString() })); },
    };
  }
  const file = '.session.enc';
  return {
    async load() { return fs.existsSync(file) ? decrypt(fs.readFileSync(file, 'utf8')).state : null; },
    async save(state) { fs.writeFileSync(file, encrypt({ state, savedAt: new Date().toISOString() }), { mode: 0o600 }); },
  };
}
