import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  registerProject,
  unregisterProject,
  listProjects,
  loadState,
  saveState,
} from "../../src/state/store.js";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as logger from "../../src/utils/logger.js";

// Mock the platform to use a temp dir
vi.mock("../../src/platform/index.js", () => ({
  getPlatform: () => ({
    hostsFile: "/tmp/hosts",
    shell: "/bin/sh",
    shellArgs: ["-c"],
    configDir: join(tmpdir(), "orkestra-test-state"),
    caddyConfigDir: "/tmp/caddy",
    caddyReloadCmd: ["caddy", "reload"],
    serviceManager: "systemctl",
  }),
  isWindows: () => false,
  isMacOS: () => false,
  isLinux: () => true,
}));

describe("state store", () => {
  beforeEach(async () => {
    const dir = join(tmpdir(), "orkestra-test-state");
    await rm(dir, { recursive: true, force: true });
  });

  afterEach(async () => {
    const dir = join(tmpdir(), "orkestra-test-state");
    await rm(dir, { recursive: true, force: true });
  });

  it("registers and lists a project", async () => {
    await registerProject({
      name: "test-app",
      domain: "test-app.test",
      port: 8000,
      framework: "laravel",
      proxy: "caddy",
      path: "/tmp/test-app",
      registeredAt: new Date().toISOString(),
    });

    const projects = await listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe("test-app");
    expect(projects[0].domain).toBe("test-app.test");
  });

  it("unregisters a project", async () => {
    await registerProject({
      name: "test-app",
      domain: "test-app.test",
      port: 8000,
      framework: "laravel",
      proxy: "caddy",
      path: "/tmp/test-app",
      registeredAt: new Date().toISOString(),
    });

    await unregisterProject("/tmp/test-app");

    const projects = await listProjects();
    expect(projects).toHaveLength(0);
  });

  it("writes state atomically and leaves no temporary files", async () => {
    await saveState({
      projects: {
        "/tmp/test-app": {
          name: "test-app",
          domain: "test-app.test",
          port: 8000,
          framework: "laravel",
          proxy: "caddy",
          path: "/tmp/test-app",
          registeredAt: new Date().toISOString(),
        },
      },
      allocatedPorts: [8000],
    });

    const dir = join(tmpdir(), "orkestra-test-state");
    const files = await readdir(dir);
    expect(files).toEqual(["state.json"]);
    const parsed = JSON.parse(await readFile(join(dir, "state.json"), "utf-8"));
    expect(parsed.allocatedPorts).toEqual([8000]);
  });

  it("quarantines corrupt state with a warning instead of silently discarding it", async () => {
    const dir = join(tmpdir(), "orkestra-test-state");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "state.json"), '{"projects": {', "utf-8");
    const warn = vi.spyOn(logger.log, "warn").mockImplementation(() => {});

    try {
      await expect(loadState()).resolves.toEqual({ projects: {}, allocatedPorts: [] });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/Could not read state file/);

      const files = await readdir(dir);
      expect(files).not.toContain("state.json");
      expect(files.some((f) => f.startsWith("state.json.corrupt-"))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("rejects a structurally invalid state file", async () => {
    const dir = join(tmpdir(), "orkestra-test-state");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "state.json"),
      JSON.stringify({ projects: [], allocatedPorts: "x" }),
      "utf-8",
    );
    const warn = vi.spyOn(logger.log, "warn").mockImplementation(() => {});

    try {
      await expect(loadState()).resolves.toEqual({ projects: {}, allocatedPorts: [] });
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
