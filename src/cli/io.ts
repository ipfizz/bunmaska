/** One line per call: results to stdout, warnings and failures to stderr. */
export const out = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

export const err = (text: string): void => {
  process.stderr.write(`${text}\n`);
};
