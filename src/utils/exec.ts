import { execa, type Options } from "execa";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWindows } from "../platform/index.js";

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function run(
  command: string,
  args: string[] = [],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    sudo?: boolean;
    stdin?: string | "inherit" | "pipe";
  } = {},
): Promise<ExecResult> {
  const baseOptions: Options = {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    reject: false,
    stdout: "pipe",
    stderr: "pipe",
  };

  // `stdin` and `input` are mutually exclusive in execa's types; pick one.
  const stdinOptions: Options =
    typeof options.stdin === "string"
      ? { input: options.stdin }
      : { stdin: options.stdin ?? "inherit" };
  const execaOpts: Options = { ...baseOptions, ...stdinOptions };

  // No shell on any platform. Execa resolves Windows `.cmd`/`.bat` shims to
  // their full path and escapes arguments itself, so `shell: true` is neither
  // required nor safe: it would let project-controlled values (domains, names,
  // branches, paths) be interpreted by cmd.exe. On Unix, argv is passed
  // straight to execve; previously `shell: platform.shell` broke arguments
  // containing metacharacters (e.g. `git log --format=%an|||%s` silently
  // recorded author "unknown") and exposed the same injection surface.
  //
  // The one place that genuinely wants a shell, `run("sh", ["-c", ...])` in
  // utils/installer.ts, still works: `sh -c` explicitly asks for a shell.
  const cmd = options.sudo && !isWindows() ? "sudo" : command;
  const cmdArgs = options.sudo && !isWindows() ? [command, ...args] : args;

  try {
    const result = await execa(cmd, cmdArgs, execaOpts);
    return {
      stdout: String(result.stdout ?? ""),
      stderr: String(result.stderr ?? ""),
      exitCode: result.exitCode ?? 1,
    };
  } catch (error) {
    return {
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: 1,
    };
  }
}

/**
 * Write a file with elevated privileges.
 * - Unix: Uses sudo cp
 * - Windows: Uses PowerShell Start-Process with RunAs
 */
export async function sudoWriteFile(filePath: string, content: string): Promise<void> {
  // 1. Write to a temp file
  const tmpDir = await mkdtemp(join(tmpdir(), "orkestra-"));
  const tmpFile = join(tmpDir, "tmpfile");
  await writeFile(tmpFile, content, "utf-8");

  if (isWindows()) {
    // Windows: Use PowerShell to copy with elevation
    const psCommand = `Start-Process -FilePath "cmd" -ArgumentList '/c copy "${tmpFile}" "${filePath}"' -Verb RunAs -Wait`;
    const result = spawnSync("powershell.exe", ["-Command", psCommand], {
      stdio: "inherit",
    });

    if (result.status !== 0) {
      throw new Error(`Failed to write ${filePath}. Do you have Administrator access?`);
    }
  } else {
    // Unix: Use sudo cp
    const result = spawnSync("sudo", ["cp", tmpFile, filePath], {
      stdio: "inherit",
    });

    if (result.status !== 0) {
      throw new Error(`Failed to write ${filePath}. Do you have sudo access?`);
    }
  }
}

/**
 * Remove a file that may be owned by root.
 *
 * `sudoWriteFile` stages through `sudo cp`, so anything it creates is owned by
 * root and cannot be removed by the invoking user. Callers that write with it
 * must clean up with this, or they leave root-owned litter behind — which is
 * exactly what happened to the Caddy candidate config: a plain `rm` failed
 * silently and left `/etc/caddy/Caddyfile.orkestra-candidate` behind.
 */
export async function sudoRemoveFile(filePath: string): Promise<void> {
  if (isWindows()) {
    const psCommand = `Remove-Item -LiteralPath "${filePath}" -Force -ErrorAction SilentlyContinue`;
    spawnSync("powershell.exe", ["-Command", psCommand], { stdio: "ignore" });
    return;
  }
  // `-f` so a missing file is not an error; this is cleanup.
  spawnSync("sudo", ["rm", "-f", filePath], { stdio: "ignore" });
}

/**
 * Check if a command is available.
 * Uses 'which' on Unix, 'where.exe' on Windows.
 */
export async function which(command: string): Promise<string | null> {
  if (isWindows()) {
    const result = await execa("where.exe", [command], {
      reject: false,
    });
    if (result.exitCode === 0) {
      return result.stdout.trim().split(/\r?\n/)[0];
    }
  } else {
    // No shell on Unix: `command` is a literal tool name, and execing `which`
    // directly avoids handing it to a shell parser for no benefit.
    const result = await execa("which", [command], {
      reject: false,
    });
    if (result.exitCode === 0) {
      return result.stdout.trim();
    }
  }
  return null;
}

export async function isCommandAvailable(command: string): Promise<boolean> {
  return (await which(command)) !== null;
}
