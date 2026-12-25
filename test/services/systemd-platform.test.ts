import { describe, it, expect, vi } from "vitest";

// systemd is Linux-only. On other platforms the manager must fail loudly rather
// than pretending a service was installed/restarted.
vi.mock("../../src/platform/index.js", () => ({
  isLinux: () => false,
  isMacOS: () => true,
  isWindows: () => false,
}));

const { SystemdManager } = await import("../../src/services/systemd.js");
const mgr = new SystemdManager();

describe("systemd on non-Linux platforms", () => {
  it("refuses to install a unit", async () => {
    await expect(
      mgr.installService("web", undefined, {
        projectName: "app",
        projectPath: "/srv/app",
      }),
    ).rejects.toThrow(/only supported on Linux/);
  });

  it("refuses every lifecycle operation", async () => {
    await expect(mgr.daemonReload()).rejects.toThrow(/only supported on Linux/);
    await expect(mgr.enable("orkestra-app-web.service")).rejects.toThrow(/only supported on Linux/);
    await expect(mgr.start("orkestra-app-web.service")).rejects.toThrow(/only supported on Linux/);
    await expect(mgr.restart("orkestra-app-web.service")).rejects.toThrow(
      /only supported on Linux/,
    );
    await expect(mgr.stop("orkestra-app-web.service")).rejects.toThrow(/only supported on Linux/);
  });

  it("reports inactive status and no journal instead of pretending to work", async () => {
    await expect(mgr.isActive("orkestra-app-web.service")).resolves.toBe(false);
    await expect(mgr.journal("orkestra-app-web.service")).resolves.toBe("");
  });
});
