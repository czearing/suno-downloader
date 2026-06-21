import logger from './logger.js';

/**
 * Retries an async function with exponential backoff.
 *
 * @param {() => Promise<any>} fn          Function to attempt
 * @param {number} maxAttempts             Maximum total attempts (default 3)
 * @param {number} baseDelayMs            Initial delay in ms; doubles each retry (default 2000)
 * @returns {Promise<any>}                 Resolved value from fn
 * @throws {Error}                         The last error if all attempts fail
 */
export async function retry(fn, maxAttempts = 3, baseDelayMs = 2000) {
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;

      if (attempt === maxAttempts) {
        break;
      }

      const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
      logger.warn(`Attempt ${attempt}/${maxAttempts} failed: ${err.message}. Retrying in ${delayMs}ms...`);
      await sleep(delayMs);
    }
  }

  throw lastError;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
