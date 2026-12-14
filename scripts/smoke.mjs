#!/usr/bin/env node
/**
 * Package smoke test: installs the packed tarball into throwaway consumer projects and checks
 * that real apps can use it the way the README says.
 *
 *   node scripts/smoke.mjs                      # packs the current dist/ (run `pnpm build` first)
 *   node scripts/smoke.mjs --tarball x.tgz      # uses an existing tarball (CI: packed on another job)
 *   node scripts/smoke.mjs --only cjs-require   # runs some cases only (comma-separated)
 *   node scripts/smoke.mjs --keep               # keeps the temp directory for debugging
 *   node scripts/smoke.mjs --pin zod@4.7.0      # installs this version in the consumer (repeatable;
 *                                               # the canary passes the versions it tests)
 *
 * Cases:
 *   basic-app        examples/basic-app (ESM, nodenext) compiled with tsc, started, and called over HTTP:
 *                    one 201 and one 422, both compared byte for byte
 *   bundler          type-check of all three entries with `moduleResolution: bundler`,
 *                    `skipLibCheck: false` and `exactOptionalPropertyTypes`
 *   cjs-require      require() of all three entries from a CommonJS file
 *   strict-libcheck  tsc with `skipLibCheck: false` (the published .d.ts must type-check)
 *   cjs-node10       CommonJS TypeScript project with `moduleResolution: node10` (uses `typesVersions`),
 *                    compiled and run (TypeScript 6 gets `--ignoreDeprecations 6.0`; skipped on
 *                    TypeScript 7, which removed node10)
 *   cjs-nodenext     CommonJS TypeScript project with `module: nodenext`, the setting the docs
 *                    recommend, compiled and run (skipped before TypeScript 5.8)
 *   dts-emit         a library of wrappers (`const AppDto = (name) => Dto(name)`, …) compiled with
 *                    `declaration: true`: the emitted .d.ts must name our types through the public
 *                    entries only, never `dist/` or a hashed chunk
 *   unbundled        dist/ mirrors src/: dist/core/index.js only re-exports (so a bundler drops what
 *                    an app does not import), and there is exactly one metadata store module
 *
 * The consumer's TypeScript is the one examples/basic-app asks for; `--pin typescript@5.4` (CI's
 * TypeScript matrix) runs every case with another version.
 *
 * Uses only Node.js built-ins and npm, so it also runs on the oldest supported Node.js (22.12.0),
 * where the dev toolchain (pnpm, tsdown, eslint) does not.
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES = path.join(ROOT, 'scripts', 'smoke', 'fixtures');
const BASIC_APP = path.join(ROOT, 'examples', 'basic-app');
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 3 * 60 * 1000;
const SERVER_START_TIMEOUT_MS = 30 * 1000;

const { values: args } = parseArgs({
  options: {
    tarball: { type: 'string' },
    only: { type: 'string' },
    keep: { type: 'boolean', default: false },
    pin: { type: 'string', multiple: true, default: [] },
  },
});

/** Thrown by a case; `output` is the command output that explains the failure. */
class CaseError extends Error {
  constructor(message, output = '') {
    super(message);
    this.output = output;
  }
}

/** Runs a command to completion; throws a CaseError with its output when it exits non-zero. */
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.error) throw new CaseError(`${command} ${commandArgs.join(' ')}: ${result.error.message}`, output);
  if (result.status !== 0) {
    throw new CaseError(`${command} ${commandArgs.join(' ')} exited with ${String(result.status)}`, output);
  }
  return output;
}

/** Thrown by a case that does not apply to this setup (a TypeScript version, say); not a failure. */
class CaseSkip extends Error {}

