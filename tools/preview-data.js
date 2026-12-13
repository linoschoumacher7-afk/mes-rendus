// Exporte tes vraies données dans app/preview-data.json (LOCAL UNIQUEMENT, ignoré par Git)
// pour l'aperçu design : http://localhost:4173/?demo
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { createDb, sessionStore } from '../collector/db.js';
import { Brightspace } from '../collector/brightspace.js';
import { courseGrades } from '../collector/grades.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const [it, co, cs, gr] = await Promise.all([
  sb.from('items').select('*').eq('removed', false),
  sb.from('courses').select('*'),
  sb.from('collector_status').select('*').eq('id', 1).maybeSingle(),
  sb.from('grades').select('*').eq('removed', false),
]);
let grades = gr.data;
if (gr.error) { // table pas encore créée : lecture directe sur Brightspace
  const bs = new Brightspace({ base: process.env.BRIGHTSPACE_URL, storageState: await sessionStore(createDb()).load() });
  await bs.init();
  grades = [];
  for (const c of co.data) grades.push(...await courseGrades(bs, c));
}
fs.writeFileSync('app/preview-data.json', JSON.stringify({ items: it.data, grades, stateById: {}, courses: co.data, status: cs.data }));
console.log(`Aperçu : ${it.data.length} éléments, ${grades.length} notes`);
