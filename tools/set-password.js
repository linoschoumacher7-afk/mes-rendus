// Choisir (ou changer) le mot de passe de l'app Mes Rendus.
// Usage (dans le Terminal du Mac) : npm run set-password
// Le mot de passe est tapé ici, sans s'afficher, et envoyé directement à Supabase. Il n'est écrit nulle part.
import readline from 'node:readline';
import { createClient } from '@supabase/supabase-js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    rl.question(question, (a) => { rl.output.write('\n'); rl.close(); resolve(a); });
  });
}

const { data: owners, error } = await sb.from('app_owner').select('user_id');
if (error || !owners?.length) { console.error('Propriétaire introuvable dans Supabase.'); process.exit(1); }
const userId = owners[0].user_id;

const pw = await ask('Nouveau mot de passe de l\'app (12 caractères min., différent de celui de l\'école) : ');
if (pw.length < 12) { console.error('Trop court : 12 caractères minimum. Relance la commande.'); process.exit(1); }
if (pw === process.env.BRIGHTSPACE_PASSWORD) { console.error('Choisis un mot de passe différent de celui de l\'école. Relance la commande.'); process.exit(1); }
const pw2 = await ask('Retape-le pour confirmer : ');
if (pw !== pw2) { console.error('Les deux ne correspondent pas. Relance la commande.'); process.exit(1); }

const { data, error: e2 } = await sb.auth.admin.updateUserById(userId, { password: pw, email_confirm: true });
if (e2) { console.error('Erreur Supabase :', e2.message); process.exit(1); }
console.log(`✅ Mot de passe enregistré pour ${data.user.email}. Tu peux te connecter dans l'app.`);