/** Runs the consumer's TypeScript compiler (installed in the consumer, not the repo's). */
function tsc(consumer, project, extraArgs = []) {
  return run(
    process.execPath,
    [path.join(consumer, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', project, ...extraArgs],
    { cwd: consumer },
  );
}

/** The consumer's TypeScript version as `[major, minor]`. */
function typescriptVersion(consumer) {
  const { version } = JSON.parse(
    readFileSync(path.join(consumer, 'node_modules', 'typescript', 'package.json'), 'utf8'),
  );
  const [major = 0, minor = 0] = String(version).split('.').map(Number);
  return [major, minor];
}

function installedPackage(consumer) {
  return path.join(consumer, 'node_modules', 'nest-zod-kit');
}

function packTarball(destination) {
  run('pnpm', ['pack', '--pack-destination', destination], { cwd: ROOT });
  const tarball = readdirSync(destination).find((file) => file.endsWith('.tgz'));
  if (!tarball) throw new Error(`pnpm pack wrote no .tgz to ${destination}`);
  return path.join(destination, tarball);
}

/** `--pin zod@4.7.0 --pin @nestjs/core@12.6.3` → `{ zod: '4.7.0', '@nestjs/core': '12.6.3' }`. */
function parsePins(pins) {
  return Object.fromEntries(
    pins.map((pin) => {
      const at = pin.lastIndexOf('@');
      if (at <= 0 || at === pin.length - 1) throw new Error(`--pin ${pin}: expected <name>@<version>`);
      return [pin.slice(0, at), pin.slice(at + 1)];
    }),
  );
}

/**
 * One npm project for every case: the dependencies examples/basic-app declares, with its
 * `nest-zod-kit` (`file:../..`, for people who run the example by hand) replaced by the tarball,
 * and `--pin` versions on top (a pin may also add a package, e.g. @nestjs/swagger).
 */
function createConsumer(workDir, tarball) {
  const consumer = path.join(workDir, 'consumer');
  const app = JSON.parse(readFileSync(path.join(BASIC_APP, 'package.json'), 'utf8'));
  const manifest = {
    name: 'nest-zod-kit-smoke-consumer',
    private: true,
    dependencies: {
      ...app.dependencies,
      ...app.devDependencies,
      ...parsePins(args.pin),
      'nest-zod-kit': `file:${tarball}`,
    },
  };
  cpSync(FIXTURES, consumer, { recursive: true });
  cpSync(BASIC_APP, path.join(consumer, 'basic-app'), {
    recursive: true,
    filter: (source) => !/[\\/](node_modules|dist|package-lock\.json)$/.test(source),
  });
  writeFileSync(path.join(consumer, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: consumer,
    timeout: INSTALL_TIMEOUT_MS,
  });
  return consumer;
}

/** Starts the compiled app with PORT=0 and resolves with its URL from the "Listening on" line. */
function startApp(entry) {
  const child = spawn(process.execPath, [entry], { env: { ...process.env, PORT: '0' } });
  let output = '';
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new CaseError('the app did not start in time', output));
    }, SERVER_START_TIMEOUT_MS);
    const onData = (chunk) => {
      output += String(chunk);
      const match = /Listening on (http:\/\/\S+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new CaseError(`the app exited with ${String(code)} before listening`, output));
    });
  });
  return { child, url, output: () => output };
}

async function expectResponse(url, body, expected) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const wanted = JSON.stringify(expected.body);
  if (response.status !== expected.status || text !== wanted) {
    throw new CaseError(
      `POST ${url}: expected ${String(expected.status)} ${wanted}\n  got ${String(response.status)} ${text}`,
    );
  }
  return `${String(response.status)} ${text}`;
}

async function basicApp(consumer) {
  const dir = path.join(consumer, 'basic-app');
  tsc(consumer, dir);
  const app = startApp(path.join(dir, 'dist', 'main.js'));
  try {
    const base = await app.url;
    const created = await expectResponse(
      `${base}/users`,
      { name: '  Ada Lovelace ', email: 'ADA@Example.COM' },
      { status: 201, body: { id: 1, name: 'Ada Lovelace', email: 'ada@example.com' } },
    );
    const rejected = await expectResponse(
      `${base}/users`,
      { email: 'not-an-email', role: 'admin' },
      {
        status: 422,
        body: {
          error: {
            code: 'VALIDATION_FAILED',
            details: [
              { field: 'name', code: 'REQUIRED' },
              { field: 'email', code: 'INVALID_EMAIL', params: { format: 'email' } },
              { field: 'role', code: 'UNKNOWN_FIELD' },
            ],
          },
        },
      },
    );
    return `${created}\n${rejected}`;
  } catch (error) {
    if (error instanceof CaseError) error.output ||= app.output();
    throw error;
  } finally {
    app.child.kill();
  }
}

