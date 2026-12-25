import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run } from "../utils/exec.js";
import { errorMessage } from "../utils/errors.js";

export type CveSeverity = "critical" | "high" | "moderate" | "low";

export interface CveFinding {
  package: string;
  installed: string;
  fixedIn?: string;
  severity: CveSeverity;
  title: string;
  url?: string;
  via: string; // npm audit | bun audit | composer audit | osv
}

export interface CveReport {
  tool: string;
  findings: CveFinding[];
  rawExitCode?: number;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function normalizeSeverity(value: unknown): CveSeverity {
  const raw = typeof value === "string" ? value.toLowerCase() : "";
  if (raw === "critical" || raw === "high" || raw === "low") return raw;
  if (raw === "moderate" || raw === "medium") return "moderate";
  if (raw === "info" || raw === "informational") return "low";
  return "moderate";
}

function formatFixAvailable(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (value === true) return "available";
  if (isRecord(value)) {
    const name = asString(value.name);
    const version = asString(value.version);
    if (name && version) return `${name}@${version}`;
    if (name) return name;
  }
  return undefined;
}

/**
 * Parse npm audit JSON (v7+/v10 `vulnerabilities` or legacy `advisories`).
 * Exported for tests; malformed entries are ignored rather than throwing.
 */
export function parseNpmAuditJson(json: unknown, tool: string): CveFinding[] {
  if (!isRecord(json)) return [];
  const findings: CveFinding[] = [];

  const vulnerabilities = isRecord(json.vulnerabilities) ? json.vulnerabilities : undefined;
  if (vulnerabilities) {
    for (const [pkg, rawData] of Object.entries(vulnerabilities)) {
      if (!isRecord(rawData)) continue;
      const via = Array.isArray(rawData.via) ? rawData.via : [];
      for (const entry of via) {
        // A string entry names a transitive dependency that pulls in another
        // advisory; the advisory itself appears under its own package key.
        if (typeof entry === "string") continue;
        if (!isRecord(entry)) continue;
        findings.push({
          package: asString(entry.name) || pkg,
          installed: asString(rawData.range) || asString(entry.range) || "?",
          fixedIn:
            formatFixAvailable(entry.fixAvailable) ?? formatFixAvailable(rawData.fixAvailable),
          severity: normalizeSeverity(entry.severity ?? rawData.severity),
          title: asString(entry.title) || asString(entry.name) || pkg,
          url: asString(entry.url),
          via: tool,
        });
      }
    }
  }

  const advisories = isRecord(json.advisories) ? json.advisories : undefined;
  if (advisories) {
    for (const [key, raw] of Object.entries(advisories)) {
      if (!isRecord(raw)) continue;
      const pkg = asString(raw.module_name) || asString(raw.name) || key;
      findings.push({
        package: pkg,
        installed: asString(raw.vulnerable_versions) || asString(raw.range) || "?",
        fixedIn: asString(raw.patched_versions) || formatFixAvailable(raw.fixAvailable),
        severity: normalizeSeverity(raw.severity),
        title: asString(raw.title) || asString(raw.name) || pkg,
        url: asString(raw.url),
        via: tool,
      });
    }
  }

  return findings;
}

/**
 * Parse `bun audit --json`.
 *
 * Bun emits a top-level object keyed directly by package name whose values are
 * arrays of advisories:
 *
 *   { "cross-spawn": [{ "title": "...", "severity": "critical", ... }] }
 *
 * This is not the npm `{ vulnerabilities: { pkg: { via: [...] } } }` shape.
 * Treating it as npm silently produced zero findings for every Bun project.
 */
export function parseBunAuditJson(json: unknown, tool: string): CveFinding[] {
  if (!isRecord(json)) return [];
  const findings: CveFinding[] = [];

  for (const [pkg, rawList] of Object.entries(json)) {
    if (!Array.isArray(rawList)) continue;
    for (const raw of rawList) {
      if (!isRecord(raw)) continue;
      findings.push({
        package: pkg,
        installed: asString(raw.vulnerable_versions) || asString(raw.range) || "?",
        fixedIn: asString(raw.patched_versions) || formatFixAvailable(raw.fixAvailable),
        severity: normalizeSeverity(raw.severity),
        title: asString(raw.title) || asString(raw.id) || pkg,
        url: asString(raw.url),
        via: tool,
      });
    }
  }

  return findings;
}

/** Auto-detect whether audit JSON came from npm or Bun. */
export function parseAuditJson(json: unknown, tool: string): CveFinding[] {
  if (Array.isArray(json)) {
    // Legacy flat array of advisories.
    return json.flatMap((item) =>
      isRecord(item) ? parseNpmAuditJson({ advisories: { 0: item } }, tool) : [],
    );
  }
  if (!isRecord(json)) return [];
  if (isRecord(json.vulnerabilities) || isRecord(json.advisories)) {
    return parseNpmAuditJson(json, tool);
  }
  // Bun's format: every value is an array of advisory objects.
  const entries = Object.values(json);
  if (entries.length > 0 && entries.every((value) => Array.isArray(value))) {
    return parseBunAuditJson(json, tool);
  }
  return [];
}

export async function scanNpmAudit(dir: string): Promise<CveReport> {
  const hasPackageJson = existsSync(join(dir, "package.json"));
  if (!hasPackageJson) {
    return { tool: "npm-audit", findings: [], error: "no package.json" };
  }

  // Prefer bun audit if bun.lock exists, else npm audit.
  const hasBunLock = existsSync(join(dir, "bun.lockb")) || existsSync(join(dir, "bun.lock"));
  const cmd = hasBunLock ? "bun" : "npm";
  const tool = `${cmd} audit`;

  try {
    const res = await run(cmd, ["audit", "--json"], { cwd: dir });
    // npm/bun audit exits non-zero when vulnerabilities are found; still parse.
    const text = res.stdout || res.stderr;
    if (!text.trim()) return { tool, findings: [], rawExitCode: res.exitCode };

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { tool, findings: [], error: "invalid json", rawExitCode: res.exitCode };
    }

    return {
      tool,
      findings: parseAuditJson(json, tool),
      rawExitCode: res.exitCode,
    };
  } catch (error) {
    return { tool, findings: [], error: errorMessage(error) };
  }
}

