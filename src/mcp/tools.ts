import { deploymentPipeline } from "../deployment/pipeline.js";
import { listProjects, getProject } from "../state/store.js";
import { servicesManager } from "../services/manager.js";
import { systemd } from "../services/systemd.js";
import { OsServiceProvider } from "../providers/service/service.js";
import { performDeploymentHealthChecks } from "../deployment/health.js";
import { getLastSuccessfulDeployment } from "../deployment/history.js";
import { checkoutCommit } from "../deployment/git.js";
import { installComposerDependencies } from "../deployment/composer.js";
import { optimizeLaravel } from "../deployment/laravel.js";
import { detectCapabilities } from "../deployment/detector.js";
import { readLogs } from "../utils/logger-file.js";
import { loadConfig } from "../config/loader.js";
import { collectMonitoringSnapshot } from "../monitoring/collector.js";
import { providerRegistry } from "../deployment/providers/registry.js";
import { resolveBinaries } from "../services/mise-resolver.js";
import { detectDatabases } from "../detection/database.js";
import { resolve, basename } from "node:path";
import { runSecurityScan } from "../security/scanner.js";
import { readAudit, auditSummary } from "../security/audit.js";
import {
  GIT_STRATEGIES,
  SERVICE_ACTIONS,
  requireEnum,
  requireOptionalEnum,
  requireServiceName,
  requireProjectDir,
  requireCommitSha,
  requirePort,
  requireLimit,
  requireGitBranchName,
} from "../config/enums.js";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "orkestra_deploy",
    description:
      "Deploy a Laravel, Next.js, or Nuxt project with Git sync, Dependencies, Build, Systemd services, Caddy reverse proxy, and Health checks.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Absolute path to the project directory" },
        branch: { type: "string", description: "Git branch to deploy (e.g. main)" },
        strategy: {
          type: "string",
          enum: ["reset", "pull"],
          description: "Git sync strategy (default: reset)",
        },
        dryRun: {
          type: "boolean",
          description: "If true, simulates the deployment without executing destructive actions",
        },
        noMigrate: { type: "boolean", description: "If true, skips database migrations" },
        noRestart: { type: "boolean", description: "If true, skips restarting services" },
      },
    },
  },
  {
    name: "orkestra_monitor",
    description:
      "Collect real-time system performance metrics (CPU, RAM, Disk, Load), infrastructure services (Caddy, Redis, PostgreSQL, MySQL), and application systemd process metrics.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Optional project name to filter" },
      },
    },
  },
  {
    name: "orkestra_inspect",
    description:
      "Inspect project framework, package manager, runtimes (Node/Bun/PHP), ports, services, database drivers, and reverse proxy settings.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Project directory path" },
      },
    },
  },
  {
    name: "orkestra_status",
    description:
      "Get the status of all registered Orkestra projects, local URLs, ports, and running process IDs.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Optional project name to filter" },
      },
    },
  },
  {
    name: "orkestra_services_status",
    description:
      "Inspect live systemd service status for Octane, Queue Workers, Reverb WebSockets, Next/Nuxt Web SSR, Caddy, Redis, and MySQL.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name" },
      },
    },
  },
  {
    name: "orkestra_services_action",
    description: "Start, stop, restart, or reload a specific systemd or system service.",
    inputSchema: {
      type: "object",
      properties: {
        serviceName: { type: "string", description: "Name of the systemd unit or system service" },
        action: {
          type: "string",
          enum: ["start", "stop", "restart", "reload"],
          description: "Action to perform",
        },
      },
      required: ["serviceName", "action"],
    },
  },
  {
    name: "orkestra_logs",
    description: "Retrieve recent stdout and stderr logs for a project.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Project directory" },
        project: { type: "string", description: "Project name" },
        limit: { type: "number", description: "Maximum log entries to return (default: 50)" },
      },
    },
  },
  {
    name: "orkestra_health_check",
    description:
      "Run comprehensive health checks against an API endpoint, WebSocket port, and active systemd units.",
    inputSchema: {
      type: "object",
      properties: {
        apiUrl: { type: "string", description: "URL to HTTP GET check" },
        reverbPort: { type: "number", description: "Reverb WebSocket TCP port" },
        projectName: { type: "string", description: "Project name to verify systemd units" },
      },
    },
  },
  {
    name: "orkestra_rollback",
    description:
      "Rollback a project deployment to the previous successful commit or a specific commit SHA.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Project directory" },
        project: { type: "string", description: "Project name" },
        toCommit: { type: "string", description: "Optional specific commit SHA to checkout" },
      },
    },
  },
  {
    name: "orkestra_audit",
    description:
      "Full security audit bundle: leak/hardcoded secrets & PII (AWS keys, private keys, passwords, credit cards, BD NID/phone), injection/validation gaps (SQLi, command injection, XSS, missing zod/FormRequest), online CVE via npm audit + composer audit, and appends to audit trail (~/.orkestra/audit.log.jsonl). Use for Orkestra itself and Texel apps.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Project directory (default: cwd)" },
        noOnline: { type: "boolean", description: "Skip online CVE registry checks" },
      },
    },
  },
  {
    name: "orkestra_security_scan",
    description: "Alias for orkestra_audit — same bundle (secrets/PII + injection + CVE + audit).",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Project directory" },
        noOnline: { type: "boolean", description: "Skip online CVE checks" },
      },
    },
  },
  {
    name: "orkestra_audit_history",
    description: "Read audit trail: last scans and deploy events from ~/.orkestra/audit.log.jsonl.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max events to return (default 20)" },
      },
    },
  },
];