/** tsc diagnostics as `{ file, text }`; `file` is relative to the consumer. */
function diagnostics(output) {
  return output
    .split('\n')
    .filter((line) => /error TS\d+/.test(line))
    .map((line) => ({ file: line.split('(')[0] ?? '', text: line }));
}

/**
 * `skipLibCheck: false` also checks the .d.ts files of NestJS, zod and @types/node. Only errors in
 * this package's .d.ts (or the fixture) fail the case; errors in other packages are reported.
 */
function strictLibCheck(consumer, fixture) {
  try {
    return tsc(consumer, path.join(consumer, fixture)) || 'no errors';
  } catch (error) {
    if (!(error instanceof CaseError)) throw error;
    const all = diagnostics(error.output);
    const ours = all.filter(
      ({ file }) => !file.includes('node_modules/') || file.includes('node_modules/nest-zod-kit/'),
    );
    if (ours.length > 0 || all.length === 0) throw error;
    return `no errors in nest-zod-kit; ${String(all.length)} in other packages:\n${all.map((d) => d.text).join('\n')}`;
  }
}

/**
 * Lines of the emitted .d.ts files that reach into the package's build output: `dist/`, a hashed
 * chunk, `node_modules`, or a `nest-zod-kit` specifier other than the public entries. Such a .d.ts
 * breaks for the library's users (chunk names change with every release).
 */
function privateTypeReferences(dir) {
  const offending = [];
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!String(file).endsWith('.d.ts')) continue;
    const lines = readFileSync(path.join(dir, String(file)), 'utf8').split('\n');
    lines.forEach((line, index) => {
      const specifiers = [...line.matchAll(/(?:from\s+|import\()\s*["']([^"']+)["']/g)].map((match) => match[1]);
      const bad =
        /\bdist\/|node_modules/.test(line) ||
        specifiers.some(
          (specifier) =>
            /-[0-9a-f]{8}(?:\.d)?(?:\.ts|\.js)?$/i.test(specifier) ||
            (specifier.startsWith('nest-zod-kit') && !/^nest-zod-kit\/(?:core|nest|testing)$/.test(specifier)),
        );
      if (bad) offending.push(`${String(file)}:${String(index + 1)}: ${line.trim()}`);
    });
  }
  return offending;
}

function dtsEmit(consumer) {
  const dir = path.join(consumer, 'dts-emit');
  tsc(consumer, dir);
  const out = path.join(dir, 'dist');
  const offending = privateTypeReferences(out);
  if (offending.length > 0) {
    throw new CaseError(
      'the emitted .d.ts reaches into the package build instead of a public entry',
      offending.join('\n'),
    );
  }
  return readFileSync(path.join(out, 'index.d.ts'), 'utf8').trim();
}

/**
 * `node10` is deprecated in TypeScript 6 (TS5101 without `ignoreDeprecations: "6.0"`, which
 * TypeScript 5 rejects with TS5103) and removed in TypeScript 7 (TS5108).
 */
function cjsNode10(consumer) {
  const [major] = typescriptVersion(consumer);
  if (major >= 7) throw new CaseSkip(`TypeScript ${String(major)} removed moduleResolution node10`);
  const dir = path.join(consumer, 'cjs-node10');
  tsc(consumer, dir, major === 6 ? ['--ignoreDeprecations', '6.0'] : []);
  return run(process.execPath, [path.join(dir, 'dist', 'index.js')]);
}

