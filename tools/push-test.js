// Envoie une notification test à tous les appareils abonnés (depuis le Mac) : npm run push-test
import { createClient } from '@supabase/supabase-js';
import { sendAll } from '../collector/notify.js';
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const r = await sendAll({ sb, events: [], tests: 1 });
console.log(`Notification test : ${r.sent} envoi(s) vers ${r.devices} appareil(s)`);
