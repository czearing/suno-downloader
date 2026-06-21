import slugify from 'slugify';

const MAX_LENGTH = 80;

/**
 * Converts an arbitrary song title into a safe, filesystem-friendly filename
 * (without extension). Uses slugify in strict mode (lowercase, no special chars)
 * and truncates to 80 characters.
 *
 * @param {string} title
 * @returns {string}
 */
export function sanitizeFilename(title) {
  const slug = slugify(title, {
    lower: true,
    strict: true,
    trim: true,
  });

  return slug.slice(0, MAX_LENGTH);
}
