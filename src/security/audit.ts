import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

export interface AuditEvent {
  ts: string;
  action: string;
  project?: string;
  dir?: string;
  actor?: string;
  meta?: Record<string, unknown>;
  result?: "success" | "failure" | "dry-run";
}

const AUDIT_DIR = join(homedir(), ".orkestra");
const AUDIT_FILE = join(AUDIT_DIR, "audit.log.jsonl");

/**
 * Append an audit event. Returns false rather than throwing so a read-only
 * home directory does not break a scan, but callers must report whether the
 * event was actually persisted instead of claiming success unconditionally.
 */
export async function appendAudit(event: Omit<AuditEvent, "ts">): Promise<boolean> {
  const rec: AuditEvent = { ts: new Date().toISOString(), ...event };
  try {
    if (!existsSync(AUDIT_DIR)) await mkdir(AUDIT_DIR, { recursive: true });
    await appendFile(AUDIT_FILE, JSON.stringify(rec) + "\n", "utf-8");
    return true;
  } catch {
    return false;
  }
}

export async function readAudit(limit = 100): Promise<AuditEvent[]> {
  if (!existsSync(AUDIT_FILE)) return [];
  let text: string;
  try {
    text = await readFile(AUDIT_FILE, "utf-8");
  } catch {
    return [];
  }
  const lines = text.trim().split("\n").filter(Boolean);
  const last = lines.slice(-limit);
  const events: AuditEvent[] = [];
  for (const line of last) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as { ts?: unknown }).ts === "string" &&
        typeof (parsed as { action?: unknown }).action === "string"
      ) {
        events.push(parsed as AuditEvent);
      }
    } catch {
      // Skip corrupt lines rather than failing the entire history read.
    }
  }
  return events;
}

export async function auditSummary(): Promise<{
  total: number;
  byAction: Record<string, number>;
  recent: AuditEvent[];
}> {
  const all = await readAudit(1000);
  const byAction: Record<string, number> = {};
  for (const e of all) byAction[e.action] = (byAction[e.action] || 0) + 1;
  return { total: all.length, byAction, recent: all.slice(-20).reverse() };
}
