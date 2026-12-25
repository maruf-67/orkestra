# Changelog

All notable changes to Orkestra will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- Quote and validate values interpolated into remote SSH commands; validate git
  branch names before use (including `deploy --remote`).
- Remove the last Windows `shell: true` call (`where.exe` lookup) so arguments
  are never interpreted by `cmd.exe`.
- Fix Bun audit JSON parsing, which previously reported zero vulnerabilities for
  every Bun project because Bun's flat package-map shape was parsed as npm's.
- Make `orkestra audit` exit non-zero on critical findings and report when the
  audit trail event could not be persisted.
- Validate localtunnel subdomains and clean up tunnel child processes on
  timeout/error.

### Added

- Production-only dependency installs for every framework. Deploy, redeploy,
  and rollback use `composer install --no-dev --optimize-autoloader` (flags
  cannot remove those required options) and production Node installs for bun,
  pnpm, npm, and yarn, including production-safe fallback installs.
- Atomic exclusive deploy/redeploy lock with stale-lock recovery, shared by
  `deploy` and `redeploy`.
- Atomic state/session writes; corrupt state is quarantined with a warning
  instead of being silently discarded.
- `orkestra start --no-build`; expanded port allocation range to 65535.
- `LICENSE` (MIT), ESLint/Prettier configuration, and tests covering remote
  quoting, CVE JSON shapes, locks, state recovery, systemd failures, share
  validation, `check --fix`, and audit exit codes.

### Fixed

- Deployment commands (`deploy`, `redeploy`, `rollback`, MCP tools) fail closed
  on invalid `.orkestra.yml` instead of silently deploying default branch/reset
  settings.
- `orkestra check --fix` no longer prints "Fixes applied" without changing
  anything; it creates a starter config when missing and exits non-zero on
  unresolved errors.
- Systemd daemon reload/enable/stop failures now throw, and non-Linux installs
  fail with an explicit error instead of silently doing nothing.
- Aligned configuration schema/enums with documented Traefik and runtime
  managers, and updated README/docs/CI/release (OS matrix, `bun audit` gate,
  tests in typecheck, tag/version verification, coverage gate, provenance).
- Dependency update: re-pinned TypeScript 5.9.x for tsup 9 DTS compatibility
  after TypeScript 7 broke the build; audit reports no known vulnerabilities.
- Removed tracked `.ai/context` session artifacts (`.ai/` is ignored).

## [1.0.14] - 2026-10-11

`orkestra init` could not register any project. Reported from the field; the
cause was three bugs stacked on top of each other.

### Fixed

- **`Generated Caddyfile is invalid; nothing was changed. Error: reading config
file: open /etc/caddy/Caddyfile.orkestra-candidate: no such file or
directory`**

  Nothing was wrong with the generated Caddyfile. Three separate defects:

  1. `CaddyProxy.validate()` staged its candidate config with a plain
     `writeFile`, while the real config is written through `sudoWriteFile`.
     `/etc/caddy` is root-owned, so staging failed with `EACCES` and the
     candidate was never created.
  2. That failure was swallowed by `.catch(() => {})`, so `caddy validate` was
     then invoked against a path that did not exist and reported
     `no such file or directory`.
  3. `writeAndReload()` turned that into _"Generated Caddyfile is invalid"_ — so
     a perfectly good config was rejected, and the error pointed at the config
     file instead of at the missing permission.

  The 1.0.8 hardening that introduced validate-before-write is what made this
  path reachable; it was correct in intent and wrong in two details.

  Staging now uses the same privileged write as the real config, and a staging
  failure is reported as a staging failure: the error names the path, says the
  configuration was not checked, and no longer claims the Caddyfile is invalid.
  `validate()` returns a `reason` discriminator so `writeAndReload` can tell
  "Caddy rejected it" from "we could not check it".

- **The candidate file was left behind in `/etc/caddy`.** `sudoWriteFile` stages
  through `sudo cp`, so anything it creates is owned by root and a plain `rm`
  cannot remove it. Cleanup now goes through a new `sudoRemoveFile()` helper, so
  the root-owned candidate is actually deleted rather than accumulating litter
  that could shadow a later run.

### Why the tests missed it

`test/providers/caddy.test.ts` pointed the config directory at a **writable temp
dir** and stubbed `run` to always succeed. The permission that makes this fail in
production was never simulated, and mocking `sudoWriteFile` made the privileged
path look like the unprivileged one.

`test/providers/caddy-validate-staging.test.ts` (10) uses a genuinely read-only
directory (`chmod 500`) and a faithful `caddy validate` stub that fails when
pointed at a file that does not exist — which is what caddy does. Verified
non-vacuous: reverting `validate()` to the previous behaviour fails 5 of the 10,
and the error text comes back as

    Generated Caddyfile is invalid; nothing was changed. Error: reading config
    file: open .../Caddyfile.orkestra-candidate: no such file or directory

identical to the reported failure.

Also verified against the **real caddy 2.6.2 binary**, not a mock, for both SSL
paths: a public domain yields the auto-HTTPS block, a `.test` domain yields
`tls internal`, and no candidate file is left behind either way.

### Added

