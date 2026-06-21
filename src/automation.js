import fs from 'fs';
import path from 'path';
import logger from './utils/logger.js';

const SUNO_CREATE_URL = 'https://suno.com/create';

/**
 * Checks whether the current browser session is authenticated on Suno.
 * Navigates to the create page and looks for UI indicators of a logged-in state.
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<boolean>}
 */
export async function checkAuth(page) {
  try {
    await page.goto(SUNO_CREATE_URL, { waitUntil: 'load', timeout: 30000 });
    // Give React time to hydrate and render the auth state
    await sleep(2000);

    // If "Sign In" or "Log in" is visible, the user is NOT authenticated
    const signInVisible = await page
      .locator('button:has-text("Sign In"), a:has-text("Sign In"), button:has-text("Log in"), a:has-text("Log in")')
      .isVisible({ timeout: 5000 })
      .catch(() => false);

    if (signInVisible) {
      logger.warn('Sign In button detected — not authenticated.');
      return false;
    }

    // Page loaded without a sign-in prompt — treat as authenticated
    logger.info('Auth check passed (no sign-in prompt detected).');
    return true;
  } catch (err) {
    logger.error(`Auth check failed: ${err.message}`);
    return false;
  }
}

/**
 * Switches to Advanced mode, fills the Styles field with the prompt,
 * optionally fills the Lyrics field, then submits.
 *
 * @param {import('playwright').Page} page
 * @param {string} prompt   Style/genre description for the Styles field
 * @param {string|null} lyrics  Optional lyrics for the Lyrics field
 * @returns {Promise<void>}
 */
