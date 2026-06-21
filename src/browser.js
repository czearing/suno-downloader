import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { chromium } from 'playwright';
import logger from './utils/logger.js';

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const CDP_PORT = 9222;
const CDP_URL = `http://localhost:${CDP_PORT}`;

/**
 * Returns true if a previous session has been saved at sessionDir.
 *
 * @param {string} sessionDir  Absolute path to the persistent profile directory
 * @returns {boolean}
 */
export function isSessionInitialized(sessionDir) {
  const prefsPath = path.join(sessionDir, 'Default', 'Preferences');
  return fs.existsSync(prefsPath);
}

/**
 * Connects to an already-running Edge CDP session, or launches a new one.
 * Edge is never killed on close so the window persists between runs.
 *
 * @param {string} sessionDir  Absolute path to the persistent profile directory
 * @returns {Promise<{ browser: import('playwright').Browser, context: import('playwright').BrowserContext, page: import('playwright').Page, edgeProcess: import('child_process').ChildProcess|null }>}
 */
export async function launchBrowser(sessionDir) {
  const already = await isCDPAvailable(CDP_URL);

  let edgeProcess = null;

  if (already) {
    logger.info('Reusing existing Edge session.');
  } else {
    logger.info(`Launching Edge with profile: ${sessionDir}`);
    edgeProcess = spawn(EDGE_PATH, [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${sessionDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-search-engine-choice-screen',
      'about:blank',
    ], {
      detached: false,
      stdio: 'ignore',
    });

    edgeProcess.on('error', (err) => {
      logger.error(`Edge process error: ${err.message}`);
    });

    await waitForCDP(CDP_URL, 20000);
  }

  const browser = await chromium.connectOverCDP(CDP_URL);
  const contexts = browser.contexts();
  const context = contexts.length > 0 ? contexts[0] : await browser.newContext();
  const pages = context.pages();
  const page = pages.length > 0 ? pages[0] : await context.newPage();

  return { browser, context, page, edgeProcess };
}

/**
 * Disconnects Playwright from Edge without killing the browser window.
 *
 * @param {import('playwright').Browser} browser
 */
export async function closeBrowser(browser) {
  try {
    await browser.close();
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function isCDPAvailable(url) {
  try {
    const res = await fetch(`${url}/json/version`);
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForCDP(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/json/version`);
      if (res.ok) return;
    } catch { /* not ready yet */ }
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error(`Edge CDP endpoint did not become available within ${timeoutMs}ms`);
}
