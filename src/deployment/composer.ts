import { run } from "../utils/exec.js";

export interface ComposerOptions {
  composerBinary?: string;
  flags?: string;
  cwd: string;
}

/** Flags that must always be present for a production Composer install. */
export const REQUIRED_COMPOSER_FLAGS = ["--no-dev", "--optimize-autoloader"] as const;

export function buildComposerInstallArgs(flags?: string): string[] {
  const defaultFlags = [
    "install",
    "--no-dev",
    "--optimize-autoloader",
    "--prefer-dist",
    "--no-interaction",
  ];
  if (!flags) return defaultFlags;

  const args = flags.split(/\s+/).filter(Boolean);
  if (!args.includes("install")) {
    args.unshift("install");
  }
  // Configuration may add flags, but it cannot turn a production deploy back
  // into one that installs devDependencies or ships an unoptimized autoloader.
  for (const required of REQUIRED_COMPOSER_FLAGS) {
    if (!args.includes(required)) args.push(required);
  }
  if (!args.includes("--no-interaction")) args.push("--no-interaction");
  return args;
}

export async function installComposerDependencies(
  options: ComposerOptions,
): Promise<{ durationMs: number; output: string }> {
  const start = Date.now();
  const binary = options.composerBinary || "composer";
  const args = buildComposerInstallArgs(options.flags);

  const result = await run(binary, args, {
    cwd: options.cwd,
  });

  const durationMs = Date.now() - start;

  if (result.exitCode !== 0) {
    throw new Error(
      `Composer install failed (exit ${result.exitCode}):\n${result.stderr || result.stdout}`,
    );
  }

  return {
    durationMs,
    output: result.stdout || result.stderr,
  };
}
