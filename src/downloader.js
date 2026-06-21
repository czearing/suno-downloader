import fs from 'fs';
import path from 'path';
import { sanitizeFilename } from './utils/sanitize.js';
import { retry } from './utils/retry.js';
import logger from './utils/logger.js';

/**
 * Formats the current date/time as YYYYMMDDHHMMSS.
 * @returns {string}
 */
function timestampSuffix() {
  const now = new Date();
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return (
    String(now.getFullYear()) +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds())
  );
}

/**
 * Downloads a single audio track and saves it as an MP3.
 *
 * @param {string}   audioUrl   Direct URL to the audio file
 * @param {string}   title      Track title (used for filename)
 * @param {string}   outputDir  Absolute path to the output directory
 * @param {Array<{name:string,value:string}>} cookies  Playwright cookie objects to forward
 * @returns {Promise<string>}   Absolute path of the saved file
 */
export async function downloadTrack(audioUrl, title, outputDir, cookies = [], index = 1) {
  const slug = sanitizeFilename(title) || 'untitled';
  const filename = `${slug}-${timestampSuffix()}-${index}.mp3`;
  const outputPath = path.join(outputDir, filename);

  logger.info(`Downloading "${title}" -> ${filename}`);

  // Only forward Suno/auth-relevant cookies — forwarding all cookies causes HTTP 494
  // (nginx "Request Header Too Large") due to Edge's extensive cookie store
  const RELEVANT_DOMAINS = ['suno.com', 'suno.ai', 'cdn1.suno.ai', 'cdn2.suno.ai'];
  const filteredCookies = cookies.filter(c =>
    RELEVANT_DOMAINS.some(d => c.domain?.includes('suno'))
  );
  const cookieHeader = filteredCookies.map(c => `${c.name}=${c.value}`).join('; ');

  await retry(async () => {
    const response = await fetch(audioUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://suno.com/',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText} for ${audioUrl}`);
    }

    const buffer = await response.arrayBuffer();
    fs.writeFileSync(outputPath, Buffer.from(buffer));
    logger.info(`Saved: ${outputPath}`);
  }, 3, 2000);

  return outputPath;
}

/**
 * Downloads all tracks concurrently.
 *
 * @param {Array<{ title: string, audioUrl: string }>} tracks
 * @param {string}   outputDir
 * @param {Array}    cookies
 * @returns {Promise<string[]>}  Array of saved file paths
 */
export async function downloadAll(tracks, outputDir, cookies = []) {
  const results = await Promise.allSettled(
    tracks.map((track, i) => downloadTrack(track.audioUrl, track.title, outputDir, cookies, i + 1))
  );

  const paths = [];
  for (const result of results) {
    if (result.status === 'fulfilled') {
      paths.push(result.value);
    } else {
      logger.error(`Failed to download track: ${result.reason?.message}`);
    }
  }

  return paths;
}