- `test/commands/init-e2e.test.ts` (7) — drives the whole `orkestra init`
  command: prompt defaults, `.orkestra.yml` generation, the hosts entry, state
  registration and the proxy write. The `caddy` binary is **real**; only the
  three things that genuinely need root are emulated (writing root-owned files,
  removing them, reloading the service).

  It asserts the outcome the field report was really about — config written,
  hosts entry present, project registered, no candidate litter, staging and
  cleanup paired — plus that `init` is re-runnable without duplicating the hosts
  entry or the Caddy block, and that re-registration succeeds after an earlier
  attempt left `.orkestra.yml`, a hosts entry and a stale candidate behind.

  Verified non-vacuous twice: reverting `validate()` to a bare `writeFile` fails
  4 of the 7, and emulating the EACCES the user hit fails all 6 behavioural
  tests. With the failure emulated, the message is now the actionable one:
  _"Could not validate the generated Caddyfile; nothing was changed. Could not
  stage a candidate config at … The configuration itself has not been checked."_

### Fixed

- **`HostsFileProvider.readHosts()` aborted registration on any read failure.**
  It was a bare `readFile`, so a missing or unreadable hosts file threw ENOENT or
  EACCES with no indication of which file was involved. Absence is now treated as
  empty — `add()` only ever appends, so that is the correct baseline — and a
  genuinely unreadable file reports the path and the reason.

Suite 508 → 515. Honest coverage 35.41% → **37.95%** statements.

- **`caddy validate` needs the caddy service user's privileges, and did not have
  them.** With the staging bug fixed, the next failure became visible:

      Error: loading http app module: provision http: getting tls app: loading
      certificates: open /etc/caddy/certs/7sg.dev.com-key.pem: permission denied

  `caddy validate` is **not a pure parse check** — it provisions the config, which
  loads every TLS certificate the file references. Validation runs against the
  whole Caddyfile, not just the generated block, and a real one carries lines
  added outside orkestra:

      tls /etc/caddy/certs/api.dev.com.pem /etc/caddy/certs/api.dev.com-key.pem

  where the private keys are mode `0600` owned by `caddy`. Invoked as an ordinary
  user, validation failed with `permission denied` and reported a perfectly valid
  Caddyfile as invalid.

  Validation now runs with `sudo`, matching the privilege used to write the file.
  This is safe: `validate` loads and discards, changing no service state.

### Note

The Caddy write path now needs sudo three times — stage, validate, write — so
`orkestra init` and `deploy` may prompt for a password more than once. That is the
price of validating a candidate in the same directory as the real config, under the
same privileges, which is what keeps relative `import` statements working and lets
validation read the certificates the file references. Rejecting a valid config is a
far worse outcome than an extra prompt.

## [1.0.13] - 2026-10-04

Two bugs, both found by grepping the modules that had zero coverage — which is
the argument for covering them.

### Fixed

- **`orkestra start` re-implemented the port precedence a third time.** It is a
  near-copy of `orkestra up` and carried its own chain verbatim:

      start.ts:94   options.port || config?.port || existing?.port
      start.ts:119  config?.port || framework.port

  That is the exact shape that made `up.ts` and the health monitor disagree and
  drift the port on auto-restart. Same file, same bug, waiting. It now shares
  `deployment/dev-port.ts`.

- **`registration.ts` had a fourth copy with no validity checking at all.** It
  resolved `options?.port || config?.port` inline, then project-file detection,
  with nothing rejecting `0`, `-1`, `70000` or a quoted value — so a config
  carrying `port: 0` registered the project on a nonsense port. Now routed
  through `selectDevPort`, keeping its genuinely different conflict policy: an
  explicit `--port` is not bumped for an OS-level conflict, because the same
  project may still be shutting down.

- **The shell never actually left.** 1.0.10 removed it from `run()`, but five
  sites kept the pattern alive using `execSync` with a template literal:

      start.ts    execSync(buildCmd + " " + buildArgs.join(" "))
      down.ts     execSync(`ps ... --ppid ${pid}`)
      down.ts     execSync(`lsof -ti :${project.port}`)
      laravel.ts  execSync(`readlink -f /proc/${pid}/cwd 2>/dev/null || true`)
      laravel.ts  execSync(`lsof -ti :${port} 2>/dev/null || true`)

  None was exploitable today — `buildCmd`/`buildArgs` are hardcoded literals and
  the others interpolate numbers — but the pids and ports come from state and
  config, and `execSync` always goes through `/bin/sh`. All five now use
  `execFileSync` with an argv array.

  Two of them needed `2>/dev/null || true` purely to swallow an error and a
  non-zero exit, which is _why_ they were written that way. `readlinkOrEmpty()`
  and `lsofPidsOrEmpty()` do both in JS. All three validate their input, and so
  does `getDescendants`: a non-integer pid would be read by `ps` as an option
  rather than an argument, so it is rejected before `ps` is called.

### Tests

Suite 472 → 498. Coverage 32.86% → **35.41%**. `commands/start.ts` 0% → 70.27%.
Ratchet 30/28/35/30 → 33/31/36/33.

- `test/commands/start.test.ts` (19) — the port it binds, conflict migration,
  proxy re-pointing, the build step and the foreground path.
- `test/security/no-interpolated-shell.test.ts` (7) — encodes the distinction
  precisely: interpolated `execSync` fails, literal `execSync` does not, because
  `pgrep -f "rr" || true` genuinely needs a shell. Strips comments first, since
  the guard quotes every pattern it forbids. Verified non-vacuous by restoring
  one interpolation, which fails three of its tests.
