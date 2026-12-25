import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const h = vi.hoisted(() => ({
  run: vi.fn(),
}));

vi.mock("../../src/utils/exec.js", () => ({ run: h.run }));

const { detectNodePackageManager, getProductionInstallPlan, installNodeDependencies } =
  await import("../../src/deployment/node-dependencies.js");
const { buildComposerInstallArgs, installComposerDependencies } =
  await import("../../src/deployment/composer.js");
import type { DeploymentContext } from "../../src/deployment/providers/types.js";

let dir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), "ork-deps-"));
  h.run.mockResolvedValue({ stdout: "installed", stderr: "", exitCode: 0 });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

function context(overrides: Partial<DeploymentContext> = {}): DeploymentContext {
  return {
    projectDir: dir,
    projectName: "app",
    branch: "main",
    config: null,
    binaries: {
      php: "php",
      composer: "composer",
      node: "node",
      bun: "bun",
      pnpm: "pnpm",
      yarn: "yarn",
      npm: "npm",
      isMise: false,
    },
    options: {},
    ...overrides,
  };
}

describe("node production install plans", () => {
  it("uses production-only flags for every package manager", () => {
    expect(getProductionInstallPlan("bun").args).toEqual([
      "install",
      "--frozen-lockfile",
      "--production",
    ]);
    expect(getProductionInstallPlan("pnpm").args).toEqual([
      "install",
      "--frozen-lockfile",
      "--prod",
    ]);
    expect(getProductionInstallPlan("npm").args).toEqual(["ci", "--omit=dev"]);
    expect(getProductionInstallPlan("yarn").args).toEqual([
      "install",
      "--immutable",
      "--production",
    ]);
  });

  it("keeps production flags on fallback installs", () => {
    expect(getProductionInstallPlan("bun").fallbackArgs).toEqual(["install", "--production"]);
    expect(getProductionInstallPlan("pnpm").fallbackArgs).toEqual(["install", "--prod"]);
    expect(getProductionInstallPlan("npm").fallbackArgs).toEqual(["install", "--omit=dev"]);
    expect(getProductionInstallPlan("yarn").fallbackArgs).toEqual(["install", "--production"]);
  });

  it("defaults to bun when no lockfile or explicit manager is given", () => {
    expect(detectNodePackageManager(dir)).toBe("bun");
  });

  it("respects an explicit package manager", async () => {
    await writeFile(join(dir, "package-lock.json"), "{}");
    expect(detectNodePackageManager(dir)).toBe("npm");
    expect(detectNodePackageManager(dir, "pnpm")).toBe("pnpm");
  });

  it("runs bun install with production omitted devDependencies", async () => {
    const result = await installNodeDependencies(context());
    expect(h.run).toHaveBeenCalledWith("bun", ["install", "--frozen-lockfile", "--production"], {
      cwd: dir,
    });
    expect(result.packageManager).toBe("bun");
  });

  it("uses production flags when falling back after a frozen-lockfile failure", async () => {
    h.run
      .mockResolvedValueOnce({ stdout: "", stderr: "lockfile out of date", exitCode: 1 })
      .mockResolvedValueOnce({ stdout: "ok", stderr: "", exitCode: 0 });

    await installNodeDependencies(context());

    expect(h.run.mock.calls[1][1]).toEqual(["install", "--production"]);
    expect(h.run.mock.calls[1][1]).toContain("--production");
  });

  it("does not mention dev install flags in fallback", async () => {
    h.run
      .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 1 })
      .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 1 });

    await expect(
      installNodeDependencies(
        context({ config: { deployment: { packageManager: "npm" } } as never }),
      ),
    ).rejects.toThrow(/production dependencies/);
    expect(h.run.mock.calls[1][1]).toEqual(["install", "--omit=dev"]);
  });
});

describe("composer production install", () => {
  it("always installs without dev dependencies and with optimized autoloader", () => {
    const args = buildComposerInstallArgs();
    expect(args).toContain("--no-dev");
    expect(args).toContain("--optimize-autoloader");
    expect(args).toContain("--no-interaction");
  });

  it("cannot be reconfigured to include dev dependencies", () => {
    const args = buildComposerInstallArgs("--prefer-source --no-interaction");
    expect(args[0]).toBe("install");
    expect(args).toContain("--no-dev");
    expect(args).toContain("--optimize-autoloader");
    expect(args).toContain("--prefer-source");
  });

  it("passes production flags to composer", async () => {
    await installComposerDependencies({ composerBinary: "/bin/composer", cwd: dir });
    const args = h.run.mock.calls[0][1] as string[];
    expect(h.run.mock.calls[0][0]).toBe("/bin/composer");
    expect(args).toContain("--no-dev");
    expect(args).toContain("--optimize-autoloader");
  });
});
