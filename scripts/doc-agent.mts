import { runDocAgentCli } from '../src/cli/docAgentCli.js';

/**
 * `doc-agent` entry point: every command prints JSON on stdout (except
 * `inspect --html`), diagnostics go to stderr, so output can be piped.
 */
const code = await runDocAgentCli(process.argv.slice(2), {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text.endsWith('\n') ? text : `${text}\n`),
  cwd: () => process.cwd(),
});
const flushed = (stream: NodeJS.WriteStream) => new Promise<void>((resolve) => { stream.write('', () => resolve()); });
await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
process.exit(code);
