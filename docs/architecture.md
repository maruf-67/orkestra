# Architecture

Technical overview of Orkestra's architecture and design decisions.

## System Overview

```
src/
├── cli.ts                  # Commander entry point
├── commands/               # CLI commands (init, up, start, deploy, redeploy, rollback,
│                           # services, monitor, inspect, audit, share, check, mcp, ...)
├── config/
│   ├── schema.ts           # Zod validation for .orkestra.yml
│   ├── loader.ts           # Config loading (strict fail-closed mode for deploys)
│   └── enums.ts            # Shared controlled vocabularies and input validators
├── deployment/
│   ├── pipeline.ts         # Deploy orchestration and step reporting
│   ├── lock.ts             # Atomic project deploy/redeploy lock with stale recovery
│   ├── git.ts              # Branch validation, sync, deployment-local exemptions
│   ├── node-dependencies.ts# Production-only Bun/pnpm/npm/yarn install plans
│   ├── composer.ts         # Production-only Composer install (--no-dev)
│   ├── providers/          # Laravel, Next.js, Nuxt, Express application providers
│   ├── ports.ts            # Port/domain freezing against deployed state
│   ├── health.ts           # HTTP / Reverb post-deploy health checks
│   └── history.ts          # Deployment reports used by rollback and audit
├── detection/              # Framework, proxy, runtime, package-manager, database detection
├── providers/
│   ├── proxy/              # Caddy, Nginx, Apache, Traefik
│   ├── runtime/            # mise, nvm, fnm, asdf, volta, system
│   ├── hosts/              # Hosts file management
│   ├── service/            # OS service status (Caddy, Redis, databases)
│   └── share/              # Localtunnel share provider
├── services/               # Systemd unit management and mise binary resolution
├── remote/                 # SSH remote deployment executor with shell quoting
├── security/               # Secret/PII, injection, CVE scanners and audit trail
├── monitoring/             # System, systemd, and app metrics collection
├── mcp/                    # Model Context Protocol server and tool handlers
├── state/                  # Atomic state store and port allocation
├── platform/               # Platform paths, shell, and privilege handling
└── utils/                  # exec, logger, installer, health monitor, helpers
```

## Core Concepts

### Provider Model

Orkestra uses a provider-based architecture where each capability has an interface:

```typescript
interface ProxyProvider {
  name: string;
  priority: number;
  detect(): Promise<boolean>;
  register(config: ProxyConfig): Promise<void>;
  unregister(domain: string): Promise<void>;
  reload(): Promise<void>;
}
```

Providers are discovered and selected based on:

1. Availability (is it installed?)
2. Priority (higher = preferred)
3. User preference (config override)

### Detection Order

Framework detection checks in this order:

1. Specific frameworks (Next.js, Nuxt, Laravel, etc.)
2. Generic fallbacks (Node.js, Python, Go)

### State Management

Project state is stored in `~/.orkestra/state.json`:

```json
{
  "projects": {
    "/path/to/project": {
      "name": "my-app",
      "domain": "my-app.dev.com",
      "port": 3000,
      "framework": "nuxt",
      "proxy": "caddy",
      "pid": 12345,
      "startedAt": "2026-07-25T10:00:00.000Z"
    }
  },
  "allocatedPorts": [3000]
}
```

## Key Design Decisions

### ADR-001: Provider-Based Plugin Architecture

**Decision:** Use TypeScript interfaces for each provider type.

**Rationale:**

- Allows swapping implementations without changing core
- Enables community extensions
- Clear contract for what each provider must implement

### ADR-002: Single npm Package

**Decision:** One `npm i -g orkestra` install.

**Rationale:**

- Simple installation
- Single binary entry point
- Internal modular structure

### ADR-003: State Storage in ~/.orkestra/

**Decision:** Store state in user's home directory.

**Rationale:**

- Cross-platform compatible
- User-specific (no sudo needed for state)
- Survives project deletion

### ADR-004: SSL via mkcert

**Decision:** Use mkcert for local development certificates.

**Rationale:**

- Generates certificates trusted by system CA
- No browser warnings
- Works across all platforms

## Error Handling

### Graceful Degradation

When tools are missing:

1. Detect missing tool
2. Warn user
3. Offer to install (with permission)
4. Continue without tool if declined

### Health Monitoring

When server crashes:

1. Detect process exit
2. Log the crash
3. Attempt restart (max 3 attempts)
4. Log restart attempts
5. Stop if max attempts exceeded

## Testing

### Test Structure

```
test/
├── commands/       # start/up/down/redeploy/init e2e command tests
├── config/         # schema, enums, loader
├── deployment/     # pipeline, git, ports, providers, production installs, locks
├── detection/      # framework detection
├── providers/      # caddy, hosts
├── security/       # scanners and shell-injection guards
├── services/       # systemd unit rendering/verification, mise resolver
├── state/          # state store
└── utils/          # logger, registration, ...
```

### Running Tests

```bash
# Run all tests
bun run test

# Run in watch mode
bun run test:watch

# Run specific test
bun run test -- test/detection/framework.test.ts
```