export async function enterPromptAndSubmit(page, prompt, lyrics = null, options = {}) {
  await page.goto(SUNO_CREATE_URL, { waitUntil: 'load', timeout: 30000 });
  await page.waitForSelector('textarea', { state: 'attached', timeout: 15000 }).catch(() => {});
  await sleep(500);

  // Switch to Advanced mode
  const advancedBtn = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Advanced');
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (!advancedBtn) {
    await saveDebugArtifacts(page, 'no-advanced-tab');
    throw new Error('Could not find the Advanced tab button.');
  }
  await page.mouse.click(advancedBtn.x, advancedBtn.y);
  logger.info('Switched to Advanced mode.');
  await sleep(800);

  // Fill the Styles field — the visible textarea WITHOUT data-testid, lower on the page
  const stylesSelector = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('textarea')].filter(el => {
      const s = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.visibility === 'visible' && r.width > 50 && r.height > 20;
    });
    // Styles field is the visible textarea that does NOT have data-testid="lyrics-textarea"
    const el = visible.find(e => !e.getAttribute('data-testid')) || visible[0];
    if (!el) return null;
    // Return index among all textareas so we can target it via nth-of-type
    const all = [...document.querySelectorAll('textarea')];
    return all.indexOf(el);
  });

  if (stylesSelector === null || stylesSelector === -1) {
    await saveDebugArtifacts(page, 'no-styles-input');
    throw new Error('Could not find the Styles textarea in Advanced mode.');
  }

  const stylesLocator = page.locator('textarea').nth(stylesSelector);
  await stylesLocator.click();
  await sleep(200);
  await stylesLocator.fill(prompt);
  await sleep(300);
  logger.info(`Styles entered: "${prompt}"`);

  // Fill the Lyrics field if provided (data-testid="lyrics-textarea", visible in Advanced mode)
  if (lyrics) {
    // Scroll the lyrics field into view first, then get its coordinates
    const lyricsLocator = page.locator('[data-testid="lyrics-textarea"]');
    const lyricsVisible = await lyricsLocator.isVisible({ timeout: 5000 }).catch(() => false);

    if (lyricsVisible) {
      await lyricsLocator.scrollIntoViewIfNeeded();
      await sleep(300);
      await lyricsLocator.click();
      await sleep(200);
      await lyricsLocator.fill(lyrics);
      await sleep(200);
      logger.info('Lyrics entered.');
    } else {
      logger.warn('Lyrics field not found — skipping lyrics.');
    }
  }

  // Fill More Options if any are specified
  const { weirdness, styleInfluence, vocalGender, excludeStyles } = options;
  const hasMoreOptions = weirdness != null || styleInfluence != null || vocalGender != null || excludeStyles != null;

  if (hasMoreOptions) {
    const opened = await openMoreOptions(page);
    if (opened) {
      if (weirdness != null)      await setSliderByLabel(page, 'weirdness', weirdness);
      if (styleInfluence != null) await setSliderByLabel(page, 'style influence', styleInfluence);
      if (vocalGender != null)    await setVocalGender(page, vocalGender);
      if (excludeStyles != null)  await setExcludeStyles(page, excludeStyles);
    }
  }

  // Submit via the Create button
  const btnRect = await page.evaluate(() => {
    const btn = document.querySelector('button[aria-label*="create" i]') ||
                document.querySelector('button[type="submit"]');
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

  if (!btnRect) {
    await saveDebugArtifacts(page, 'no-submit');
    throw new Error('Could not find the Create button.');
  }

  await page.mouse.click(btnRect.x, btnRect.y);
  logger.info('Form submitted — waiting for generation...');
}

/**
 * Waits for Suno to complete audio generation.
 * Intercepts API network responses and polls the DOM for completed song cards.
 *
 * @param {import('playwright').Page} page
 * @param {import('playwright').BrowserContext} context
 * @param {number} expectedCount   Minimum number of tracks to collect (default 2)
 * @param {number} timeoutMs       Max wait time in milliseconds (default 180000)
 * @returns {Promise<Array<{ title: string, audioUrl: string }>>}
 */
export async function waitForGeneration(page, context, expectedCount = 2, timeoutMs = 180000) {
  // Map of clip ID -> { title, audioUrl, status }
  const clips = new Map();

  // Track clip IDs submitted in this generation batch so we only wait for ours
  const submittedIds = new Set();

  const responseHandler = async (response) => {
    const url = response.url();
    if (!url.includes('studio-api-prod.suno.com')) return;

    try {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('application/json')) return;
      const body = await response.json().catch(() => null);
      if (!body) return;

      // Capture clip IDs from the generation submission response
      if (url.includes('/generate/v2-web') && body.clips && Array.isArray(body.clips)) {
        for (const clip of body.clips) {
          if (clip.id) {
            submittedIds.add(clip.id);
            logger.info(`Generation started — clip ID: ${clip.id}`);
          }
        }
      }

      // Parse feed/v3 responses for clip status updates
      if (url.includes('/feed/v3') && body.clips && Array.isArray(body.clips)) {
        for (const clip of body.clips) {
          if (!clip.id) continue;
          // Only track clips from this generation batch (once we know the IDs)
          // or all clips if we have no IDs yet
          if (submittedIds.size > 0 && !submittedIds.has(clip.id)) continue;

          if (clip.status === 'complete' && clip.audio_url && clip.audio_url.includes('cdn')) {
            if (!clips.has(clip.id) || clips.get(clip.id).status !== 'complete') {
              const title = clip.title || clip.metadata?.prompt || 'untitled';
              clips.set(clip.id, { title, audioUrl: clip.audio_url, status: 'complete' });
              logger.info(`Track ready: "${title}" — ${clip.audio_url}`);
            }
          } else if (clip.id && !clips.has(clip.id)) {
            clips.set(clip.id, { title: '', audioUrl: '', status: clip.status || 'pending' });
            if (clip.status) logger.debug(`Clip ${clip.id} status: ${clip.status}`);
          }
        }
      }
    } catch {
      // Non-fatal
    }
  };

  page.on('response', responseHandler);

  const deadline = Date.now() + timeoutMs;
  const completedCount = () => [...clips.values()].filter(c => c.status === 'complete').length;

  try {
    while (Date.now() < deadline) {
      const done = completedCount();
      if (done >= expectedCount) break;
      logger.debug(`Waiting for generation... (${done}/${expectedCount} complete)`);
      await sleep(3000);
    }
  } finally {
    page.off('response', responseHandler);
  }

  const completed = [...clips.values()].filter(c => c.status === 'complete');

  if (completed.length === 0) {
    await saveDebugArtifacts(page, 'timeout');
    throw new Error(`Generation timed out after ${timeoutMs / 1000}s with no completed tracks. Debug artifacts saved.`);
  }

  logger.info(`Generation complete — ${completed.length} track(s) ready.`);
  return completed;
}

