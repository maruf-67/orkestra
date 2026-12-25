import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `orkestra down` — zero coverage. The paths that don't require killing
 * real processes: all=false with no projects, project lookup failures,
 * stale pid handling, and inactive systemd services.
 */

const h = vi.hoisted(() => ({
  getProject: vi.fn(),
  setProjectStopped: vi.fn(),
  isProcessAlive: vi.fn(),
  listProjects: vi.fn(),
  run: vi.fn(),
  cleanupLaravelProcesses: vi.fn(),
  systemd: {
    isActive: vi.fn(),
    stop: vi.fn(),
    getStatus: vi.fn(),
    getServiceName: vi.fn(),
  },
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    success: vi.fn(),
    dim: vi.fn(),
    error: vi.fn(),
    plain: vi.fn(),
  },
  spinner: () => ({ start: vi.fn(), stop: vi.fn(), succeed: vi.fn(), fail: vi.fn() }),
  heading: vi.fn(),
}));

vi.mock("../../src/state/store.js", () => ({
  getProject: h.getProject,
  setProjectStopped: h.setProjectStopped,
  isProcessAlive: h.isProcessAlive,
  listProjects: h.listProjects,
}));
vi.mock("../../src/utils/exec.js", () => ({ run: h.run }));
vi.mock("../../src/utils/laravel.js", () => ({
  cleanupLaravelProcesses: h.cleanupLaravelProcesses,
}));
vi.mock("../../src/services/systemd.js", () => ({ systemd: h.systemd }));
vi.mock("../../src/utils/logger.js", () => ({
  log: h.log,
  heading: h.heading,
  spinner: h.spinner,
}));

const { down } = await import("../../src/commands/down.js");

let dir: string;
let exitSpy: ReturnType<typeof vi.spyOn>;

class ExitCalled extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), "ork-down-"));
  exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new ExitCalled(code ?? 0);
  }) as never);
});

afterEach(async () => {
  exitSpy.mockRestore();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe("down --all", () => {
  it("reports no projects", async () => {
    h.listProjects.mockResolvedValue([]);
    await down({ all: true });
    expect(h.listProjects).toHaveBeenCalled();
    expect(h.log.info).toHaveBeenCalledWith("No projects registered.");
  });
});

describe("down project lookup failures", () => {
  it("exits when project name not found", async () => {
    h.listProjects.mockResolvedValue([]);
    await expect(down({ project: "ghost" })).rejects.toThrow(ExitCalled);
  });

  it("exits when project not registered", async () => {
    h.getProject.mockResolvedValue(null);
    await expect(down({ dir })).rejects.toThrow(ExitCalled);
  });
});

describe("down with a project", () => {
  beforeEach(() => {
    h.getProject.mockResolvedValue({
      name: "texel-api",
      path: dir,
      domain: "api.texelbd.com",
      port: 8022,
      framework: "laravel",
      pid: 1234, // required for dev server path in down()
    });
    // All systemd services inactive, stale pid
    h.isProcessAlive.mockResolvedValue(false);
    // Systemd service statuses are unknown (so stop is not called when inactive)
    h.systemd.isActive.mockResolvedValue(false);
    h.systemd.getStatus.mockResolvedValue("unknown");
    h.systemd.getServiceName.mockImplementation(
      (name: string, type: string) => `orkestra-${name}-${type}`,
    );
  });

  it("reports already stopped when stale pid and no active systemd", async () => {
    await down({ dir });

    // stale pid path: setProjectStopped called
    expect(h.setProjectStopped).toHaveBeenCalledWith(dir);
    // no systemd stops
    expect(h.systemd.stop).not.toHaveBeenCalled();
    expect(h.cleanupLaravelProcesses).not.toHaveBeenCalled();
  });

  it("stops active systemd services (stopDeployedServices)", async () => {
    h.systemd.isActive.mockResolvedValue(true);
    h.systemd.getServiceName.mockReturnValue("some-service");

    await down({ dir });

    // Each of the 4 service types: isActive true -> stop
    expect(h.systemd.stop).toHaveBeenCalled();
  });
});