- The `dev-port` structural guard now covers all four resolvers and asserts none
  re-implements the chain inline. Verified non-vacuous by restoring `start.ts`'s
  copy.

## [1.0.12] - 2026-10-04

Coverage of the two command paths the port-drift report actually travels through,
plus a self-inflicted regression found while doing it.

### Fixed

- **Five error messages pointed at a command that no longer exists.** Deleting
  `src/commands/register.ts` in 1.0.10 was correct — it had zero importers and was
  never registered in `cli.ts`. But the command _name_ was still in user-facing
  guidance, so the deletion turned real errors into advice for a command users
  could not run:

      $ orkestra list
      No projects registered.
      Run `orkestra register` in a project directory to get started.
      error: unknown command 'register'

  `list.ts`, `up.ts`, `status.ts`, `restart.ts` and `open.ts` now name
  `orkestra init`. The file was genuinely dead; the name was not.

### Added

- `test/cli/command-reference-guard.test.ts` — separates the two questions that
  were conflated: is the module dead, and is the name still advised. It parses the
  registered command names out of `cli.ts` and fails if any command message names
  one that is not registered, plus the inverse check that no module in
  `src/commands/` is left unwired. Scoped to backticked references, since matching
  bare `orkestra <word>` also matches English — "the .orkestra directory".
- `test/utils/health-monitor.test.ts` (25) — the auto-restart, driven through the
  real `HealthMonitor` with only process spawning, the state store and the port
  probes mocked. `utils/health.ts` 0% → 75.7%.
- `test/commands/up.test.ts` (33) — `orkestra up`, the command in the drift report
  and the largest uncovered file in the project. Real timers throughout: `up()`
  schedules nothing, so the real `getStartCommand` reads a real `package.json`.
  `commands/up.ts` 0% → 75.71%.

### Tests

433 → 472. Coverage 29.65% → **32.86%** statements, the highest of the project.
Ratchet raised 27/26/33/27 → 30/28/35/30.

The mise environment path is now covered explicitly, since mise is this
deployment's toolchain and `up()` sources the child's environment from
`mise env` rather than from a `.env` file: JSON injection, the export-format
fallback when `-j` is unsupported, non-string values ignored, mise's `PATH`
overridden by the resolved port, and a clean start when mise is absent. Also
pinned: a bare framework binary is wrapped per lockfile — `bun.lockb` → `bun`,
`pnpm-lock.yaml` → `pnpm exec`, neither → `npx --yes`.

Every structural guard added this session was verified non-vacuous by reintroducing
the bug and confirming the failure.

### Notes for whoever tests this next

Two things cost real time here and will cost the next person the same:

1. **`node:fs/promises` does not settle while vitest fake timers are active.** A
   real `readFile` never resolves — not under `advanceTimersByTimeAsync`, not
   under `nextTick`. It settles only once the real event loop turns. So any code
   that touches disk inside a timer callback deadlocks under fake timers. The
   health-monitor tests supply `startCommand` via config to avoid it.
2. **`getStartCommand` has no framework that falls through to `null` without
   touching disk.** Every framework it knows either has a hardcoded command (go,
   rust, fastapi, flask, django) or reads a project file.

**Still uncovered:** `commands/` remains largely untested — `down.ts` (203),
`deploy.ts` (136), `redeploy.ts` (266), `status.ts` (250), `start.ts` (339),
`check.ts` (226), `services.ts`, `monitor.ts` and `deployment/health.ts` are all
still at 0%. They are sudo/systemd-bound orchestration and need the same
treatment `up.ts` just got. `mcp/server.ts` is also at 0%.

## [1.0.11] - 2026-10-04

Two silent-failure classes closed, both found by rebuilding the knowledge graph
and then verifying against real behaviour rather than by reading code.

### Fixed

- **`loadConfig` silently discarded any invalid `.orkestra.yml`.** It wrapped
  read, YAML parse and schema validation in a single `catch` and returned `null`,
  so a config that existed but failed validation was indistinguishable from one
  that was not there. `commands/up.ts` does `port = config?.port ||
framework.port`, so any bad field sent the project to the framework default
  with nothing printed:

      .orkestra.yml   port: "8022"      (quoted — an ordinary YAML slip)
      loadConfig()    -> null, silent
      up() binds      -> 3000, not 8022

  No message, no warning, no non-zero exit. The three earlier port fixes all
  assumed the config was being read correctly; it was not. This was a live path to
  the drift, and it depended on whether someone had quoted a value in the YAML —
  which is why the symptom looked random. Absent, unparseable and invalid are now
  distinguished, and an invalid config reports which fields were wrong and that
  their values are being ignored. The return value is unchanged, so callers still
  degrade rather than crash.

- **`up()` and the health monitor resolved different ports.** They each had their
  own precedence chain, and the operands differed:

      commands/up.ts    options.port || config?.port || existing?.port || ...
      utils/health.ts   config?.port || framework.port

  For a project whose `.orkestra.yml` omits `port` — the normal shape once
  `freezeAgainstState` puts the deployed port into state — `up()` served the state
  port while the monitor's auto-restart came back on the framework default, and
  because the monitor had no proxy reconfiguration, Caddy kept proxying to the
  old port. Demonstrated:

      state port            8022
      .orkestra.yml port    (absent)
      framework default     3000
      up() binds            8022
      monitor restarts onto 3000   -> Caddy still points at 8022 -> 502

  Both now call `selectDevPort()` / `ensurePortAvailable()` from the new
  `deployment/dev-port.ts`, so the precedence cannot drift apart again. The
  monitor also takes the project's registered name from state rather than falling
  back to the directory basename.