/**
 * Every tool validates its arguments here.
 *
 * The `inputSchema` on each definition is advisory: it is sent to the client so a
 * model can produce sensible arguments, but nothing on the server ever checked
 * them, because `args` arrived as `Record<string, any>`. So a wrong value did
 * something arbitrary and reported success — `strategy: "pull"` when `reset` was
 * documented, `action: "enable"` which matched no branch and quietly did nothing
 * while returning `{ success: true, ... }`, and `serviceName` handed unvalidated
 * to `sudo systemctl`.
 *
 * Validating at this boundary means a bad value is refused before it reaches git,
 * systemd or the filesystem.
 */
function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw new Error(`Invalid ${field}: expected a boolean.`);
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new Error(`Invalid ${field}: expected a string.`);
  }
  return value;
}

export async function handleMcpToolCall(
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    case "orkestra_deploy": {
      const report = await deploymentPipeline.execute({
        dir: requireProjectDir(args.dir),
        branch:
          optionalString(args.branch, "branch") === undefined
            ? undefined
            : requireGitBranchName(args.branch),
        // git.ts treats any value that is not exactly "reset" as a pull, so an
        // unrecognised strategy silently ran the wrong git operation.
        strategy: requireOptionalEnum(args.strategy, GIT_STRATEGIES, "strategy"),
        dryRun: optionalBoolean(args.dryRun, "dryRun"),
        noMigrate: optionalBoolean(args.noMigrate, "noMigrate"),
        noRestart: optionalBoolean(args.noRestart, "noRestart"),
      });
      return report;
    }

    case "orkestra_monitor": {
      const snapshot = await collectMonitoringSnapshot();
      const projectFilter = optionalString(args.project, "project");
      if (projectFilter) {
        snapshot.applications = snapshot.applications.filter((a) =>
          a.project.toLowerCase().includes(projectFilter.toLowerCase()),
        );
      }
      return snapshot;
    }

    case "orkestra_inspect": {
      const targetDir = resolve(requireProjectDir(args.dir));
      const config = await loadConfig(targetDir);
      const existingProject = await getProject(targetDir);
      const resolved = await providerRegistry.resolve(targetDir);
      const binaries = await resolveBinaries(targetDir);
      const databases = await detectDatabases(targetDir);

      return {
        project: config?.name || existingProject?.name || basename(targetDir),
        path: targetDir,
        framework: resolved?.detection.framework || "unknown",
        version: resolved?.detection.version,
        language: resolved?.detection.language || "unknown",
        packageManager: resolved?.detection.packageManager || "unknown",
        runtime: resolved?.detection.runtime || "node",
        binaries,
        databases: databases.filter((d) => d.detected).map((d) => d.name),
        capabilities: resolved?.detection.capabilities || {},
      };
    }

    case "orkestra_status": {
      const projects = await listProjects();
      const projectFilter = optionalString(args.project, "project");
      if (projectFilter) {
        return projects.filter(
          (p) =>
            p.name.toLowerCase() === projectFilter.toLowerCase() ||
            p.path.toLowerCase().includes(projectFilter.toLowerCase()),
        );
      }
      return projects;
    }

    case "orkestra_services_status": {
      const osService = new OsServiceProvider();
      const allProjects = await listProjects();
      const projectFilter = optionalString(args.project, "project");
      const targetProjects = projectFilter
        ? allProjects.filter((p) => p.name.toLowerCase() === projectFilter.toLowerCase())
        : allProjects;

      const projectStatuses = [];
      for (const p of targetProjects) {
        const st = await servicesManager.getProjectServicesStatus(p.name);
        projectStatuses.push(st);
      }

      const [caddy, redis, postgresql, mysql] = await Promise.all([
        osService.status("caddy"),
        osService.status("redis"),
        osService.status("postgresql"),
        osService.status("mysql"),
      ]);

      return {
        projects: projectStatuses,
        system: { caddy, redis, postgresql, mysql },
      };
    }

    case "orkestra_services_action": {
      // Previously an unrecognised action matched no branch, did nothing at all,
      // and still returned { serviceName, action, currentStatus } — a caller
      // asking to "enable" a unit was told it had.
      const serviceName = requireServiceName(args.serviceName);
      const action = requireEnum(args.action, SERVICE_ACTIONS, "action");

      if (action === "start") await systemd.start(serviceName);
      else if (action === "stop") await systemd.stop(serviceName);
      else if (action === "restart") await systemd.restart(serviceName);
      else await systemd.reload(serviceName);

      const currentStatus = await systemd.getStatus(serviceName);
      return { serviceName, action, currentStatus };
    }

    case "orkestra_logs": {
      const projectDir = resolve(requireProjectDir(args.dir));
      const config = await loadConfig(projectDir);
      const projectName =
        optionalString(args.project, "project") || config?.name || basename(projectDir);
      const entries = readLogs(projectDir, projectName, {
        limit: requireLimit(args.limit, 1000) ?? 50,
      });
      return { project: projectName, entries };
    }

    case "orkestra_health_check": {
      const health = await performDeploymentHealthChecks({
        apiUrl: optionalString(args.apiUrl, "apiUrl"),
        reverbPort:
          args.reverbPort === undefined ? undefined : requirePort(args.reverbPort, "reverbPort"),
        projectName: optionalString(args.projectName, "projectName"),
        services: { octane: true, queue: true, reverb: true },
      });
      return health;
    }

    case "orkestra_rollback": {
      const projectDir = resolve(requireProjectDir(args.dir));
      const config = await loadConfig(projectDir);
      const projectName =
        optionalString(args.project, "project") || config?.name || basename(projectDir);

      // Constrained to hex so a branch or tag cannot be passed off as a commit,
      // and so a leading "-" cannot be read by git as an option.
      let targetCommit = args.toCommit === undefined ? undefined : requireCommitSha(args.toCommit);
      if (!targetCommit) {
        const lastSuccess = await getLastSuccessfulDeployment(projectName);
        if (!lastSuccess?.previousCommit) {
          throw new Error(`No previous commit found to rollback to for ${projectName}`);
        }
        targetCommit = lastSuccess.previousCommit;
      }

      await checkoutCommit(projectDir, targetCommit);
      const capabilities = await detectCapabilities(projectDir);
      await installComposerDependencies({
        composerBinary: capabilities.composerBinary,
        cwd: projectDir,
      });
      if (capabilities.isLaravel) {
        await optimizeLaravel({ phpBinary: capabilities.phpBinary, cwd: projectDir });
      }
      await servicesManager.restartProjectServices(projectName, {
        octane: capabilities.hasOctane,
        queue: capabilities.hasQueue,
        reverb: capabilities.hasReverb,
      });

      return {
        success: true,
        project: projectName,
        rolledBackToCommit: targetCommit,
      };
    }

    case "orkestra_audit":
    case "orkestra_security_scan": {
      const targetDir = resolve(requireProjectDir(args.dir));
      const report = await runSecurityScan(targetDir, { onlineCve: !args.noOnline });
      return report;
    }
    case "orkestra_audit_history": {
      const summary = await auditSummary();
      const recent = await readAudit(requireLimit(args.limit, 500) ?? 20);
      return { summary, recent };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}
