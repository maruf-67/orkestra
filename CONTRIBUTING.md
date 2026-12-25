# Contributing to Orkestra

Thank you for your interest in contributing to Orkestra! This guide will help you get started.

## Development Setup

### Prerequisites

- Node.js 22+
- Bun 1.4+ (recommended)
- Git

### Clone and Install

```bash
# Clone the repository
git clone https://github.com/maruf-67/orkestra.git
cd orkestra

# Install dependencies
bun install

# Build the project
bun run build

# Link for local development
npm link
```

### Project Structure

```
orkestra/
├── src/
│   ├── cli.ts              # CLI entry point
│   ├── commands/           # Command implementations
│   ├── config/             # .orkestra.yml schema, loader, enums
│   ├── deployment/         # Deploy pipeline, providers, lock, installs
│   ├── detection/          # Framework/proxy/runtime detection
│   ├── providers/          # Proxy, runtime, hosts, service, share providers
│   ├── services/           # Systemd units and toolchain resolution
│   ├── remote/             # SSH remote deployment
│   ├── security/           # Secret/injection/CVE scanners and audit trail
│   ├── monitoring/         # Metrics collection
│   ├── mcp/                # Model Context Protocol server
│   ├── state/              # Atomic state management
│   ├── platform/           # Platform-specific code
│   └── utils/              # Utility functions
├── test/                   # Test files (included in typecheck)
├── docs/                   # Documentation
├── .github/workflows/      # CI and release automation
├── dist/                   # Built output
├── package.json
├── tsconfig.json
├── eslint.config.js
└── .prettierrc.json
```

## Development Workflow

### Running in Development

```bash
# Build and watch for changes
bun run dev

# In another terminal, test your changes
orkestra --version
```

### Running Tests

```bash
# Run all tests
bun run test

# Run tests in watch mode
bun run test:watch

# Run specific test file
bun run test test/detection/framework.test.ts
```

### Type Checking

```bash
bun run typecheck
```

## Making Changes

### Branch Strategy

- `main` — Stable releases
- `dev` — Integration branch
- `feat/*` — Feature branches
- `fix/*` — Bug fix branches

### Creating a Branch

```bash
git checkout dev
git pull origin dev
git checkout -b feat/my-feature
```

### Commit Messages

Follow conventional commits:

```
feat: add new feature
fix: fix a bug
docs: update documentation
refactor: refactor code
test: add tests
chore: maintenance tasks
```

### Submitting a PR

1. Push your branch
2. Create a PR targeting `dev`
3. Fill out the PR template
4. Wait for review

## Code Style

- TypeScript strict mode (`strict`, `noUnusedLocals`, `noUnusedParameters`,
  `noFallthroughCasesInSwitch`); tests are type-checked with `tsconfig.test.json`
- ESLint (`bun run lint`) and Prettier (`bun run format:check`) enforce style

```bash
# Type check (app + tests)
bun run typecheck

# ESLint / Prettier
bun run lint
bun run format:check

# Tests
bun run test

# Coverage
bun run test:coverage

# Everything CI runs, in order
bun run check
```

## Testing Guidelines

- Write tests for new features
- Ensure all tests pass before submitting
- Aim for meaningful coverage, not 100%
- Prioritise the risky paths: proxy config editing, hosts-file writes, systemd unit
  rendering, security detection rules, and port resolution. Those are the places
  where a silent regression breaks a live deployment, so they should not be left
  untested.

## Documentation

- Update README for user-facing changes
- Update docs/ for detailed documentation
- Add JSDoc comments for public APIs

## Questions?

- Open an issue for bugs
- Start a discussion for questions
- Check existing issues before creating new ones

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