- **No option enforced the values it advertised.** `.choices()` appeared zero
  times in `cli.ts`. Commander only validates via `new Option(...).choices(...)`,
  and `.option()` returns the Command, not the Option, so there was nothing to
  chain onto. All of these failed silently:

  | input               | previous behaviour                                                                                                     |
  | ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
  | `--strategy resset` | `git.ts` does `if (strategy === "reset") { reset --hard } else { git pull }`, so the typo ran `git pull`               |
  | `--stream err`      | matched no entries; the command printed nothing                                                                        |
  | `--provider foo`    | `detectShareProvider` fell through to auto-detect and silently picked a different provider                             |
  | `--shell fish`      | accepted by Commander, then discarded — `shell.ts` read only `$SHELL`. The option was in the help text and did nothing |

  Six options are now constrained via `addOption(new Option(...).choices(...))`,
  and `--shell` is honoured with per-shell arguments and a clear error when the
  binary is not on PATH.

- **MCP tools validated nothing.** All 12 declared an `inputSchema`, but that is
  advisory: it is sent to the client so a model produces reasonable arguments. The
  server took `Record<string, any>` and never checked them. Worst case,
  `orkestra_services_action`'s if/else chain had no `else`, so `action: "enable"`
  performed nothing and still returned `{ serviceName, action, currentStatus }` —
  a caller asking to enable a unit was told it had. `serviceName` also went
  unvalidated into `sudo systemctl`, and `toCommit` unvalidated into `git
checkout`. Since an MCP client is a language model, these are influenced
  strings. `serviceName` must now be a unit name, `toCommit` a hex sha (which
  also stops a leading `-` being read by git as an option), `dir` absolute, and
  `reverbPort` / `limit` range-checked.

- **`remote.port` had no bounds at all.** Now 1-65535, deliberately _not_
  1024-65535 like the application ports: we connect to it over SSH, so 22 is
  legitimate, unlike a port a non-root systemd unit has to bind.

- **`docs/installation.md`**: `### Using npm` contained `bun add -g orkestra`.

### Added

- `src/config/enums.ts` — the controlled vocabularies in one place, so the CLI and
  the MCP server cannot disagree, with `requireServiceName`, `requireCommitSha`,
  `requireProjectDir`, `requirePort` and `requireLimit`.
- `src/deployment/dev-port.ts` — the single dev-port resolver shared by `up()` and
  the health monitor.

### Tests

379 → 408. New: `config/loader-silent-failure` (13), `config/enums` (36),
`mcp/tool-validation` (26), `cli/enum-boundary-guard` (11),
`deployment/dev-port` (29).

Two structural guards, both verified non-vacuous by reintroducing the bug and
confirming the failure: `cli/enum-boundary-guard` reads `cli.ts` and fails if an
option advertising a choice is ever unconstrained; `deployment/dev-port` fails if
either call site re-implements the precedence chain or stops consulting state.

Coverage 26.24% → 28.02% statements. `src/mcp/tools.ts` 8.1% → 62.16%;
`src/config/loader.ts` → 85%.

**Still uncovered:** `commands/up.ts` (426 lines) and `utils/health.ts` (319 lines)
remain at 0%. This release makes their _port decision_ shared and tested, but the
surrounding orchestration — spinners, process spawning, proxy reconfiguration — is
not. That needs an injectable process/filesystem seam and is the honest remaining
gap, unchanged by this release.

## [1.0.10] - 2026-10-04

Port-drift hardening, a shell-injection fix, an honest coverage gate, and 282
lines of dead code removed. Found by exercising the real binaries — `caddy`,
`systemd-analyze`, `mise`, and real `git` repositories — rather than by reading
code.

### Fixed

- **Arguments are no longer mangled by a shell, and can no longer be injected.**
  `utils/exec.ts` passed every argument through `/bin/sh` (`execa({ shell })`).
  Two consequences:
  - _Correctness._ Any argument containing a shell metacharacter broke. Real
    case: `git log -1 --format=%an|||%s` failed with
    `/bin/sh: Syntax error: "|" unexpected`, so `getCurrentGitInfo()` returned
    author `"unknown"` and an empty message for **every** deployment — deploy
    history has never recorded a real author.
  - _Security._ Arguments are built from project-controlled values (domains,
    project names, paths, service names), so a shell interpreted them.

  Execa now passes args as an argv array straight to `execve`. Verified safe:
  all 122 call sites pass a real binary plus an argv array, and none invokes a
  shell built-in. The one site that genuinely wants a shell,
  `run("sh", ["-c", ...])` in `utils/installer.ts`, still works. Windows keeps
  `shell: true` because Node cannot exec a `.cmd` shim directly.

- **`.git/info/exclude` never protected a tracked `.orkestra.yml`.** The 1.0.6 fix
  added the file to the exclude list, but that only affects _untracked_ files.
  Since `.orkestra.yml` normally ships in the repository, `reset --hard`
  overwrote it regardless and the protection was a no-op. Verified directly:
  with a tracked file and a host-specific value, `reset --hard` reverts it every
  time. `ensureResetExemptions()` now handles both cases — untracked files via
  the exclude file, tracked files via `git update-index --skip-worktree`, which
  is the mechanism that actually works. `freezeAgainstState()` remains the
  defence in depth, re-applying deployed ports after the reset regardless.

