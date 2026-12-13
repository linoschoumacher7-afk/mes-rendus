// Connexion à Brightspace via le compte Microsoft de l'école, avec Playwright.
// Règle : on ne contourne JAMAIS une vérification (code, captcha, « Est-ce bien vous ? »).
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { chromium } from 'playwright';
import { log } from './log.js';

export class NeedsHumanError extends Error {
  constructor(m) { super(m); this.name = 'NeedsHumanError'; }
}
export class BadCredentialsError extends Error {
  constructor(m) { super(m); this.name = 'BadCredentialsError'; }
}

const HUMAN_SELECTORS = [
  'input[name="otc"]', '#idTxtBx_SAOTCC_OTC', '#idDiv_SAOTCS_Proofs', '#idDiv_SAOTCAS_Title',
  '#idDiv_SAASDS_Title', '#ProofUpDescription', '#displaySign', 'iframe[src*="captcha" i]',
  '#idDiv_SAOTCC_Title',
];
const HUMAN_TEXT = /(verify your identity|vérifie[rz]? votre identité|approve sign[- ]?in|approuve[rz]? la demande|more information (is )?required|plus d.informations (sont )?requises|help us protect your account|aidez-nous à protéger|enter (the )?code|entre[rz]? (le )?code|unusual (sign-in )?activity|activité inhabituelle|captcha|update your password|mettre à jour votre mot de passe)/i;

async function visible(page, sel) {
  try { return await page.locator(sel).first().isVisible({ timeout: 300 }); } catch { return false; }
}

// Microsoft anime ses pages : on attend que le champ soit prêt, on remplit, et on VÉRIFIE avant de valider.
async function fillReliably(page, selector, value) {
  const field = page.locator(selector).first();
  await field.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(1200); // fin de l'animation
  for (let i = 0; i < 3; i++) {
    await field.click().catch(() => {});
    await field.fill('');
    await field.pressSequentially(value, { delay: 40 });
    await page.waitForTimeout(300);
    if ((await field.inputValue()) === value) return;
  }
  throw new Error('Impossible de remplir le formulaire Microsoft.');
}

function ensureBrowser() {
  // Sur GitHub Actions, on n'installe le navigateur que si une reconnexion est nécessaire.
  let exe = '';
  try { exe = chromium.executablePath(); } catch { /* ignore */ }
  if (exe && fs.existsSync(exe)) return;
  log('Installation du navigateur Chromium (première reconnexion)…');
  execSync('npx playwright install --with-deps chromium', { stdio: 'inherit' });
}

/**
 * Se connecte et renvoie le « storageState » Playwright (cookies Brightspace + Microsoft).
 * interactive = true : fenêtre visible, on attend que l'humain termine une vérification (jusqu'à 5 min).
 */
export async function login({ base, email, password, storageState, headed = false, interactive = false, debugDir = null }) {
  ensureBrowser();
  const browser = await chromium.launch({ headless: !(headed || interactive) });
  let page = null;
  try {
    return await loginSteps({ browser, base, email, password, storageState, interactive, setPage: (p) => { page = p; } });
  } catch (e) {
    // Diagnostic local uniquement (jamais sur GitHub : debugDir est null en ligne)
    if (debugDir && page) {
      fs.mkdirSync(debugDir, { recursive: true });
      await page.screenshot({ path: `${debugDir}/login-echec.png`, fullPage: true }).catch(() => {});
      const u = new URL(page.url());
      log(`Diagnostic : page ${u.hostname}${u.pathname} — capture dans ${debugDir}/login-echec.png`);
    }
    throw e;
  } finally {
    await browser.close();
  }
}

