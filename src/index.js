#!/usr/bin/env node

import 'dotenv/config';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createInterface } from 'readline';
import { program } from 'commander';

import logger from './utils/logger.js';
import { isSessionInitialized, launchBrowser, closeBrowser } from './browser.js';
import { checkAuth, enterPromptAndSubmit, waitForGeneration } from './automation.js';
import { downloadAll } from './downloader.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// CLI definition
// ---------------------------------------------------------------------------

program
  .name('suno-dl')
  .description('Download AI-generated songs from Suno via browser automation.')
  .option('-p, --prompt <text>', 'Style description for the Styles field (required unless --login)')
  .option('-l, --lyrics <text>', 'Lyrics to place in the Lyrics field (overrides SUNO_LYRICS env var)')
  .option('--lyrics-file <path>', 'Path to a text file whose contents are used as lyrics')
  .option('-c, --count <n>', 'Number of tracks to wait for', '2')
  .option('-o, --output <dir>', 'Output directory for MP3 files', './downloads')
  .option('-t, --timeout <seconds>', 'Max seconds to wait for generation', '300')
  .option('--login', 'Force re-authentication (opens browser for manual login)')
  .option('--weirdness <n>', 'Weirdness level 0–100', '40')
  .option('--style-influence <n>', 'Style influence 0–100', '70')
  .option('--vocal-gender <gender>', 'Vocal gender: male, female, mixed, or none')
  .option('--exclude-styles <text>', 'Styles to exclude from generation')
  .parse(process.argv);

const opts = program.opts();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function askUser(question) {
  return new Promise(resolve => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, answer => {
      rl.close();
      resolve(answer);
    });
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

let browser = null;
let edgeProcess = null;

async function main() {
  if (!opts.login && !opts.prompt) {
    logger.error('--prompt <text> is required unless --login is specified.');
    process.exit(1);
  }

  if (opts.prompt && opts.prompt.length > 1000) {
    logger.error(`Prompt is ${opts.prompt.length} characters — Suno's limit is 1000. Trim before submitting.`);
    process.exit(1);
  }

  const sessionDir = path.resolve(PROJECT_ROOT, 'session');
  const outputDir = path.resolve(opts.output);
  const expectedCount = parseInt(opts.count, 10) || 2;
  const timeoutMs = (parseInt(opts.timeout, 10) || 300) * 1000;

  // Resolve lyrics: --lyrics flag > --lyrics-file > SUNO_LYRICS env var
  let lyrics = opts.lyrics || process.env.SUNO_LYRICS || null;
  if (opts.lyricsFile) {
    try {
      lyrics = fs.readFileSync(path.resolve(opts.lyricsFile), 'utf8').trim();
      logger.info(`Lyrics loaded from file: ${opts.lyricsFile}`);
    } catch (err) {
      logger.error(`Could not read lyrics file: ${err.message}`);
      process.exit(1);
    }
  }
  if (lyrics) logger.info('Lyrics will be included in generation.');

  const moreOptions = {
    weirdness:      opts.weirdness      != null ? parseInt(opts.weirdness, 10)      : null,
    styleInfluence: opts.styleInfluence != null ? parseInt(opts.styleInfluence, 10) : null,
    vocalGender:    opts.vocalGender    || null,
    excludeStyles:  opts.excludeStyles  || null,
  };

  fs.mkdirSync(outputDir, { recursive: true });

  const needsLogin = opts.login || !isSessionInitialized(sessionDir);

  // ------ Login flow ------
  if (needsLogin) {
    logger.info('Starting login flow — Edge will open for manual login.');
    ({ browser, edgeProcess } = await launchBrowser(sessionDir));
    const context = browser.contexts()[0];
    const page = context.pages()[0] || await context.newPage();

    await page.goto('https://suno.com', { waitUntil: 'load', timeout: 30000 });

    await askUser(
      '\nPlease log in to Suno in the browser window, then press Enter to continue...\n'
    );

    logger.info('Login acknowledged — session saved.');

    if (!opts.prompt) {
      logger.info('Login complete. Run again with --prompt to generate tracks.');
      await closeBrowser(browser);
      return;
    }

    // Continue into generation with the now-authenticated context
    await page.goto('https://suno.com/create', { waitUntil: 'load', timeout: 30000 });
    await enterPromptAndSubmit(page, opts.prompt, lyrics, moreOptions);
    const tracks = await waitForGeneration(page, context, expectedCount, timeoutMs);
    const cookies = await context.cookies();
    const savedPaths = await downloadAll(tracks, outputDir, cookies);
    printSummary(savedPaths);
    return;
  }

  // ------ Normal flow ------
  ({ browser, edgeProcess } = await launchBrowser(sessionDir));
  const context = browser.contexts()[0];
  const page = context.pages()[0] || await context.newPage();

  const authenticated = await checkAuth(page);
  if (!authenticated) {
    logger.warn('Session appears expired. Re-run with --login to authenticate.');
    await closeBrowser(browser);
    process.exit(1);
  }

  await enterPromptAndSubmit(page, opts.prompt, lyrics, moreOptions);
  const tracks = await waitForGeneration(page, context, expectedCount, timeoutMs);
  const cookies = await context.cookies();
  const savedPaths = await downloadAll(tracks, outputDir, cookies);
  printSummary(savedPaths);
}

function printSummary(savedPaths) {
  if (savedPaths.length === 0) {
    logger.warn('No files were saved.');
    return;
  }
  logger.info(`\nDone! ${savedPaths.length} file(s) saved:`);
  for (const p of savedPaths) {
    logger.info(`  ${p}`);
  }
}

// ---------------------------------------------------------------------------
// Error handling & cleanup
// ---------------------------------------------------------------------------

async function shutdown(exitCode = 0) {
  if (browser || edgeProcess) {
    try {
      await closeBrowser(browser);
    } catch { /* ignore */ }
  }
  process.exit(exitCode);
}

process.on('unhandledRejection', async (reason) => {
  logger.error('Unhandled rejection:', reason instanceof Error ? reason.message : String(reason));
  await shutdown(1);
});

process.on('uncaughtException', async (err) => {
  logger.error('Uncaught exception:', err.message);
  await shutdown(1);
});

main()
  .then(() => shutdown(0))
  .catch(async (err) => {
    logger.error(`Fatal error: ${err.message}`);
    await shutdown(1);
  });