- **A corrupt `composer.json` or `package.json` silently changed the port.**
  `detectPortFromProject()` wrapped `JSON.parse` in `catch {}`, so a malformed
  file returned `null`, the caller fell back to a default, and the project
  landed on a port nobody chose — invisible, and the same class as every other
  port bug. A `readJsonIfPresent()` helper now separates _missing_ (normal,
  silent) from _invalid_ (warns, naming the file and the consequence). Files
  matched by regex, such as `.env` and `.rr.yaml`, cannot fail to parse, so
  absence remains their only failure mode and stays silent.

- **Failure to gitignore `.orkestra/` is reported.** That directory holds the
  host-specific port config; if it is committed it travels to every other
  machine and CI checkout. Now warns, with the consequence spelled out.

- **`orkestra remove` no longer hides units that keep serving traffic.**
  Stopping a unit that does not exist stays quiet, but failing to stop one that
  does exist means the process survives the removal. Stop failures are now
  collected and reported with the `systemctl` command to check.
  `disable`/`rm`/`daemon-reload` remain best-effort.

### Changed

- **The coverage number was inflated, and the vitest upgrade exposed it.**
  Vitest 5 omits files that were never imported, shrinking the denominator. Out
  of the box it reported `45.62% (1033/2264)` against the honest
  `21.21% (1033/4869)` — the same 1033 covered statements over half the
  denominator, with `src/commands`, `cli.ts` and `pipeline.ts` dropped from the
  report entirely rather than showing 0%. A project at 3% real coverage would
  have reported 45%. `coverage.all: true` keeps untested files in the report.
- **Coverage thresholds added and enforced in CI**, and `bun run check` now
  mirrors CI exactly (`typecheck → test → coverage → build`). Thresholds are a
  ratchet just under current honest numbers (26/24/32/26), not a target:
  `src/commands` is ~4.5k lines of sudo/systemd-bound orchestration that needs an
  injectable process/filesystem seam before unit tests would mean anything, and
  inflating that number with mock-heavy tests would be worse than leaving the
  gap visible.
- **vitest 3.2.7 → 5.0.3.** Clears
  `[high] vitest — Path Traversal / Arbitrary File Read via @vitest/mocker`.
  All tests pass unchanged; `orkestra audit -d .` now reports 0 CVE findings.

### Removed

282 lines of dead code, each verified to have zero importers, zero CLI
registration and zero interface consumers: `commands/register.ts` (96),
`providers/process/pm2.ts` (57), `plugins/sdk.ts` (60), and the orphaned
`ProviderManifest`, `ProcessProvider` and `RuntimeInfo` interfaces.

`RuntimeProvider` is trimmed to `detect()`, the only method anything called —
`current()`, `install()` and `use()` were 18 dead method bodies across six
providers. The mise implementation was not merely unused but wrong:
`current()` ran `mise current --json`, which is not a valid command in mise
2026.8 (the correct form is `mise ls --current --json`, which returns an object
keyed by tool name, not a single record), and `install()` hardcoded `node@`, so
a PHP request would have run `mise install node@8.4`. Keeping a broken shim for
a capability with no consumer is worse than deleting it: the next person to
reach for `MiseRuntime.current()` would get a silent `null`.

### Added

- `test/deployment/pipeline.test.ts` (31) — all eight steps plus failure paths.
  The deploy lock is deliberately not mocked: it is a real file, so the
  stale-lock case, lock contention and release-on-every-exit are tested for real.
  `pipeline.ts` 21.75% → **100%** statements and functions.
- `test/deployment/git.test.ts` (19) — against real git repositories, including
  that a tracked `.orkestra.yml` keeps its host-specific port and `reverbPort`
  across an actual `reset --hard` while tracked source files still update from
  `origin`. `git.ts` 1.88% → 93.75%.
- `test/utils/registration-errors.test.ts` (10) — absent vs corrupt config.

Suite 219 → 293. Honest overall coverage 21.21% → 26.24% statements.

## [1.0.9] - 2026-10-04

Two fixes on the deploy path, one of them a regression introduced by 1.0.8.

### Fixed

- **`deploy --dry-run` no longer fails when the toolchain is incomplete.**
  Regression from 1.0.8. `resolveBinaries` became strict — it throws when `php`
  or `composer` cannot be resolved, which is correct for a real deploy because
  those paths are baked into systemd `ExecStart`. But it was called _before_ the
  dry-run guard, so the read-only preview aborted on exactly the condition it
  exists to report. A preview now always renders and names the problem:

  ```
  i [Dry Run] Deployment preview for dryrun-app (Branch: main)
    • Framework:       laravel (^11.0)
  ⚠ Toolchain incomplete — a real deploy would stop here:
    Cannot resolve "php" to a real executable: php was not found on the system
    PATH and mise is not installed. Install php, or install mise so project
    toolchains are used.
    Resolved fallbacks: php=php composer=composer
  ```

  Verified end to end with `php`, `composer` and `mise` all absent from `PATH`:
  the preview renders, and the same environment still refuses the real deploy
  with exit code 1.

