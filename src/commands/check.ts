import { resolve, join, basename } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { log, heading, spinner } from "../utils/logger.js";
import { validateConfig } from "../config/schema.js";
import { detectFramework } from "../detection/framework.js";
import { detectProxy } from "../detection/proxy.js";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import prompts from "prompts";
import { isWindows } from "../platform/index.js";
import { errorMessage } from "../utils/errors.js";

interface CheckOptions {
  dir?: string;
  fix?: boolean;
}

interface CheckResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  suggestions: string[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function zodIssues(error: unknown): Array<{ path: unknown[]; message: string }> | null {
  const issues = (error as { issues?: unknown })?.issues;
  if (!Array.isArray(issues)) return null;
  return issues as Array<{ path: unknown[]; message: string }>;
}

export async function check(options: CheckOptions) {
  const projectDir = resolve(options.dir || process.cwd());

  heading("Configuration Check");

  const results: CheckResult = {
    valid: true,
    errors: [],
    warnings: [],
    suggestions: [],
  };

  // 1. Check if .orkestra.yml exists
  const configPath = join(projectDir, ".orkestra.yml");
  if (!existsSync(configPath)) {
    log.warn("No .orkestra.yml found in this directory");

    if (options.fix) {
      const response = await prompts({
        type: "confirm",
        name: "value",
        message: "Create a starter .orkestra.yml now?",
        initial: true,
      });

      if (response.value) {
        // Actually create the file instead of claiming it was fixed and telling
        // the user to run another command.
        const framework = await detectFramework(projectDir);
        const starter: Record<string, unknown> = { name: basename(projectDir) };
        if (framework) {
          starter.framework = framework.name;
          starter.port = framework.port;
        }
        await writeFile(configPath, stringifyYaml(starter), "utf-8");
        log.success(`Created ${configPath}`);
      } else {
        log.dim("Run 'orkestra init' to create one");
        return;
      }
    } else {
      log.dim("Run 'orkestra init' to create one");
      return;
    }
  }

  // 2. Read and parse config
  log.info(`Checking ${configPath}`);
  let rawConfig: unknown;
  try {
    const content = await readFile(configPath, "utf-8");
    rawConfig = parseYaml(content);
  } catch (error) {
    results.errors.push(`Failed to parse YAML: ${errorMessage(error)}`);
    results.valid = false;
    printResults(results);
    process.exitCode = 1;
    return;
  }
  const raw = asRecord(rawConfig);

  // 3. Validate with Zod schema
  const spin = spinner("Validating configuration...");
  spin.start();

  try {
    validateConfig(rawConfig);
    spin.succeed("Configuration is valid");
  } catch (error) {
    spin.fail("Configuration has errors");
    const issues = zodIssues(error);
    if (issues) {
      for (const err of issues) {
        results.errors.push(`${err.path.join(".")}: ${err.message}`);
      }
    } else {
      results.errors.push(errorMessage(error));
    }
    results.valid = false;
  }

  // 4. Check framework detection
  const fwSpin = spinner("Checking framework...");
  fwSpin.start();
  const framework = await detectFramework(projectDir);
  if (framework) {
    fwSpin.succeed(`Framework: ${framework.name} ${framework.version}`);
    if (raw.framework && raw.framework !== framework.name) {
      results.warnings.push(
        `Config says "${String(raw.framework)}" but detected "${framework.name}"`,
      );
    }
  } else {
    fwSpin.fail("No framework detected");
    results.warnings.push("No framework detected - startCommand may be required");
  }

  // 5. Check proxy availability
  const proxySpin = spinner("Checking proxy...");
  proxySpin.start();
  const proxyPreference = typeof raw.proxy === "string" ? raw.proxy : undefined;
  const proxy = await detectProxy(proxyPreference);
  if (proxy) {
    proxySpin.succeed(`Proxy: ${proxy.name}`);
  } else {
    proxySpin.fail("No proxy detected");
    results.warnings.push("No proxy available - HTTPS will not work");
    results.suggestions.push("Install Caddy: https://caddyserver.com/download");
  }

  // 6. Check port availability
  if (typeof raw.port === "number") {
    const portSpin = spinner(`Checking port ${raw.port}...`);
    portSpin.start();
    const portAvailable = await isPortAvailable(raw.port);
    if (portAvailable) {
      portSpin.succeed(`Port ${raw.port} is available`);
    } else {
      portSpin.succeed(`Port ${raw.port} is in use`);
      results.warnings.push(`Port ${raw.port} may be occupied by another process`);
    }
  }

  // 7. Check startCommand if framework detected but no scripts
  if (framework && !raw.startCommand) {
    const pkgPath = join(projectDir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = asRecord(JSON.parse(await readFile(pkgPath, "utf-8")));
        const scripts = asRecord(pkg.scripts);
        if (!scripts.dev && !scripts.start) {
          results.warnings.push("No 'dev' or 'start' script in package.json");
          results.suggestions.push("Add startCommand to .orkestra.yml");
        }
      } catch {}
    }
  }

  // 8. Check platform-specific issues
  if (isWindows()) {
    // Windows proxy support is fully automated for Caddy, Nginx, and Apache
  }

  // Print results
  printResults(results);
  if (!results.valid) process.exitCode = 1;

  // Offer to fix issues
  if (!results.valid && options.fix) {
    const response = await prompts({
      type: "confirm",
      name: "value",
      message: "Attempt to fix issues?",
      initial: true,
    });

    if (response.value) {
      await fixIssues(results);
    }
  }
}

async function isPortAvailable(port: number): Promise<boolean> {
  const { createServer } = await import("node:net");
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.on("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

function printResults(results: CheckResult) {
  if (results.errors.length > 0) {
    log.plain("");
    log.error("Errors:");
    for (const error of results.errors) {
      log.plain(`  ✗ ${error}`);
    }
  }

  if (results.warnings.length > 0) {
    log.plain("");
    log.warn("Warnings:");
    for (const warning of results.warnings) {
      log.plain(`  ⚠ ${warning}`);
    }
  }

  if (results.suggestions.length > 0) {
    log.plain("");
    log.dim("Suggestions:");
    for (const suggestion of results.suggestions) {
      log.plain(`  → ${suggestion}`);
    }
  }

  log.plain("");
  if (results.valid) {
    log.success("Configuration is valid!");
  } else {
    log.error("Configuration has errors. Fix them before running 'orkestra up'.");
  }
}

/**
 * Report only fixes that actually happened.
 *
 * The previous implementation printed "Fixes applied" without modifying any
 * file, which made `orkestra check --fix` exit successfully on a broken config.
 */
async function fixIssues(results: CheckResult): Promise<void> {
  log.info("Attempting to fix issues...");

  // None of the schema/YAML validation errors can be repaired safely without
  // knowing what value the operator intended. Say so instead of faking success.
  log.warn("No automatic fixes are available for these configuration errors.");
  log.dim(
    "Edit .orkestra.yml to correct the fields listed above, then run 'orkestra check' again.",
  );
  process.exitCode = 1;
  void results;
}
