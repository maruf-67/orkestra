import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  ApplicationProvider,
  ApplicationDetection,
  DeploymentContext,
  ServiceDefinition,
  ProxyDefinition,
  HealthCheckDefinition,
} from "../types.js";
import { run } from "../../../utils/exec.js";
import { resolvePorts } from "../../ports.js";
import { detectNodePackageManager, installNodeDependencies } from "../../node-dependencies.js";

interface PackageJson {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

export class NextjsProvider implements ApplicationProvider {
  readonly name = "nextjs";
  readonly framework = "next.js";

  async detect(dir: string): Promise<ApplicationDetection | null> {
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) return null;

    let pkg: PackageJson;
    try {
      pkg = JSON.parse(await readFile(pkgPath, "utf-8")) as PackageJson;
    } catch {
      return null;
    }

    const allDeps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };

    if (!allDeps["next"]) return null;

    const pm = detectNodePackageManager(dir);
    const hasBun = Boolean(allDeps["bun"]) || pm === "bun";

    return {
      name: pkg.name || "next-app",
      framework: "next.js",
      version: allDeps["next"] || "unknown",
      language: existsSync(join(dir, "tsconfig.json")) ? "typescript" : "javascript",
      packageManager: pm,
      runtime: hasBun ? "bun" : "node",
      defaultPort: 3000,
      buildCommand: `${pm} run build`,
      startCommand: `${pm} run start`,
      capabilities: {
        hasStandalone: existsSync(join(dir, ".next", "standalone")),
      },
    };
  }

  async installDependencies(
    context: DeploymentContext,
  ): Promise<{ durationMs: number; output: string }> {
    const result = await installNodeDependencies(context);
    return { durationMs: result.durationMs, output: result.output };
  }

  async prepare(_context: DeploymentContext): Promise<{ output?: string }> {
    return { output: "" };
  }

  async build(context: DeploymentContext): Promise<{ durationMs: number; output: string }> {
    const start = Date.now();
    const explicitPm = context.config?.deployment?.packageManager || context.config?.packageManager;
    const pm = detectNodePackageManager(context.projectDir, explicitPm);
    const cmd = context.binaries[pm] || pm;

    const res = await run(cmd, ["run", "build"], {
      cwd: context.projectDir,
      env: {
        NODE_ENV: "production",
      },
    });

    if (res.exitCode !== 0) {
      throw new Error(`Next.js build failed:\n${res.stderr || res.stdout}`);
    }

    return { durationMs: Date.now() - start, output: res.stdout || res.stderr };
  }

  async services(
    context: DeploymentContext,
    _detection: ApplicationDetection,
  ): Promise<ServiceDefinition[]> {
    const { apiPort: port } = resolvePorts(context.config, {
      projectName: context.projectName,
      defaultApiPort: 3000,
    });

    const explicitPm = context.config?.deployment?.packageManager || context.config?.packageManager;
    const pm = detectNodePackageManager(context.projectDir, explicitPm);
    let execStart: string;

    if (pm === "bun" || context.binaries.bun) {
      execStart = `${context.binaries.bun} run start --port ${port}`;
    } else {
      execStart = `${context.binaries.node} ${join(context.projectDir, "node_modules", "next", "dist", "bin", "next")} start --hostname 127.0.0.1 --port ${port}`;
    }

    return [
      {
        name: "web",
        type: "web",
        port,
        command: execStart,
        env: {
          PORT: String(port),
          NODE_ENV: "production",
          HOST: "127.0.0.1",
        },
      },
    ];
  }

  async proxy(
    context: DeploymentContext,
    _detection: ApplicationDetection,
  ): Promise<ProxyDefinition[]> {
    const { apiDomain: domain, apiPort: port } = resolvePorts(context.config, {
      projectName: context.projectName,
      defaultApiPort: 3000,
    });

    return [
      {
        domain,
        port,
        ssl: context.config?.ssl ?? true,
      },
    ];
  }

  async healthChecks(
    context: DeploymentContext,
    _detection: ApplicationDetection,
  ): Promise<HealthCheckDefinition[]> {
    const domain =
      (typeof context.config?.proxy === "object" ? context.config.proxy.api?.domain : undefined) ||
      context.config?.domain;

    if (domain) {
      const checkPath = context.config?.health?.api?.url || `https://${domain}/api/health`;
      return [
        {
          apiUrl: checkPath,
          expectedStatus: 200,
          timeoutMs: 5000,
        },
      ];
    }

    return [];
  }

  async rollback(context: DeploymentContext): Promise<void> {
    await this.installDependencies(context);
    await this.build(context);
  }
}