- **A restart can no longer move a project off its registered port.** Port drift
  returned in a different place from the 1.0.6 fix. `findAvailablePort` accepts an
  optional `forProjectPath`; when supplied, a project may reclaim the port state
  records for it. When omitted, that same port is treated as owned by somebody
  else. Three call sites omitted it, so an app could be started or restarted on a
  port other than the one in `.orkestra.yml`, breaking bookmarks, `.env` and the
  Caddy mapping:

  | Call site           | Before                                              |
  | ------------------- | --------------------------------------------------- |
  | `commands/up.ts`    | `findAvailablePort(port)`                           |
  | `commands/start.ts` | `findAvailablePort(port)`                           |
  | `utils/health.ts`   | `findAvailablePort(port)` — and **unconditionally** |

  The health-monitor path was the worst of the three: it re-resolved the port on
  _every_ auto-restart rather than only on a real conflict. All three now pass
  the project path, and the health path only scans when the configured port is
  genuinely occupied. This is the same failure you hit repeatedly across
  1.0.2–1.0.5, so it is worth confirming against `texel-front` before merging.

### Changed

- `isPortOccupied` was duplicated privately in `commands/up.ts` and
  `commands/start.ts`. Promoted to `state/ports.ts` and exported, so the health
  monitor uses the same check instead of re-deriving it. Probing `127.0.0.1` is
  the conservative direction, since a listener on `0.0.0.0` also holds loopback.
- Deployments that fail _before_ the pipeline lock — an unresolvable toolchain, or
  an undetectable framework — throw rather than being recorded in the deployment
  report, so they leave no entry in deploy history. Pre-existing behaviour, not
  introduced here; `rollback` and `orkestra audit --history` cannot see these
  failures. Tracked as a follow-up.

### Added

- `test/deployment/dry-run-and-port-guard.test.ts` (5) and
  `test/state/port-affinity.test.ts` (4). Suite 210 → 219. The port suite
  includes a structural guard that fails if any `findAvailablePort` call site
  omits the project path, so a fourth site cannot reintroduce the drift.

## [1.0.8] - 2026-10-03

Stack hardening for the mise + Caddy + systemd deployment path. Every change
below was found by exercising the real binaries, not by reading the code.

### Fixed

- **Caddy no longer corrupts the Caddyfile when a site block contains a nested
  block.** Site blocks were matched with `^\\s*domain\\s*\\{[^}]*\\}`, and `[^}]*`
  stops at the _first_ `}`, so any block containing `tls { }`, `handle { }`,
  `route { }` or `header { }` was rewritten only up to the inner brace. The
  orphaned remainder was not merely untidy — verified against the real `caddy`
  binary, the truncated file adapts to a config that **listens on the
  application's own port**:

  ```
  OLD: listen [':443']  hosts ['api.texelbd.com', 'reverse_proxy']
       listen [':8022'] hosts ['localhost']      <- steals the app port
  NEW: listen [':443']  hosts ['api.texelbd.com']
  ```

  So a single deploy of a domain with a nested block could make Caddy compete
  with the application for its port. Block matching is now a brace-depth scan
  that respects quoted matchers, so the block is replaced or removed whole.

- **Caddy reload failures are no longer swallowed.** Both the `systemctl reload
caddy` and the `caddy reload` paths discarded their exit code, so a config
  Caddy rejected still reported success — the same silent-drift class as the
  Reverb port bug. Both paths now throw with the captured stderr.
- **Caddy config is validated before it is written.** `caddy validate` was never
  invoked anywhere. Writes are now staged, validated, and only then committed; if
  the reload fails, the previous config is restored and reloaded so a bad edit
  cannot take the proxy down.
- **Unresolvable toolchains fail the deploy instead of degrading silently.**
  `resolveBinaries` fell back to a bare command name whenever `mise which`
  failed — untrusted project config, or a version not yet installed. `php` and
  `composer` are baked into systemd `ExecStart`, so systemd ran the unit with a
  minimal PATH and either failed to start or silently used a _different_ system
  PHP than the project targets, while the deploy reported success. Both now
  raise `BinaryResolutionError` naming the tool, the reason, and the fix. Tools
  that are not `ExecStart` paths (`node`, `bun`, `pnpm`, `yarn`, `npm`) still
  degrade to a bare name, since that is harmless.
- **Project mise config is trusted before resolution.** `mise trust` was never
  called, so a project-local `mise.toml` could make `mise which` report its
  tools as inactive. Now run automatically; opt out with
  `resolveBinaries(cwd, { trustProject: false })`.
- **Services are verified after restart instead of assumed.** `systemctl restart`
  succeeds once the unit is _started_, which for `Type=simple` means the process
  was forked. With `Restart=always` a unit that dies immediately loops forever
  and still reports a successful restart, so deploys claimed services were
  "restarted" while they were crash-looping. Units are now polled for a settle
  window and must be active at the end; a failure aborts the deploy and prints
  the relevant `journalctl` output. All units are restarted first and settled
  once, so the added latency is a single window rather than one per service.
- **Units wait for a usable network.** All four templates used
  `After=network.target`, which is reached before the network is usable, so a
  queue worker or Octane could lose its Redis/DB connection on boot. Now
  `network-online.target`.
- **Literal `%` in a unit is escaped.** systemd reads `%` as a specifier
  introducer. Confirmed against `systemd-analyze verify`: a project path
  containing `%z` yields `ExecStart=...100%z/...` and systemd rejects the unit
  with `Invalid slot`. Paths are rendered into both `WorkingDirectory` and
  `ExecStart`, so such a project produced a service that did not exist after
  deploy. Narrow, but a real hard failure.
