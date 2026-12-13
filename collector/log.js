// Journal « sûr » : le dépôt est public, donc les logs GitHub Actions aussi.
// On masque tout ce qui ressemble à un e-mail, un jeton, un cookie ou une URL avec paramètres.

const PATTERNS = [
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[e-mail masqué]'],
  [/(token|code|key|secret|password|passwd|sig)=[^&\s"']+/gi, '$1=[masqué]'],
  [/(d2l\w*|ESTS\w*|\w*session\w*)=[^;\s]+/gi, '$1=[masqué]'],
  [/https?:\/\/[^\s"')]+/gi, (u) => {
    try { const x = new URL(u); return `${x.protocol}//${x.host}/…`; } catch { return '[url masquée]'; }
  }],
];

export function scrub(value) {
  let s = value instanceof Error ? `${value.name}: ${value.message}` : String(value);
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
  return s.slice(0, 500);
}

export const IS_CI = !!process.env.CI;

export function log(...parts) {
  console.log(parts.map(scrub).join(' '));
}

// Détails perso (titres, cours…) : seulement en local, jamais dans GitHub Actions.
export function logPrivate(...parts) {
  if (!IS_CI) console.log(...parts);
}