interface ComposerAdvisory {
  affectedVersions?: string;
  fixedVersions?: string;
  severity?: string;
  title?: string;
  cve?: string;
  link?: string;
  url?: string;
}

export async function scanComposerAudit(dir: string): Promise<CveReport> {
  if (!existsSync(join(dir, "composer.json"))) {
    return { tool: "composer-audit", findings: [], error: "no composer.json" };
  }

  try {
    const res = await run("composer", ["audit", "--format=json"], { cwd: dir });
    const text = res.stdout || res.stderr;
    if (!text.trim()) {
      return { tool: "composer audit", findings: [], rawExitCode: res.exitCode };
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return {
        tool: "composer audit",
        findings: [],
        error: "invalid json",
        rawExitCode: res.exitCode,
      };
    }

    if (!isRecord(json)) {
      return { tool: "composer audit", findings: [], rawExitCode: res.exitCode };
    }

    const advisories = isRecord(json.advisories) ? json.advisories : json;
    const findings: CveFinding[] = [];
    for (const [pkg, rawList] of Object.entries(advisories)) {
      if (!Array.isArray(rawList)) continue;
      for (const raw of rawList) {
        if (!isRecord(raw)) continue;
        const adv = raw as ComposerAdvisory;
        findings.push({
          package: pkg,
          installed: adv.affectedVersions || "?",
          fixedIn: adv.fixedVersions ?? undefined,
          severity: normalizeSeverity(adv.severity || "high"),
          title: adv.title || adv.cve || pkg,
          url: adv.link || adv.url,
          via: "composer audit",
        });
      }
    }
    return { tool: "composer audit", findings, rawExitCode: res.exitCode };
  } catch (error) {
    return { tool: "composer-audit", findings: [], error: errorMessage(error) };
  }
}

interface OsvVulnerability {
  id?: string;
  summary?: string;
  severity?: Array<{ score?: string }>;
}

interface OsvResponse {
  vulns?: OsvVulnerability[];
}

// Online CVE enrichment via OSV.dev (no auth, best-effort) — complements
// npm/bun/composer audit. Queries each installed package when online.
export async function queryOsvForPackages(
  packages: Array<{ name: string; version: string }>,
): Promise<CveFinding[]> {
  const findings: CveFinding[] = [];
  for (const pkg of packages.slice(0, 30)) {
    try {
      const res = await fetch("https://api.osv.dev/v1/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          package: {
            name: pkg.name,
            ecosystem: pkg.name.includes(":") ? undefined : "npm",
          },
          version: pkg.version,
        }),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as OsvResponse;
      for (const vuln of data.vulns ?? []) {
        const title = vuln.summary || vuln.id || pkg.name;
        findings.push({
          package: pkg.name,
          installed: pkg.version,
          severity: normalizeSeverity(vuln.severity?.[0]?.score ? "high" : "moderate"),
          title,
          url: vuln.id ? `https://osv.dev/vulnerability/${vuln.id}` : undefined,
          via: "osv.dev",
        });
      }
    } catch {
      // OSV is best-effort; registry audit findings still stand.
    }
  }
  return findings;
}

interface PackageJsonDeps {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export async function enrichWithOsv(dir: string): Promise<CveReport> {
  try {
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) return { tool: "osv.dev", findings: [], error: "no package.json" };
    const parsed: unknown = JSON.parse(await readFile(pkgPath, "utf-8"));
    if (!isRecord(parsed)) return { tool: "osv.dev", findings: [] };
    const pkg = parsed as PackageJsonDeps;
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const list = Object.entries(deps)
      .map(([name, ver]) => ({ name, version: String(ver).replace(/^[\^~>=<\s]+/, "") }))
      .filter((p) => /^\d/.test(p.version));
    if (list.length === 0) return { tool: "osv.dev", findings: [] };
    const findings = await queryOsvForPackages(list);
    return { tool: "osv.dev", findings };
  } catch (error) {
    return { tool: "osv.dev", findings: [], error: errorMessage(error) };
  }
}

export async function scanCve(dir: string, opts: { online?: boolean } = {}): Promise<CveReport[]> {
  const results: CveReport[] = [];
  results.push(await scanNpmAudit(dir));
  results.push(await scanComposerAudit(dir));
  if (opts.online !== false) results.push(await enrichWithOsv(dir));
  return results.filter((r) => !r.error || r.findings.length > 0);
}