// ---------------------------------------------------------------------------
// More Options helpers
// ---------------------------------------------------------------------------

async function openMoreOptions(page) {
  const btnRect = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => {
      const t = b.textContent.trim().toLowerCase();
      return t === 'more options' || t === 'more';
    });
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

  if (!btnRect) {
    logger.warn('More Options button not found — skipping extra options.');
    return false;
  }

  await page.mouse.click(btnRect.x, btnRect.y);
  await sleep(600);
  logger.info('More Options panel opened.');
  return true;
}

async function setSliderByLabel(page, labelText, value) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));

  // Suno uses custom [role="slider"] divs, not <input type="range">
  // Find the slider by aria-label and click at the proportional x-position to set the value
  const rect = await page.evaluate((label) => {
    const el = [...document.querySelectorAll('[role="slider"]')]
      .find(e => e.getAttribute('aria-label')?.toLowerCase() === label.toLowerCase());
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }, labelText);

  if (!rect) {
    logger.warn(`Slider for "${labelText}" not found — skipping.`);
    return;
  }

  const x = rect.left + (clamped / 100) * rect.width;
  const y = rect.top + rect.height / 2;
  await page.mouse.click(x, y);
  await sleep(200);
  logger.info(`${labelText} set to ${clamped}.`);
}

async function setVocalGender(page, gender) {
  const label = gender.charAt(0).toUpperCase() + gender.slice(1).toLowerCase();

  const btnRect = await page.evaluate((label) => {
    const candidates = [...document.querySelectorAll('button, [role="radio"], label')];
    const target = candidates.find(el =>
      el.textContent.trim().toLowerCase() === label.toLowerCase() &&
      el.getBoundingClientRect().width > 5
    );
    if (!target) return null;
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);

  if (btnRect) {
    await page.mouse.click(btnRect.x, btnRect.y);
    await sleep(200);
    logger.info(`Vocal gender set to "${label}".`);
  } else {
    logger.warn(`Vocal gender option "${label}" not found — skipping.`);
  }
}

async function setExcludeStyles(page, text) {
  const fieldRect = await page.evaluate(() => {
    const el = document.querySelector('input[placeholder="Exclude styles"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 20 || r.height < 5) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

  if (fieldRect) {
    await page.mouse.click(fieldRect.x, fieldRect.y);
    await sleep(200);
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.keyboard.type(text, { delay: 20 });
    logger.info(`Exclude styles set to "${text}".`);
  } else {
    logger.warn('Exclude styles field not found — skipping.');
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function saveDebugArtifacts(page, label) {
  try {
    const screenshotPath = `debug-${label}-${Date.now()}.png`;
    await page.screenshot({ path: screenshotPath, fullPage: true });
    logger.warn(`Debug screenshot saved: ${screenshotPath}`);

    const htmlPath = `debug-${label}-${Date.now()}.html`;
    const html = await page.content();
    fs.writeFileSync(htmlPath, html, 'utf8');
    logger.warn(`Debug HTML saved: ${htmlPath}`);
  } catch (artifactErr) {
    logger.error(`Failed to save debug artifacts: ${artifactErr.message}`);
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