- **Unhandled command failures now exit non-zero with a readable message.**
  Commander actions are wired fire-and-forget, so a rejected promise surfaced
  as a raw stack trace and an unreliable exit code.

### Changed

- `LimitNOFILE=65535` was set on the web, Octane and Reverb units but missing
  from the queue worker, which is the unit most likely to exhaust descriptors.

### Added

- `test/providers/caddy.test.ts` 22 → 27, `test/services/mise-resolver.test.ts`
  (12) and `test/services/systemd-hardening.test.ts` (22). Suite 167 → 210.
  All four generated unit types were additionally checked with the real
  `systemd-analyze verify` and are valid.

## [1.0.7] - 2026-10-03

### Fixed

- **Hosts file no longer destroys subdomain entries.** `HostsFileProvider` matched
  domains with `line.includes(domain)`, so `add("texelbd.com")` or
  `remove("texelbd.com")` also matched `api.texelbd.com` and `reverb.texelbd.com`
  and deleted them. Matching is now exact against the hostnames a line actually maps,
  comment-aware, case- and trailing-dot-insensitive, and alias-aware. `add()` is also
  idempotent regardless of the whitespace a hosts file uses.
- **Revived a dead injection-detection rule.** `SQL Injection (PHP concat)` required
  a dot directly after a quote-delimited literal, which can never match because PHP
  always closes the literal with its own quote before the concatenation dot. Any
  report claiming to check for this was silently clean. The rule now matches the real
  forms (`"x = " . $v`, `"a='{$v}'" . $w`, `$col . " = " . $val`) across
  `whereRaw|selectRaw|orderByRaw|havingRaw`, while `[^;]*` keeps the match inside a
  single statement so an unrelated dynamic expression is not misattributed.
- **Security scanner no longer flags its own test fixtures.** Scanning a clean
  repository that tests the scanner produced 14 findings against itself: seven from
  the secret scanner and seven more from the injection scanner, which also matched the
  literal rule names inside its own `it(...)` titles and `toContain()` assertions. AWS's
  published documentation keys are now always ignored; fixtures under
  `test/`/`spec/`/`fixtures/` are suppressed only when the line carries an explicit
  `example`/`dummy`/`fake` marker _outside the matched credential itself_; and the
  scanner's own suite is exempt alongside `src/security/`. A genuine leak or
  vulnerability committed under `test/` is still reported, and both cases are pinned by
  tests.

### Changed

- Migrated the toolchain from pnpm to Bun 1.4+ for install, build, test, and type
  checking. `pnpm-lock.yaml` and `pnpm-workspace.yaml` are replaced by `bun.lock`;
  pnpm's `allowBuilds` maps to `trustedDependencies` in `package.json`.
- CI and Release now provision Bun via `oven-sh/setup-bun@v2` and run
  `bun install --frozen-lockfile`. The setup-node cache dependency on
  `pnpm store path` is gone, so the earlier step-ordering failure cannot recur.
- Added `bun run test:coverage` and `bun run check` (typecheck, test, build), plus
  `@vitest/coverage-v8`, which was previously missing so coverage could not be
  measured at all.
- Installation docs now list `bun add -g orkestra` first. Orkestra still _detects_
  pnpm, npm, yarn, and composer when deploying applications — that is a feature for
  target projects and is unchanged.

### Added

- Test coverage for the highest-risk previously untested code: Caddyfile domain-block
  editing, exact-name hosts-file matching, the security scanners, and port resolution
  across all three framework providers. The suite grew from 97 to 167 tests;
  `src/providers/hosts`, `src/security`, and the application providers are now between
  71% and 100% covered.

## [1.0.6] - 2026-10-03

### Fixed

- **Reverb no longer hardcoded to port 8080.** `systemd.ts` rendered `REVERB_PORT` from
  `options.reverbPort || 8080`, but neither the deploy pipeline nor `redeploy` passed
  `reverbPort` to `installService`, so every deploy silently rewrote the Reverb unit to
  bind 8080 regardless of `.orkestra.yml`. Both callers now forward the resolved port.
- **Octane and queue configuration is no longer discarded.** `octaneServer`, `maxRequests`,
  and the queue tuning options (`sleep`, `tries`, `timeout`, `maxJobs`, `maxTime`) were
  never forwarded to the systemd units, so `services.octane.server` and `services.queue.*`
  were silently ignored and units fell back to defaults.
- **Deploy now fails on proxy configuration errors.** A Caddy write failure was caught and
  swallowed, so services could restart against a proxy that was never written while the
  report claimed success.
- **Deploy now fails on health check failures.** Unhealthy checks were recorded with status
  `"success"`; they are now recorded as `"failed"` and abort the deployment.
- **Octane server detection.** Both branches of the detection `if` assigned `roadrunner`,
  making Swoole and FrankenPHP undetectable. Detection now honours explicit config, then
  RoadRunner artefacts, then extension availability.
- **Octane server precedence.** `services.octane.server` in `.orkestra.yml` is now honoured
  when rendering the unit, not only during detection.
- **`.orkestra.yml` survives `git reset --hard`.** `syncGitBranch` now appends the file to
  `.git/info/exclude`, so the deployment-local port/domain cannot be reverted to a
  repository default by the default `reset` sync strategy.

### Changed

- Added `src/deployment/ports.ts` as the single source of truth for port and domain
  resolution (`resolvePorts`, `freezeAgainstState`). The precedence chain was previously
  duplicated across five call sites, which is how the Reverb port drift recurred across
  releases.
