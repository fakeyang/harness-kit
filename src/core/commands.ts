import { spawnSync } from 'node:child_process';
import { HarnessError } from './errors.ts';

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export function runCommand(
  root: string,
  command: string[],
  options: { timeoutMs?: number } = {},
): CommandResult {
  const [executable, ...args] = command;

  if (executable === undefined || executable.length === 0) {
    throw new HarnessError('empty-command', 'Cannot run an empty command.');
  }

  const result = spawnSync(executable, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });

  if (result.error !== undefined) {
    throw new HarnessError(
      'command-failed',
      `Could not run "${command.join(' ')}": ${result.error.message}`,
    );
  }

  return {
    exitCode: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function quoteShellArg(arg: string): string {
  if (arg.length > 0 && /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function commandToText(command: string[]): string {
  return command.map(quoteShellArg).join(' ');
}
