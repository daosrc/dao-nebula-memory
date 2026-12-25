const BOOLEAN_FLAGS = new Set([
  'json',
  'if-idle',
  'apply',
  'global',
  'pinned',
  'auto',
  'quiet',
  'open',
  'no-open',
  'include-private',
  'force',
  'all',
  'help',
  'version',
  'stdin',
  'no-llm',
  'replace',
  'merge',
  'v1',
]);

const SHORT_MAP: Record<string, string> = {
  o: 'out',
  h: 'help',
  v: 'version',
  p: 'port',
  g: 'global',
  j: 'json',
};

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let stop = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (stop) {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      stop = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const name = arg.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        flags[name] = next;
        i++;
      } else {
        flags[name] = true;
      }
      continue;
    }
    if (/^-[a-zA-Z]$/.test(arg)) {
      const long = SHORT_MAP[arg.slice(1)];
      if (!long) {
        positionals.push(arg);
        continue;
      }
      if (BOOLEAN_FLAGS.has(long)) {
        flags[long] = true;
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags[long] = next;
          i++;
        } else {
          flags[long] = true;
        }
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags };
}

export function str(flags: Record<string, string | boolean>, name: string): string | undefined {
  const v = flags[name];
  return typeof v === 'string' ? v : undefined;
}

export function bool(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true || flags[name] === 'true' || flags[name] === '1';
}

export function intFlag(flags: Record<string, string | boolean>, name: string): number | undefined {
  const v = str(flags, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
