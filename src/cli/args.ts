import { resolve } from 'node:path';
import type { SelectionOptions } from '../core/types.ts';

export interface CliOptions {
  command: string | undefined;
  root: string;
  json: boolean;
  apply: boolean;
  installHooks: boolean;
  noCi: boolean;
  constraints: string[];
  exclude: string[];
  report: string[];
  enforce: string[];
  ratchet: string[];
  preset: string | undefined;
  adopt: boolean;
  paths: string[];
  selftest: boolean;
  help: boolean;
  version: boolean;
  errors: string[];
}

const COMMANDS = new Set([
  'inspect',
  'plan',
  'init',
  'add',
  'retire',
  'selftest',
  'audit',
  'upgrade',
  'resolve',
  'baseline',
]);
const LIST_FLAG_FIELDS = {
  '--constraints': 'constraints',
  '--exclude': 'exclude',
  '--report': 'report',
  '--enforce': 'enforce',
  '--ratchet': 'ratchet',
  '--path': 'paths',
} as const;

function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function applyListFlag(
  options: CliOptions,
  flag: keyof typeof LIST_FLAG_FIELDS,
  raw: string,
): void {
  const values = splitList(raw);
  if (values.length === 0) {
    options.errors.push(`${flag} requires a non-empty value.`);
    return;
  }
  options[LIST_FLAG_FIELDS[flag]].push(...values);
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    command: undefined,
    root: process.cwd(),
    json: false,
    apply: false,
    installHooks: true,
    noCi: false,
    constraints: [],
    exclude: [],
    report: [],
    enforce: [],
    ratchet: [],
    preset: undefined,
    adopt: false,
    paths: [],
    selftest: false,
    help: false,
    version: false,
    errors: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;

    if (argument === '--') {
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (argument === '--version' || argument === '-v') {
      options.version = true;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    if (argument === '--apply') {
      options.apply = true;
      continue;
    }
    if (argument === '--no-hooks') {
      options.installHooks = false;
      continue;
    }
    if (argument === '--no-ci') {
      options.noCi = true;
      continue;
    }
    if (argument === '--adopt') {
      options.adopt = true;
      continue;
    }
    if (argument === '--selftest') {
      options.selftest = true;
      continue;
    }
    if (argument === '--root') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('-')) {
        options.errors.push('--root requires a path.');
      } else {
        options.root = resolve(process.cwd(), value);
        index += 1;
      }
      continue;
    }
    if (argument.startsWith('--root=')) {
      options.root = resolve(process.cwd(), argument.slice('--root='.length));
      continue;
    }

    const listFlag = (Object.keys(LIST_FLAG_FIELDS) as Array<keyof typeof LIST_FLAG_FIELDS>).find(
      (flag) => argument === flag || argument.startsWith(`${flag}=`),
    );
    if (listFlag !== undefined) {
      const raw = argument === listFlag ? argv[index + 1] : argument.slice(listFlag.length + 1);
      if (raw === undefined || raw.startsWith('-')) {
        options.errors.push(`${listFlag} requires a value.`);
      } else {
        applyListFlag(options, listFlag, raw);
        if (argument === listFlag) index += 1;
      }
      continue;
    }

    if (argument === '--preset' || argument.startsWith('--preset=')) {
      const value = argument === '--preset' ? argv[index + 1] : argument.slice('--preset='.length);
      if (value === undefined || value.length === 0 || value.startsWith('-')) {
        options.errors.push('--preset requires a name.');
      } else {
        options.preset = value;
        if (argument === '--preset') index += 1;
      }
      continue;
    }

    if (argument.startsWith('-')) {
      options.errors.push(`Unknown option: ${argument}`);
      continue;
    }
    if (options.command === undefined) {
      options.command = argument;
      continue;
    }
    options.errors.push(`Unexpected argument: ${argument}`);
  }

  if (options.command !== undefined && !COMMANDS.has(options.command)) {
    options.errors.push(`Unknown command: ${options.command}`);
  }

  if (options.command !== undefined && COMMANDS.has(options.command)) {
    const command = options.command;
    const checkAllowed = (used: boolean, label: string, allowed: string[]): void => {
      if (used && !allowed.includes(command)) {
        options.errors.push(`${label} is only valid with ${allowed.join(' or ')}.`);
      }
    };
    checkAllowed(options.constraints.length > 0, '--constraints', [
      'plan',
      'init',
      'add',
      'retire',
      'selftest',
      'baseline',
    ]);
    checkAllowed(options.exclude.length > 0, '--exclude', ['plan', 'init']);
    checkAllowed(options.preset !== undefined, '--preset', ['plan', 'init']);
    checkAllowed(options.report.length > 0, '--report', ['plan', 'init', 'add', 'upgrade']);
    checkAllowed(options.enforce.length > 0, '--enforce', ['upgrade']);
    checkAllowed(options.ratchet.length > 0, '--ratchet', ['plan', 'init', 'add', 'upgrade']);
    if (options.command === 'upgrade') {
      for (const [leftLabel, left, rightLabel, right] of [
        ['--enforce', options.enforce, '--report', options.report],
        ['--enforce', options.enforce, '--ratchet', options.ratchet],
        ['--report', options.report, '--ratchet', options.ratchet],
      ] as const) {
        if (left.some((id) => right.includes(id))) {
          options.errors.push(
            `${leftLabel} and ${rightLabel} must not specify the same constraint id in one upgrade.`,
          );
        }
      }
    } else if (options.ratchet.some((id) => options.report.includes(id))) {
      options.errors.push('--ratchet and --report must not specify the same constraint id.');
    }
    checkAllowed(options.adopt, '--adopt', ['init', 'add']);
    checkAllowed(!options.installHooks, '--no-hooks', ['init', 'add']);
    checkAllowed(options.noCi, '--no-ci', ['plan', 'init', 'add']);
    checkAllowed(options.paths.length > 0, '--path', ['resolve']);
    checkAllowed(options.selftest, '--selftest', ['upgrade', 'add', 'retire']);
    if (options.selftest && !options.apply) {
      options.errors.push('--selftest requires --apply.');
    }
    checkAllowed(options.apply, '--apply', ['upgrade', 'resolve', 'add', 'retire', 'baseline']);
  }

  return options;
}

export function selectionFromOptions(options: CliOptions): SelectionOptions {
  return {
    ...(options.constraints.length > 0 ? { constraints: options.constraints } : {}),
    ...(options.exclude.length > 0 ? { exclude: options.exclude } : {}),
    ...(options.report.length > 0 ? { report: options.report } : {}),
    ...(options.ratchet.length > 0 ? { ratchet: options.ratchet } : {}),
    ...(options.preset === undefined ? {} : { preset: options.preset }),
    ...(options.noCi ? { noCi: true } : {}),
  };
}