async function loginSteps({ browser, base, email, password, storageState, interactive, setPage }) {
  {
    const context = await browser.newContext({
      storageState: storageState || undefined,
      locale: 'fr-FR',
      timezoneId: 'Europe/Paris',
    });
    const page = await context.newPage();
    setPage(page);
    await page.goto(`${base}/d2l/home`, { waitUntil: 'domcontentloaded', timeout: 60_000 });

    const deadline = Date.now() + (interactive ? 5 * 60_000 : 120_000);
    let emailTries = 0, passTries = 0, ssoClicks = 0, warned = false;

    while (Date.now() < deadline) {
      await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
      const url = new URL(page.url());
      const onBase = url.origin === base;
      const onMicrosoft = /microsoftonline|login\.live|microsoft\.com/i.test(url.hostname);

      // ✅ Arrivé sur l'accueil Brightspace
      if (onBase && /^\/d2l\/home/i.test(url.pathname)) {
        return await context.storageState();
      }

      // ❌ Identifiant / mot de passe refusé : on s'arrête net (pas de nouvel essai).
      const emptyFieldMsg = /saisir votre mot de passe|enter your password|entrez votre mot de passe/i;
      if (onMicrosoft && await visible(page, '#passwordError, #usernameError')
          && !emptyFieldMsg.test(await page.locator('#passwordError, #usernameError').first().innerText().catch(() => ''))) {
        const msg = await page.locator('#passwordError, #usernameError').first().innerText().catch(() => '');
        const which = await visible(page, '#usernameError') ? 'identifiant' : 'mot de passe';
        throw new BadCredentialsError(`Microsoft a refusé l'${which} : « ${msg.trim().slice(0, 160)} »`);
      }

      // ✋ Vérification humaine demandée
      const body = await page.locator('body').innerText({ timeout: 1000 }).catch(() => '');
      let human = HUMAN_TEXT.test(body);
      for (const s of HUMAN_SELECTORS) if (!human && await visible(page, s)) human = true;
      if (human) {
        if (!interactive) throw new NeedsHumanError('Microsoft demande une vérification supplémentaire.');
        if (!warned) { log('👉 Termine la vérification Microsoft dans la fenêtre ouverte (5 min max)…'); warned = true; }
        await page.waitForTimeout(2000);
        continue;
      }

      if (onMicrosoft) {
        // Choix du compte
        if (await visible(page, '#otherTile, #tilesHolder')) {
          const tile = page.locator(`[data-test-id="${email}"], div[role="button"]:has-text("${email}")`).first();
          if (await tile.isVisible().catch(() => false)) await tile.click();
          else await page.locator('#otherTile').click().catch(() => {});
          await page.waitForTimeout(2000);
          continue;
        }
        if (await visible(page, 'input[name="passwd"]')) {
          if (++passTries > 2) throw new BadCredentialsError('Mot de passe refusé (la page de mot de passe est revenue).');
          await fillReliably(page, 'input[name="passwd"]', password);
          await page.click('#idSIButton9, input[type="submit"]');
          await page.waitForTimeout(4000);
          continue;
        }
        if (await visible(page, 'input[name="loginfmt"]')) {
          if (++emailTries > 3) throw new Error('Étape « adresse e-mail » Microsoft bloquée.');
          await fillReliably(page, 'input[name="loginfmt"]', email);
          await page.click('#idSIButton9, input[type="submit"]');
          await page.waitForTimeout(3000);
          continue;
        }
        // « Rester connecté ? » → Oui (garde la session Microsoft plus longtemps)
        if (await visible(page, '#KmsiCheckboxField, #KmsiDescription') || /stay signed in|rester connecté/i.test(body)) {
          await page.click('#idSIButton9').catch(() => {});
          await page.waitForTimeout(2500);
          continue;
        }
      } else if (!onBase) {
        // Autre fournisseur d'identité (ADFS…) : formulaire générique
        const user = page.locator('input[type="email"], input[name="UserName"], #userNameInput').first();
        const pass = page.locator('input[type="password"]').first();
        if (await pass.isVisible().catch(() => false)) {
          if (++passTries > 1) throw new BadCredentialsError('Mot de passe refusé par le portail de l\'école.');
          if (await user.isVisible().catch(() => false)) await user.fill(email);
          await pass.fill(password);
          await pass.press('Enter');
          await page.waitForTimeout(3000);
          continue;
        }
      } else if (/login/i.test(url.pathname)) {
        // Page de connexion Brightspace : cliquer le bouton de connexion de l'école / Microsoft
        if (++ssoClicks > 3) throw new Error('Bouton de connexion introuvable sur la page Brightspace.');
        const btn = page.locator('a, button, input[type="submit"]')
          .filter({ hasText: /microsoft|office|sso|school|école|student|étudiant|sign in|log ?in|se connecter|connexion/i })
          .first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click();
          await page.waitForTimeout(2500);
          continue;
        }
      }
      await page.waitForTimeout(1500);
    }
    if (interactive) throw new NeedsHumanError('Délai dépassé pendant la vérification manuelle.');
    throw new Error('Connexion trop longue (délai dépassé).');
  }
}
