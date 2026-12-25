import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDeployLock, getLockFilePath } from "../../src/deployment/lock.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ork-lock-"));
});

afterEach(async () => {
  delete process.env.ORKESTRA_LOCK_STALE_MS;
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe("deploy lock", () => {
  it("acquires the lock exclusively and releases it", async () => {
    const release = await acquireDeployLock(dir, "deploy");
    const lockPath = getLockFilePath(dir);

    expect(existsSync(lockPath)).toBe(true);
    const record = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(record.pid).toBe(process.pid);
    expect(record.type).toBe("deploy");

    await release();
    expect(existsSync(lockPath)).toBe(false);
  });

  it("refuses a second concurrent acquisition while the owner is alive", async () => {
    const release = await acquireDeployLock(dir, "deploy");
    try {
      await expect(acquireDeployLock(dir, "redeploy")).rejects.toThrow(/locked/i);
    } finally {
      await release();
    }
  });

  it("reclaims a lock whose owning process is no longer running", async () => {
    const lockPath = getLockFilePath(dir);
    await mkdir(join(dir, ".orkestra"), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ pid: 999999, startedAt: new Date().toISOString() }),
      "utf-8",
    );

    const release = await acquireDeployLock(dir, "deploy");
    expect(existsSync(lockPath)).toBe(true);
    await release();
    expect(existsSync(lockPath)).toBe(false);
  });

  it("reclaims an expired lock even if the pid was reused", async () => {
    const lockPath = getLockFilePath(dir);
    await mkdir(join(dir, ".orkestra"), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ pid: process.pid, startedAt: "2020-01-01T00:00:00.000Z" }),
      "utf-8",
    );

    const release = await acquireDeployLock(dir, "redeploy");
    await release();
  });

  it("does not silently remove a malformed lock", async () => {
    const lockPath = getLockFilePath(dir);
    await mkdir(join(dir, ".orkestra"), { recursive: true });
    await writeFile(lockPath, "not-json", "utf-8");

    await expect(acquireDeployLock(dir)).rejects.toThrow(/locked/i);
    expect(await readFile(lockPath, "utf-8")).toBe("not-json");
  });

  it("does not remove a lock that another process replaced", async () => {
    const release = await acquireDeployLock(dir, "deploy");
    const lockPath = getLockFilePath(dir);
    const replacement = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
    await writeFile(lockPath, replacement, "utf-8");

    await release();
    expect(await readFile(lockPath, "utf-8")).toBe(replacement);
  });
});
