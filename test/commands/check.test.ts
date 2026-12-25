import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const h = vi.hoisted(() => ({
  prompts: vi.fn(),
  detectFramework: vi.fn(),
  detectProxy: vi.fn(),
  log: {
    plain: vi.fn(),
    info: vi.fn(),
    dim: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("prompts", () => ({ default: h.prompts }));
vi.mock("../../src/detection/framework.js", () => ({ detectFramework: h.detectFramework }));
vi.mock("../../src/detection/proxy.js", () => ({ detectProxy: h.detectProxy }));
vi.mock("../../src/utils/logger.js", () => ({
  log: h.log,
  heading: vi.fn(),
  spinner: () => ({ start: vi.fn(), stop: vi.fn(), succeed: vi.fn(), fail: vi.fn() }),
}));

const { check } = await import("../../src/commands/check.js");

let dir: string;
let originalExitCode: typeof process.exitCode;

beforeEach(async () => {
  vi.clearAllMocks();
  originalExitCode = process.exitCode;
  process.exitCode = undefined;
  dir = await mkdtemp(join(tmpdir(), "ork-check-"));
  h.detectFramework.mockResolvedValue(null);
  h.detectProxy.mockResolvedValue(null);
});

afterEach(async () => {
  process.exitCode = originalExitCode;
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe("check", () => {
  it("reports a missing config and does not create one without --fix", async () => {
    await check({ dir });

    expect(h.log.warn).toHaveBeenCalledWith("No .orkestra.yml found in this directory");
    expect(existsSync(join(dir, ".orkestra.yml"))).toBe(false);
    expect(h.prompts).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it("creates a starter config when missing and --fix is confirmed", async () => {
    h.prompts.mockResolvedValue({ value: true });
    h.detectFramework.mockResolvedValue({ name: "next.js", version: "15.0.0", port: 3000 });
    h.detectProxy.mockResolvedValue({ name: "caddy" });

    await check({ dir, fix: true });

    const configPath = join(dir, ".orkestra.yml");
    expect(existsSync(configPath)).toBe(true);
    const content = await readFile(configPath, "utf-8");
    expect(content).toMatch(/name:/);
    expect(content).toMatch(/framework: next\.js/);
    expect(content).toMatch(/port: 3000/);
    expect(process.exitCode).toBeUndefined();
  });

  it("does not claim to fix an invalid config", async () => {
    const configPath = join(dir, ".orkestra.yml");
    const invalid = 'name: texel-api\nport: "8022"\n';
    await writeFile(configPath, invalid, "utf-8");
    h.prompts.mockResolvedValue({ value: true });

    await check({ dir, fix: true });

    expect(process.exitCode).toBe(1);
    expect(await readFile(configPath, "utf-8")).toBe(invalid);
    const warnings = h.log.warn.mock.calls.map((args: unknown[]) => String(args[0])).join("\n");
    expect(warnings).toMatch(/No automatic fixes/i);
    expect(warnings).not.toMatch(/Fixes applied/i);
    expect(h.log.success).not.toHaveBeenCalledWith("Fixes applied");
  });

  it("leaves the config untouched when the fix prompt is declined", async () => {
    await writeFile(join(dir, ".orkestra.yml"), 'name: x\nport: "bad"\n', "utf-8");
    h.prompts.mockResolvedValue({ value: false });

    await check({ dir, fix: true });

    expect(process.exitCode).toBe(1);
    expect(h.log.warn).not.toHaveBeenCalledWith(
      expect.stringMatching(/No automatic fixes/i) as never,
    );
  });
});
