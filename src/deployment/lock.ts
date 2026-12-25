import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

export type DeployLockType = "deploy" | "redeploy";

interface LockRecord {
  pid: number;
  startedAt: string;
  type?: string;
}

/** Lock age after which a record is considered abandoned even if the PID is reused. */
const DEFAULT_STALE_AGE_MS = 6 * 60 * 60 * 1000;

export function getLockFilePath(projectDir: string): string {
  return join(projectDir, ".orkestra", "deploy.lock");
}

function parseLockRecord(raw: string): LockRecord | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { pid?: unknown }).pid === "number" &&
      Number.isInteger((parsed as { pid: number }).pid) &&
      (parsed as { pid: number }).pid > 0 &&
      typeof (parsed as { startedAt?: unknown }).startedAt === "string"
    ) {
      return parsed as LockRecord;
    }
  } catch {
    // Malformed lock contents are treated as an active lock; a human should
    // inspect and remove the file rather than guessing it is stale.
  }
  return null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isStale(record: LockRecord): boolean {
  if (!isProcessAlive(record.pid)) return true;
  const startedAt = Date.parse(record.startedAt);
  if (!Number.isFinite(startedAt)) return false;
  const staleAge = Number(process.env.ORKESTRA_LOCK_STALE_MS) || DEFAULT_STALE_AGE_MS;
  return Date.now() - startedAt > staleAge;
}

/**
 * Acquire the project deployment lock atomically.
 *
 * The previous implementation checked `existsSync()` and then called
 * `writeFile()`, a classic TOCTOU race: two concurrent deploys could both pass
 * the check and overwrite each other's lock. `open(..., "wx")` is exclusive and
 * atomic. A lock whose PID is gone (or that is older than the stale window) is
 * reclaimed so a crashed deploy does not require manual cleanup.
 */
export async function acquireDeployLock(
  projectDir: string,
  type: DeployLockType = "deploy",
): Promise<() => Promise<void>> {
  const lockDir = join(projectDir, ".orkestra");
  await mkdir(lockDir, { recursive: true });
  const lockPath = getLockFilePath(projectDir);
  const token = JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
    type,
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(token, "utf-8");
      } finally {
        await handle.close();
      }
      return async () => {
        await releaseDeployLock(projectDir, token);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

      let info = "unknown";
      let record: LockRecord | null = null;
      if (existsSync(lockPath)) {
        try {
          info = await readFile(lockPath, "utf-8");
          record = parseLockRecord(info);
        } catch {
          info = "unreadable";
        }
      }

      if (record && isStale(record) && attempt === 0) {
        // Reclaim the abandoned lock. If another process raced us here, the
        // next exclusive open below decides the winner.
        try {
          await unlink(lockPath);
        } catch {
          // Someone else already removed or replaced it; retry the open.
        }
        continue;
      }

      throw new Error(
        `Deployment locked! Another deployment is in progress.\nLock info: ${info}\n` +
          `If this is a stale lock, remove ${lockPath}`,
        { cause: error },
      );
    }
  }

  throw new Error(
    `Deployment locked! Could not acquire ${lockPath} after reclaiming a stale lock.`,
  );
}

async function releaseDeployLock(projectDir: string, token: string): Promise<void> {
  const lockPath = getLockFilePath(projectDir);
  try {
    if (!existsSync(lockPath)) return;
    const current = await readFile(lockPath, "utf-8");
    // Only remove the lock if it is still the one this process wrote.
    if (current === token) await unlink(lockPath);
  } catch {
    // Releasing a missing or unreadable lock is best-effort cleanup.
  }
}