/** TypeScript compiles `require()` of an ES module under `nodenext` from 5.8 on. */
function cjsNodenext(consumer) {
  const [major, minor] = typescriptVersion(consumer);
  if (major < 5 || (major === 5 && minor < 8)) {
    throw new CaseSkip(`TypeScript ${String(major)}.${String(minor)} cannot require() an ES module (5.8+)`);
  }
  const dir = path.join(consumer, 'cjs-nodenext');
  tsc(consumer, dir);
  return run(process.execPath, [path.join(dir, 'dist', 'index.js')]);
}

/**
 * The build mirrors src/ (tsdown `unbundle`). A bundled entry file carries top-level code (the
 * decorated built-in DTOs), so a bundler keeps all of `nest-zod-kit/core`, zod included, for one
 * import; and a second copy of the metadata store would hide DTOs from `nest` and `testing`.
 */
function unbundled(consumer) {
  const dist = path.join(installedPackage(consumer), 'dist');
  const problems = [];
  const statements = readFileSync(path.join(dist, 'core', 'index.js'), 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
  const other = statements.find((statement) => !/^(?:import|export)\b/.test(statement));
  if (other) problems.push(`dist/core/index.js has code besides imports and exports: ${other}`);
  const files = readdirSync(dist, { recursive: true }).map(String);
  const stores = files.filter((file) => path.basename(file) === 'metadata-store.js');
  if (stores.length !== 1) problems.push(`expected one metadata-store.js, found: ${stores.join(', ') || 'none'}`);
  if (problems.length > 0) throw new CaseError('the build is not one module per source file', problems.join('\n'));
  return `${String(files.filter((file) => file.endsWith('.js')).length)} modules, one metadata store (${stores[0]})`;
}

const CASES = {
  'basic-app': basicApp,
  bundler: (consumer) => strictLibCheck(consumer, 'bundler'),
  'cjs-require': (consumer) => run(process.execPath, [path.join(consumer, 'cjs-require', 'index.cjs')]),
  'strict-libcheck': (consumer) => strictLibCheck(consumer, 'strict-libcheck'),
  'cjs-node10': cjsNode10,
  'cjs-nodenext': cjsNodenext,
  'dts-emit': dtsEmit,
  unbundled,
};

function selectedCases() {
  if (!args.only) return Object.keys(CASES);
  const names = args.only.split(',').map((name) => name.trim());
  const unknown = names.filter((name) => !(name in CASES));
  if (unknown.length > 0)
    throw new Error(`Unknown case(s): ${unknown.join(', ')}. Known: ${Object.keys(CASES).join(', ')}`);
  return names;
}

function indent(text) {
  return text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
}

async function runCases(consumer, names) {
  let failed = 0;
  let skipped = 0;
  for (const name of names) {
    try {
      const output = await CASES[name](consumer);
      console.log(`PASS ${name}\n${indent(output)}`);
    } catch (error) {
      if (error instanceof CaseSkip) {
        skipped += 1;
        console.log(`SKIP ${name}: ${error.message}`);
        continue;
      }
      failed += 1;
      const output = error instanceof CaseError ? error.output : '';
      console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
      if (output) console.log(indent(output));
    }
  }
  return { failed, skipped };
}

async function main() {
  const names = selectedCases();
  const workDir = mkdtempSync(path.join(tmpdir(), 'nest-zod-kit-smoke-'));
  try {
    const tarball = args.tarball ? path.resolve(args.tarball) : packTarball(workDir);
    console.log(`Node.js ${process.version}, tarball ${tarball}\nInstalling into ${workDir} …`);
    const consumer = createConsumer(workDir, tarball);
    console.log(`TypeScript ${typescriptVersion(consumer).join('.')}`);
    const { failed, skipped } = await runCases(consumer, names);
    const passed = names.length - failed - skipped;
    console.log(
      `\n${String(passed)}/${String(names.length)} smoke cases passed${skipped > 0 ? `, ${String(skipped)} skipped` : ''}`,
    );
    process.exitCode = failed > 0 ? 1 : 0;
  } catch (error) {
    if (error instanceof CaseError && error.output) console.error(error.output);
    throw error;
  } finally {
    if (args.keep) console.log(`Kept ${workDir}`);
    else rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