- `services` command now resolves ports against deployment state, so the displayed port
  matches the deployed unit rather than a `.orkestra.yml` that `git reset --hard` reverted.
- Removed the divergent `src/services/templates/**.service` files. They were never copied
  into the published package and had already drifted from the inline templates (for example
  `laravel/web.service` hardcoded `artisan serve` while the inline web template uses
  `{{EXEC_START}}`). `DEFAULT_TEMPLATES` in `services/systemd.ts` is now the only source.
- Removed `ServicesManager.setupLaravelServices`, which had no callers.

### Added

- Regression coverage for all of the above: `test/deployment/ports.test.ts`,
  `test/deployment/laravel-provider-ports.test.ts`, `test/services/systemd-units.test.ts`
  (test suite grew from 51 to 90 tests).

## [1.0.5] - 2026-09-10

### Fixed

- `orkestra down` now stops deployed systemd services (`octane`, `web`, `queue`, `reverb`)
  in addition to the local dev process, so deployed applications can be paused. Previously
  it only killed the dev PID tree and reported "No server running" for deployed services.

## [1.0.4] - 2026-09-10

### Fixed

- `reverbPort` and `reverbDomain` are persisted in `~/.orkestra/state.json` and preserved
  across `deploy`, preventing the Reverb port from reverting to 8080 after a git sync.
- `redeploy` preserves Reverb configuration from deployment state when `.orkestra.yml` is
  reverted by the sync strategy.

## [1.0.3] - 2026-09-10

### Added

- `orkestra redeploy`: git sync, dependency install (Composer for Laravel, bun/pnpm/npm for
  Node), `optimize:clear` + `optimize`, then service restart — without touching ports,
  domains, or the Caddy configuration.
- `--skip-build` and `--skip-optimize` flags for targeted restarts.

### Fixed

- `deploy` preserves the deployed port and domain after `git reset --hard`, preventing the
  reverse proxy and systemd units from drifting to a repository default.

## [1.0.2] - 2026-09-10

### Fixed

- Caddy domain block matching now anchors on an exact domain match, so registering one domain
  no longer rewrites neighbouring proxy blocks.

## [1.0.1] - 2026-09-10

### Added

- Security audit bundle: secrets and PII detection (including Bangladeshi NID and phone
  patterns), injection and validation gap detection (SQLi, command injection, XSS), and
  online CVE lookups via npm audit, Composer audit, and OSV.dev.
- `orkestra audit` / `orkestra security` commands, an audit trail at
  `~/.orkestra/audit.log.jsonl`, and the `orkestra_audit`, `orkestra_security_scan`, and
  `orkestra_audit_history` MCP tools.

## [1.0.0] - 2026-07-25

### Added

- Share projects via tunnel using localtunnel
- QR code generation for mobile sharing
- Session persistence for active tunnels
- Auto-install localtunnel when sharing
- Smart installer with user permission for Caddy/mkcert
- Windows support (PowerShell, where.exe, UAC elevation)
- PowerShell shell completions
- Graceful degradation for missing tools
- Merged `init` and `register` into single `init` command
- Auto-add `.orkestra` to `.gitignore` on init
- Clean logs and `.orkestra` directory on remove
- Health monitoring with auto-restart (max 3 attempts)
- Log capture with rotation (10MB per file)
- `--foreground` mode for direct output
- `--all` flag for multi-project operations
- `status --json` for machine-readable output
- `status --verbose` for detailed view
- `status --watch` for auto-refresh
- `logs --follow` for real-time logging
- `logs --since` for time-based filtering
- `shell` command with project environment variables
- `completions` command for ZSH/Bash/Fish/PowerShell
- Cross-platform sudo/elevation handling
- Platform-aware cert directory resolution

### Changed

- Port detection now uses config file priority
- Better error messages with install instructions
- Updated README with comprehensive documentation

### Fixed

- Port detection for `--port=XXX` format (with equals sign)
- Bash completion script escaping issue
- Runtime providers using global `which()` function
- Caddy cert directory platform-aware paths

## [0.4.0] - 2026-07-24

### Added

- `up --all` to start all registered projects
- `down --all` to stop all running servers
- Health monitoring with auto-restart
- `status --json` for machine-readable output
- `status --verbose` for detailed view
- `status --watch` for auto-refresh
- `shell` command with project environment variables

## [0.3.0] - 2026-07-24

### Added

- Log capture to `.orkestra/logs/<project>.log`
- `up --foreground` for direct output
- `logs --follow` for real-time logging
- `logs --since` for time-based filtering
- `logs --stream` for stdout/stderr filtering
- `logs --list` to list log files
- Log rotation at 10MB per file

## [0.2.0] - 2026-07-24

### Added

- `up` command with auto-registration
- `down` command to stop servers
- `status` command to show project status
- `startCommand` config field
- Deep port detection from package.json, .env
- Shared registration utility

## [0.1.0] - 2026-07-23

### Added

- Initial release
- `register` command for project registration
- `remove` command for cleanup
- `list` command to show projects
- `doctor` command to check prerequisites
- `open` command to open in browser
- `init` command to create config
- Provider-based architecture
- Framework detection (18 frameworks)
- Proxy providers: Caddy, Apache, Nginx, Traefik
- SSL via mkcert
- Hosts file management
