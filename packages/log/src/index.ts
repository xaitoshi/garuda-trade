/**
 * The only production console callsites.
 * Call `log.info`, `log.warn`, or `log.error` from src. Tests and scripts may use console directly.
 * Arguments are forwarded unchanged, so a call prints the same line it did as console.
 */
export const log = {
  info(...args: unknown[]): void {
    console.log(...args);
  },
  warn(...args: unknown[]): void {
    console.warn(...args);
  },
  error(...args: unknown[]): void {
    console.error(...args);
  },
};
