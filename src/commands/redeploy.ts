import { resolve, basename } from "node:path";
import { loadConfig } from "../config/loader.js";
import { requireGitBranchName } from "../config/enums.js";
import { providerRegistry } from "../deployment/providers/registry.js";
import type { DeploymentContext } from "../deployment/providers/types.js";
import { resolveBinaries } from "../services/mise-resolver.js";
import { syncGitBranch } from "../deployment/git.js";
import { freezeAgainstState, resolvePorts } from "../deployment/ports.js";
import { acquireDeployLock } from "../deployment/lock.js";
import { systemd } from "../services/systemd.js";
import { getProject } from "../state/store.js";
import { log, heading, spinner } from "../utils/logger.js";
import { run } from "../utils/exec.js";
import { errorMessage } from "../utils/errors.js";
import prompts from "prompts";

interface RedeployOptions {
  dir?: string;
  branch?: string;
  strategy?: "reset" | "pull";
  yes?: boolean;
  skipBuild?: boolean;
  skipOptimize?: boolean;
}

export async function redeploy(options: RedeployOptions) {
  heading("Orkestra Redeploy — no port/Caddy changes");

  const projectDir = resolve(options.dir || process.cwd());
  const existing = await getProject(projectDir);
  if (!existing) {
    log.error(`Project not registered: ${projectDir}`);
    log.dim("Run: orkestra init -y --port <port> --domain <domain>");
    process.exit(1);
  }

  const projectName = existing.name || basename(projectDir);
  const initialConfig = await loadConfig(projectDir, { strict: true });
  const ports = resolvePorts(initialConfig, {
    state: existing,
    projectName,
  });
  const phpFpm = initialConfig?.services?.phpFpm;
  const usesPhpFpm = Boolean(phpFpm && phpFpm.enabled !== false);

  log.info(`Project:  ${projectName}`);
  log.info(`Path:     ${projectDir}`);
  if (usesPhpFpm) {
    log.info(
      `Domain:   ${ports.apiDomain} → PHP-FPM (${phpFpm?.socket || "unix//run/php-fpm.sock"}) (frozen)`,
    );
  } else {
    log.info(`Domain:   ${ports.apiDomain} → localhost:${ports.apiPort} (frozen)`);
  }
  if (existing.reverbPort) {
    log.info(
      `Reverb:   ${ports.reverbDomain ?? "(no domain)"} → localhost:${ports.reverbPort} (frozen)`,
    );
  }
  log.dim("Proxy/hosts/ports will NOT be modified.");

  if (!options.yes) {
    const confirm = await prompts({
      type: "confirm",
      name: "proceed",
      message: `Redeploy ${projectName} (restart services ${ports.apiDomain}:${ports.apiPort})?`,
      initial: true,
    });
    if (!confirm.proceed) {
      log.warn("Redeploy aborted.");
      return;
    }
  }

  const lockSpin = spinner("Acquiring redeploy lock...");
  lockSpin.start();
  let releaseLock: () => Promise<void>;
  try {
    releaseLock = await acquireDeployLock(projectDir, "redeploy");
    lockSpin.succeed("Lock acquired");
  } catch (e) {
    lockSpin.fail(errorMessage(e));
    process.exit(1);
  }

  const startTime = Date.now();
  try {
    let config = await loadConfig(projectDir, { strict: true });
    const initialBranch = requireGitBranchName(
      options.branch || config?.deployment?.branch || "main",
    );
    const strategy = options.strategy || config?.deployment?.strategy || "reset";

    // Freeze port/domain from state — never trust .orkestra.yml drift
    const frozenBase = freezeAgainstState(config, existing);

    const binaries = await resolveBinaries(projectDir);
    const resolved = await providerRegistry.resolve(projectDir);
    if (!resolved) throw new Error(`Could not detect framework for ${projectDir}`);
    const { provider, detection } = resolved;
    const isLaravel = detection.framework === "laravel";
    log.info(`Framework: ${detection.framework} ${detection.version || ""}`);
    log.info(`Branch:    ${initialBranch} (strategy: ${strategy})`);
    log.dim("Proxy/hosts/ports frozen — will NOT be modified.");

    const context: DeploymentContext = {
      projectDir,
      projectName,
      branch: initialBranch,
      config: frozenBase,
      binaries,
      options: { dir: projectDir, branch: initialBranch, strategy },
    };

    // Step 1: git pull origin <branch> (like deploy) — then re-freeze port/domain
    const gitSpin = spinner(`Syncing git (origin/${initialBranch})...`);
    gitSpin.start();
    try {
      const gitRes = await syncGitBranch(projectDir, initialBranch, strategy);
      gitSpin.succeed(`Git synced ${gitRes.currentCommit.substring(0, 7)}`);
      // Reload config after reset, then freeze deployed values over it so the
      // in-memory context matches what is actually bound on the host.
      const fresh = await loadConfig(projectDir, { strict: true });
      context.config = freezeAgainstState(fresh ?? frozenBase, existing);
      config = context.config;
    } catch (err) {
      gitSpin.fail(`Git sync failed: ${errorMessage(err)}`);
      throw err;
    }

    // Step 2: install dependencies (composer for Laravel, bun/pnpm/npm for Node)
    const depSpin = spinner(`Installing dependencies (${detection.packageManager})...`);
    depSpin.start();
    try {
      const depRes = await provider.installDependencies(context);
      depSpin.succeed(`Dependencies in ${(depRes.durationMs / 1000).toFixed(1)}s`);
    } catch (err) {
      depSpin.fail(`Install failed: ${errorMessage(err)}`);
      throw err;
    }

    if (isLaravel) {
      // Step 3: optimize:clear / optimize BEFORE restart (then restart)
      if (!options.skipOptimize) {
        const php = binaries.php || "php";
        const clearSpin = spinner("Running php artisan optimize:clear (o:clear)...");
        clearSpin.start();
        const clearRes = await run(php, ["artisan", "optimize:clear", "--no-interaction"], {
          cwd: projectDir,
        });
        if (clearRes.exitCode !== 0) {
          // also try alias o:clear, then individual clears
          const aliasRes = await run(php, ["artisan", "o:clear", "--no-interaction"], {
            cwd: projectDir,
          });
          if (aliasRes.exitCode !== 0) {
            await run(php, ["artisan", "config:clear", "--no-interaction"], { cwd: projectDir });
            await run(php, ["artisan", "route:clear", "--no-interaction"], { cwd: projectDir });
            await run(php, ["artisan", "view:clear", "--no-interaction"], { cwd: projectDir });
            await run(php, ["artisan", "cache:clear", "--no-interaction"], { cwd: projectDir });
          }
        }
        clearSpin.succeed("optimize:clear done");

        const optSpin = spinner("Running php artisan optimize...");
        optSpin.start();
        const optRes = await run(php, ["artisan", "optimize", "--no-interaction"], {
          cwd: projectDir,
        });
        if (optRes.exitCode !== 0) {
          await run(php, ["artisan", "config:cache", "--no-interaction"], { cwd: projectDir });
          await run(php, ["artisan", "route:cache", "--no-interaction"], { cwd: projectDir });
          await run(php, ["artisan", "view:cache", "--no-interaction"], { cwd: projectDir });
        }
        optSpin.succeed("optimize done");
        await run(php, ["artisan", "storage:link", "--no-interaction"], { cwd: projectDir }).catch(
          () => {},
        );
      }

      // Step 4: restart services (octane/queue/reverb) with frozen port — no Caddy/ports change
      const srvSpin = spinner("Restarting Laravel services (octane/queue/reverb)...");
      srvSpin.start();
      try {
        const serviceDefs = await provider.services(context, detection);
        for (const srv of serviceDefs) {
          await systemd.installService(srv.type, undefined, {
            projectName,
            projectPath: projectDir,
            port: srv.port,
            execStart: srv.command,
            phpBinary: binaries.php,
            nodeBinary: binaries.node,
            bunBinary: binaries.bun,
            octanePort: srv.type === "octane" ? srv.port : undefined,
            // Without this the reverb unit template falls back to a hardcoded
            // 8080 and silently rebinds the WebSocket server.
            reverbPort: srv.type === "reverb" ? srv.port : undefined,
            octaneServer: srv.octaneServer,
            maxRequests: srv.maxRequests,
            queueConnection: srv.queueConnection,
            queues: srv.queues,
            sleep: srv.queueSleep,
            tries: srv.queueTries,
            timeout: srv.queueTimeout,
            maxJobs: srv.queueMaxJobs,
            maxTime: srv.queueMaxTime,
          });
          const unitName = systemd.getServiceName(projectName, srv.type);
          const state = await systemd.restartAndVerify(unitName);
          if (state !== "active") {
            const logs = await systemd.journal(unitName, 15);
            throw new Error(
              `${unitName} did not stay up after restart (systemd reports "${state}").` +
                (logs ? `\nLast journal lines:\n${logs}` : ""),
            );
          }
        }
        srvSpin.succeed(`Services restarted (${serviceDefs.map((s) => s.type).join(", ")})`);
      } catch (err) {
        srvSpin.fail(`Service restart failed: ${errorMessage(err)}`);
        throw err;
      }
    } else {
      // Node / Nuxt / Next / Express: prepare (migrations, prisma) → stop → build → start
      const prepSpin = spinner(`Preparing application (${detection.framework})...`);
      prepSpin.start();
      try {
        await provider.prepare(context);
        prepSpin.succeed("Application preparation completed");
      } catch (err) {
        prepSpin.fail(`Preparation failed: ${errorMessage(err)}`);
        throw err;
      }

      const webService = systemd.getServiceName(projectName, "web");

      if (!options.skipBuild) {
        const stopSpin = spinner(`Stopping ${webService}...`);
        stopSpin.start();
        await systemd.stop(webService).catch(() => {});
        stopSpin.succeed("Stopped");

        const buildSpin = spinner(
          `Building ${detection.framework} (${detection.buildCommand || "build"})...`,
        );
        buildSpin.start();
        try {
          const buildRes = await provider.build(context);
          buildSpin.succeed(`Build done in ${(buildRes.durationMs / 1000).toFixed(1)}s`);
        } catch (err) {
          buildSpin.fail(`Build failed: ${errorMessage(err)}`);
          throw err;
        }

        const startSpin = spinner(`Starting ${webService}...`);
        startSpin.start();
        const serviceDefs = await provider.services(context, detection);
        const webDef = serviceDefs.find((s) => s.type === "web") || serviceDefs[0];
        if (webDef) {
          await systemd.installService(webDef.type, undefined, {
            projectName,
            projectPath: projectDir,
            port: webDef.port,
            execStart: webDef.command,
            nodeBinary: binaries.node,
            bunBinary: binaries.bun,
          });
          await systemd.restart(webService);
        } else {
          await systemd.restart(webService);
        }
        startSpin.succeed("Service running");
      } else {
        const rSpin = spinner(`Restarting ${webService}...`);
        rSpin.start();
        await systemd.restart(webService);
        rSpin.succeed("Restarted");
      }
    }

    const dur = ((Date.now() - startTime) / 1000).toFixed(1);
    log.success(
      `Redeploy done in ${dur}s — ${ports.apiDomain}:${ports.apiPort} unchanged, Caddy untouched.`,
    );
  } catch (err) {
    log.error(errorMessage(err));
    process.exit(1);
  } finally {
    await releaseLock();
  }
}
