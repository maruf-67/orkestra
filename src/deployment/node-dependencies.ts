import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DeploymentContext } from "./providers/types.js";
import { run } from "../utils/exec.js";

export type NodePackageManager = "bun" | "pnpm" | "npm" | "yarn";

const NODE_PACKAGE_MANAGERS: readonly NodePackageManager[] = ["bun", "pnpm", "npm", "yarn"];

/**
 * Resolve the package manager for a Node project.
 *
 * Bun is the default when no lockfile matches because deployments target
 * production installs and Bun is the preferred runtime here. An explicit
 * value from `.orkestra.yml` always wins.
 */
export function detectNodePackageManager(dir: string, explicitPm?: string): NodePackageManager {
  if (
    explicitPm &&
    explicitPm !== "auto" &&
    NODE_PACKAGE_MANAGERS.includes(explicitPm as NodePackageManager)
  ) {
    return explicitPm as NodePackageManager;
  }
  if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))) return "bun";
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "package-lock.json"))) return "npm";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  return "bun";
}

export interface InstallPlan {
  args: string[];
  fallbackArgs: string[];
}

/**
 * Production-only dependency install plans.
 *
 * Deployments must not install devDependencies on the target host. Every
 * package manager spells "omit dev" differently, so the mapping is centralised
 * here and covered by tests instead of being copy-pasted into each provider.
 */
export function getProductionInstallPlan(pm: NodePackageManager): InstallPlan {
  switch (pm) {
    case "bun":
      return {
        args: ["install", "--frozen-lockfile", "--production"],
        fallbackArgs: ["install", "--production"],
      };
    case "pnpm":
      return {
        args: ["install", "--frozen-lockfile", "--prod"],
        fallbackArgs: ["install", "--prod"],
      };
    case "npm":
      return {
        args: ["ci", "--omit=dev"],
        fallbackArgs: ["install", "--omit=dev"],
      };
    case "yarn":
      return {
        args: ["install", "--immutable", "--production"],
        fallbackArgs: ["install", "--production"],
      };
  }
}

export async function installNodeDependencies(
  context: DeploymentContext,
): Promise<{ durationMs: number; output: string; packageManager: NodePackageManager }> {
  const start = Date.now();
  const explicitPm = context.config?.deployment?.packageManager || context.config?.packageManager;
  const pm = detectNodePackageManager(context.projectDir, explicitPm);
  const cmd = context.binaries[pm] || pm;
  const plan = getProductionInstallPlan(pm);

  const res = await run(cmd, plan.args, { cwd: context.projectDir });
  if (res.exitCode !== 0) {
    // Fallback when a lockfile is out of sync: still production-only.
    const fallback = await run(cmd, plan.fallbackArgs, { cwd: context.projectDir });
    if (fallback.exitCode !== 0) {
      throw new Error(
        `Failed to install production dependencies with ${pm}:\n` +
          `${fallback.stderr || fallback.stdout || res.stderr || res.stdout}`,
      );
    }
    return {
      durationMs: Date.now() - start,
      output: fallback.stdout || fallback.stderr,
      packageManager: pm,
    };
  }

  return {
    durationMs: Date.now() - start,
    output: res.stdout || res.stderr,
    packageManager: pm,
  };
}
