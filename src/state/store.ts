import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { getPlatform } from "../platform/index.js";
import { log } from "../utils/logger.js";

export interface ProjectState {
  name: string;
  domain: string;
  port: number;
  framework: string;
  proxy: string;
  path: string;
  registeredAt: string;
  pid?: number;
  startedAt?: string;
  reverbPort?: number;
  reverbDomain?: string;
}

export interface State {
  projects: Record<string, ProjectState>;
  allocatedPorts: number[];
}

function emptyState(): State {
  return { projects: {}, allocatedPorts: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isState(value: unknown): value is State {
  if (!isRecord(value)) return false;
  if (!isRecord(value.projects) || !Array.isArray(value.allocatedPorts)) return false;
  if (!value.allocatedPorts.every((p) => typeof p === "number" && Number.isFinite(p))) return false;
  return Object.values(value.projects).every(
    (project) =>
      isRecord(project) &&
      typeof project.name === "string" &&
      typeof project.domain === "string" &&
      typeof project.port === "number" &&
      typeof project.framework === "string" &&
      typeof project.proxy === "string" &&
      typeof project.path === "string" &&
      typeof project.registeredAt === "string",
  );
}

function getStatePath(): string {
  const platform = getPlatform();
  return join(platform.configDir, "state.json");
}

export async function loadState(): Promise<State> {
  const statePath = getStatePath();
  if (!existsSync(statePath)) {
    return emptyState();
  }
  try {
    const data = await readFile(statePath, "utf-8");
    const parsed: unknown = JSON.parse(data);
    if (!isState(parsed)) {
      throw new Error("state file does not match the expected shape");
    }
    return parsed;
  } catch (error) {
    // Never silently discard a corrupt state file: move it aside so the operator
    // can inspect it and so the next save cannot overwrite the evidence.
    const backupPath = `${statePath}.corrupt-${Date.now()}`;
    try {
      if (existsSync(statePath)) await rename(statePath, backupPath);
    } catch {
      // Best-effort quarantine; still warn and continue with empty state.
    }
    log.warn(
      `Could not read state file ${statePath}: ${
        error instanceof Error ? error.message : String(error)
      }. ` + `Moved it to ${backupPath} and continuing with empty state.`,
    );
    return emptyState();
  }
}

/**
 * Persist state atomically.
 *
 * Writing directly to `state.json` meant a crash mid-write left truncated JSON
 * and every registered project silently vanished on the next read. The new
 * contents are written to a sibling temp file and renamed into place, which is
 * atomic on the same filesystem.
 */
export async function saveState(state: State): Promise<void> {
  const statePath = getStatePath();
  const dir = getPlatform().configDir;
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
  const tmpPath = `${statePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(state, null, 2), { encoding: "utf-8", mode: 0o600 });
    await rename(tmpPath, statePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export async function registerProject(project: ProjectState): Promise<void> {
  const state = await loadState();
  state.projects[project.path] = project;
  if (!state.allocatedPorts.includes(project.port)) {
    state.allocatedPorts.push(project.port);
  }
  await saveState(state);
}

export async function unregisterProject(projectPath: string): Promise<void> {
  const state = await loadState();
  const project = state.projects[projectPath];
  if (project) {
    state.allocatedPorts = state.allocatedPorts.filter((p) => p !== project.port);
    delete state.projects[projectPath];
    await saveState(state);
  }
}

export async function getProject(projectPath: string): Promise<ProjectState | null> {
  const state = await loadState();
  return state.projects[projectPath] || null;
}

export async function listProjects(): Promise<ProjectState[]> {
  const state = await loadState();
  return Object.values(state.projects);
}

export async function isPortAllocated(port: number): Promise<boolean> {
  const state = await loadState();
  return state.allocatedPorts.includes(port);
}

export async function setProjectRunning(projectPath: string, pid: number): Promise<void> {
  const state = await loadState();
  const project = state.projects[projectPath];
  if (project) {
    project.pid = pid;
    project.startedAt = new Date().toISOString();
    await saveState(state);
  }
}

export async function setProjectStopped(projectPath: string): Promise<void> {
  const state = await loadState();
  const project = state.projects[projectPath];
  if (project) {
    delete project.pid;
    delete project.startedAt;
    await saveState(state);
  }
}

export async function updateProjectPort(projectPath: string, newPort: number): Promise<void> {
  const state = await loadState();
  const project = state.projects[projectPath];
  if (project) {
    // Remove old port from allocated ports
    state.allocatedPorts = state.allocatedPorts.filter((p) => p !== project.port);
    // Add new port
    if (!state.allocatedPorts.includes(newPort)) {
      state.allocatedPorts.push(newPort);
    }
    project.port = newPort;
    await saveState(state);
  }
}

export async function isProcessAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
