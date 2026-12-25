import { run, type ExecResult } from "../utils/exec.js";
import type { RemoteConfig } from "../config/schema.js";

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:%[\]-]*$/;
const SSH_USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/**
 * Quote a value for a POSIX remote shell.
 *
 * Single quotes preserve every character literally; the only character that
 * cannot appear inside them is a single quote, which is closed, escaped, and
 * reopened. The result is safe to interpolate into the command passed to ssh.
 */
export function shellQuote(value: string): string {
  if (value.includes("\0")) {
    throw new Error("Invalid remote command value: NUL byte is not allowed.");
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export class RemoteExecutor {
  async execute(
    remote: RemoteConfig,
    command: string,
    options?: { cwd?: string; env?: Record<string, string> },
  ): Promise<ExecResult> {
    this.validateRemote(remote);
    const target = remote.user ? `${remote.user}@${remote.host}` : remote.host;
    const sshArgs: string[] = [];

    if (remote.port) {
      sshArgs.push("-p", String(remote.port));
    }
    if (remote.sshKey) {
      sshArgs.push("-i", remote.sshKey);
    }

    sshArgs.push(target);
    sshArgs.push(buildRemoteCommand(command, options));

    return run("ssh", sshArgs);
  }

  async testConnection(remote: RemoteConfig): Promise<boolean> {
    try {
      const res = await this.execute(remote, "echo 'orkestra-ok'");
      return res.exitCode === 0 && res.stdout.includes("orkestra-ok");
    } catch {
      return false;
    }
  }

  private validateRemote(remote: RemoteConfig): void {
    if (!SSH_HOST_RE.test(remote.host)) {
      throw new Error(`Invalid SSH host: ${JSON.stringify(remote.host)}.`);
    }
    if (remote.user !== undefined && !SSH_USER_RE.test(remote.user)) {
      throw new Error(`Invalid SSH user: ${JSON.stringify(remote.user)}.`);
    }
    if (
      remote.port !== undefined &&
      (!Number.isInteger(remote.port) || remote.port < 1 || remote.port > 65535)
    ) {
      throw new Error(`Invalid SSH port: ${String(remote.port)}.`);
    }
  }
}

export function buildRemoteCommand(
  command: string,
  options?: { cwd?: string; env?: Record<string, string> },
): string {
  let remoteCommand = command;

  if (options?.cwd !== undefined) {
    if (options.cwd.length === 0) {
      throw new Error("Invalid remote working directory: expected a non-empty path.");
    }
    remoteCommand = `cd -- ${shellQuote(options.cwd)} && ${remoteCommand}`;
  }

  if (options?.env) {
    const envPrefix = Object.entries(options.env)
      .map(([key, value]) => {
        if (!ENV_KEY_RE.test(key)) {
          throw new Error(`Invalid remote environment variable name: ${JSON.stringify(key)}.`);
        }
        return `${key}=${shellQuote(value)}`;
      })
      .join(" ");
    remoteCommand = `${envPrefix} ${remoteCommand}`;
  }

  return remoteCommand;
}

export const remoteExecutor = new RemoteExecutor();
