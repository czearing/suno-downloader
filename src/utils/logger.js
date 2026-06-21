/**
 * Structured console logger with ISO timestamp prefix.
 */

function timestamp() {
  return new Date().toISOString();
}

function format(level, message, ...args) {
  const extra = args.length > 0 ? ' ' + args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ') : '';
  return `[${timestamp()}] [${level}] ${message}${extra}`;
}

const logger = {
  info(message, ...args) {
    console.log(format('INFO ', message, ...args));
  },

  warn(message, ...args) {
    console.warn(format('WARN ', message, ...args));
  },

  error(message, ...args) {
    console.error(format('ERROR', message, ...args));
  },

  debug(message, ...args) {
    if (process.env.DEBUG) {
      console.log(format('DEBUG', message, ...args));
    }
  },
};

export default logger;
