import { spawn, ChildProcess } from "node:child_process";
import { appendFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { ShareProvider, ShareOptions, ShareSession, ShareStatus } from "./types.js";
import { isCommandAvailable, run } from "../../utils/exec.js";
import { isWindows } from "../../platform/index.js";

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Localtunnel uses the requested subdomain as a DNS label. Passing an unchecked
 * project name through allowed values like `../../etc` or names with spaces and
 * shell-significant characters to reach the tunnel CLI.
 */
export function normalizeShareSubdomain(projectName: string): string {
  const subdomain = projectName.trim().toLowerCase();
  if (!SUBDOMAIN_RE.test(subdomain)) {
    throw new Error(
      `Invalid tunnel subdomain ${JSON.stringify(projectName)}. Expected 1-63 lowercase ` +
        `letters, digits or hyphens, not starting or ending with a hyphen.`,
    );
  }
  return subdomain;
}

export class LocalTunnelShare implements ShareProvider {
  readonly name = "localtunnel";
  readonly priority = 100;

  async detect(): Promise<boolean> {
    return isCommandAvailable("lt");
  }

  async start(options: ShareOptions): Promise<ShareSession> {
    const subdomain = normalizeShareSubdomain(options.projectName);
    const logDir = join(homedir(), ".orkestra", "shares");
    const logFile = join(logDir, `${subdomain}.log`);

    if (!existsSync(logDir)) {
      await mkdir(logDir, { recursive: true });
    }

    // Clear old log file
    await writeFile(logFile, "", "utf-8");

    // Start localtunnel process. On Unix detach it into its own process group so
    // stop() can terminate the whole tree; on Windows taskkill /T handles that.
    const child = spawn("lt", ["--port", String(options.port), "--subdomain", subdomain], {
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWindows(),
    });

    const appendLog = (chunk: Buffer) => {
      void appendFile(logFile, chunk).catch(() => {});
    };
    child.stdout?.on("data", appendLog);
    child.stderr?.on("data", appendLog);

    // Wait for URL to appear
    const publicUrl = await this.waitForUrl(child, 30000);

    if (!publicUrl) {
      await this.killChild(child);
      throw new Error(
        child.exitCode !== null
          ? `localtunnel exited before publishing a URL (code ${child.exitCode}). See ${logFile}`
          : `Timed out waiting for localtunnel URL after 30s. See ${logFile}`,
      );
    }

    if (!child.pid) {
      await this.killChild(child);
      throw new Error("Failed to start localtunnel: no process id was assigned.");
    }

    return {
      provider: this.name,
      publicUrl,
      localUrl: `http://localhost:${options.port}`,
      pid: child.pid,
      startedAt: new Date(),
      logFile,
    };
  }

  private async waitForUrl(child: ChildProcess, timeoutMs: number): Promise<string | null> {
    return new Promise((resolve) => {
      let output = "";
      let settled = false;
      const timerState: { timer?: ReturnType<typeof setTimeout> } = {};

      const cleanup = () => {
        if (timerState.timer) clearTimeout(timerState.timer);
        child.stdout?.off("data", onData);
        child.stderr?.off("data", onData);
        child.off("error", onError);
        child.off("exit", onExit);
      };

      const finish = (url: string | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(url);
      };

      const onData = (data: Buffer) => {
        output += data.toString();
        const url = this.extractUrl(output);
        if (url) finish(url);
      };

      const onError = () => finish(null);
      const onExit = () => finish(null);

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", onError);
      child.once("exit", onExit);

      if (child.exitCode !== null) {
        finish(null);
        return;
      }

      timerState.timer = setTimeout(() => finish(null), timeoutMs);
      // Do not keep the CLI process alive solely because of this timer.
      timerState.timer.unref?.();
    });
  }

  private extractUrl(output: string): string | null {
    // Match localtunnel URL pattern
    const match = output.match(/https?:\/\/[a-z0-9-]+\.loca\.lt/);
    return match ? match[0] : null;
  }

  private async killChild(child: ChildProcess): Promise<void> {
    if (!child.pid) return;
    try {
      if (isWindows()) {
        await run("taskkill", ["/F", "/T", "/PID", String(child.pid)]);
      } else {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (await this.isAlive(child.pid)) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
      }
    } catch {
      // Process already gone.
    }
  }

  async stop(session: ShareSession): Promise<void> {
    try {
      if (isWindows()) {
        await run("taskkill", ["/F", "/T", "/PID", String(session.pid)]);
      } else {
        try {
          process.kill(-session.pid, "SIGTERM");
        } catch {
          process.kill(session.pid, "SIGTERM");
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (await this.isAlive(session.pid)) {
          try {
            process.kill(-session.pid, "SIGKILL");
          } catch {
            process.kill(session.pid, "SIGKILL");
          }
        }
      }
    } catch {
      // Process already gone or not ours to signal.
    }
  }

  private async isAlive(pid: number): Promise<boolean> {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  async getStatus(session: ShareSession): Promise<ShareStatus> {
    const isRunning = await this.isAlive(session.pid);

    if (!isRunning) {
      return { isRunning: false };
    }

    const uptime = this.calculateUptime(session.startedAt);

    return {
      isRunning: true,
      publicUrl: session.publicUrl,
      uptime,
    };
  }

  private calculateUptime(startedAt: Date): string {
    const diff = Date.now() - startedAt.getTime();
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
  }

  getInstallCommand(): string {
    return "npm install -g localtunnel";
  }
}
