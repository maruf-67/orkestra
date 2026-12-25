import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  runSecurityScan: vi.fn(),
  readAudit: vi.fn(),
  auditSummary: vi.fn(),
  log: {
    plain: vi.fn(),
    info: vi.fn(),
    dim: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("../../src/security/scanner.js", () => ({ runSecurityScan: h.runSecurityScan }));
vi.mock("../../src/security/audit.js", () => ({
  readAudit: h.readAudit,
  auditSummary: h.auditSummary,
}));
vi.mock("../../src/utils/logger.js", () => ({
  log: h.log,
  heading: vi.fn(),
  table: vi.fn(),
  spinner: () => ({ start: vi.fn(), stop: vi.fn(), succeed: vi.fn(), fail: vi.fn() }),
}));

const { audit } = await import("../../src/commands/audit.js");

function report(overrides: Record<string, unknown> = {}) {
  return {
    summary: { critical: 0, high: 0, medium: 0, cve: 0 },
    secrets: [],
    injection: [],
    cve: [],
    auditTrailRecorded: true,
    ...overrides,
  };
}

let originalExitCode: typeof process.exitCode;

beforeEach(() => {
  vi.clearAllMocks();
  originalExitCode = process.exitCode;
  process.exitCode = undefined;
  h.readAudit.mockResolvedValue([]);
  h.auditSummary.mockResolvedValue({ total: 0, byAction: {}, recent: [] });
});

afterEach(() => {
  process.exitCode = originalExitCode;
});

describe("audit", () => {
  it("fails closed when the target directory does not exist", async () => {
    await audit({ dir: "/definitely/not/a/real/orkestra/directory" });

    expect(process.exitCode).toBe(1);
    expect(h.runSecurityScan).not.toHaveBeenCalled();
  });

  it("sets a non-zero exit code on critical findings", async () => {
    h.runSecurityScan.mockResolvedValue(
      report({ summary: { critical: 1, high: 0, medium: 0, cve: 0 } }),
    );

    await audit({ dir: process.cwd(), online: false });

    expect(process.exitCode).toBe(1);
  });

  it("sets a non-zero exit code on critical findings in JSON mode", async () => {
    h.runSecurityScan.mockResolvedValue(
      report({ summary: { critical: 2, high: 0, medium: 0, cve: 0 } }),
    );

    await audit({ dir: process.cwd(), online: false, json: true });

    expect(process.exitCode).toBe(1);
    const printed = h.log.plain.mock.calls.map((args: unknown[]) => String(args[0])).join("\n");
    expect(() => JSON.parse(printed)).not.toThrow();
  });

  it("does not fail on warnings alone", async () => {
    h.runSecurityScan.mockResolvedValue(
      report({ summary: { critical: 0, high: 1, medium: 0, cve: 0 } }),
    );

    await audit({ dir: process.cwd(), online: false });

    expect(process.exitCode).toBeUndefined();
  });

  it("reports when the audit trail event could not be persisted", async () => {
    h.runSecurityScan.mockResolvedValue(report({ auditTrailRecorded: false }));

    await audit({ dir: process.cwd(), online: false });

    expect(h.log.warn).toHaveBeenCalledWith(
      expect.stringMatching(/Could not append the audit event/i) as never,
    );
  });
});
