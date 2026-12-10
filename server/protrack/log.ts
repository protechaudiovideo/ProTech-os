// Logging for ProTrack's email scan and carrier lookups (audit A-TRK-13). The app logged email senders,
// subjects, body snippets around P.O. keywords and whole carrier responses (with addresses). In ProTech OS the
// progress lines are dropped and warnings/errors keep only their first message line, cut short (never the extra
// arguments, which carried response bodies and error objects).
const firstLine = (args: unknown[]) => String(args[0] ?? '').split('\n')[0]!.slice(0, 300);

export const privateConsole = {
  log: (..._args: unknown[]) => {},
  info: (..._args: unknown[]) => {},
  debug: (..._args: unknown[]) => {},
  warn: (...args: unknown[]) => console.warn(firstLine(args)),
  error: (...args: unknown[]) => console.error(firstLine(args)),
};
