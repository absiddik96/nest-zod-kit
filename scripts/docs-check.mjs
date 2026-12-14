#!/usr/bin/env node
/**
 * Docs code check: every ```ts block of README.md and docs/*.md is type-checked and run against the
 * packed tarball, the way a reader would copy it into a project.
 *
 *   node scripts/docs-check.mjs                      # packs the current dist/ (run `pnpm build` first)
 *   node scripts/docs-check.mjs --tarball x.tgz      # uses an existing tarball (CI)
 *   node scripts/docs-check.mjs --only testing.md    # checks some docs only (comma-separated file names)
 *   node scripts/docs-check.mjs --keep               # keeps the temp directory for debugging
 *
 * How blocks become files:
 * - A block whose first line is a file-name comment (`// jobs.dto.ts`, `// main.ts (ESM only: …)`) is
 *   written under that name, otherwise as `block-<n>.ts`. Each doc gets its own directory.
 * - A relative import (`./jobs.dto.js`) that the doc has no block for is taken from the block of that
 *   name in another doc: getting-started.md first, otherwise the only doc that has one.
 * - `await app.listen(<port>)` is rewritten to `await app.listen(0); await app.close();`, so a `main.ts`
 *   block starts the real server on a free port and stops again. Nothing else is rewritten.
 *
 * Markers (an HTML comment on the line before the fence; invisible on GitHub and npm):
 *   <!-- docs-check: skip -->                 not checked at all (a fragment such as a single method)
 *   <!-- docs-check: no-run -->               type-checked only (opens other ports, needs a broker, …)
 *   <!-- docs-check: expect-error TS2322 -->  must fail type-checking, with that code only
 * A block without a marker must compile and run: fragments are not skipped silently.
 *
 * What "run" means:
 * - `*.test.ts` blocks run with vitest, configured by the docs' own `vitest.config.ts` block (testing.md).
 * - Every other block is imported by node in its own process. Then each exported `@Module()` class is
 *   started with `NestFactory.create()` + `init()` + `close()`, which reports startup errors (a route
 *   without a schema, say). An exported controller that no `@Module()` of the same doc lists, and that
 *   has no constructor parameters, is started in `@Module({ imports: [NestZodModule.forRoot()] })`.
 *
 * The consumer installs the tarball with npm, plus the versions of the repo's devDependencies, so the
 * check sees what a reader sees. Uses only Node.js built-ins and npm.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..');
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 3 * 60 * 1000;
const RUN_TIMEOUT_MS = 60 * 1000;
/** Where a doc's missing relative imports are looked up first. */
const PRIMARY_DOC = 'docs/getting-started.md';

const { values: args } = parseArgs({
  options: {
    tarball: { type: 'string' },
    only: { type: 'string' },
    keep: { type: 'boolean', default: false },
  },
});

/** Runs a command to completion; returns `{ status, output }` (never throws on a non-zero exit). */
function exec(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    timeout: options.timeout ?? COMMAND_TIMEOUT_MS,
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.error) return { status: -1, output: `${result.error.message}\n${output}`.trim() };
  return { status: result.status ?? -1, output };
}

function run(command, commandArgs, options = {}) {
  const { status, output } = exec(command, commandArgs, options);
  if (status !== 0) throw new Error(`${command} ${commandArgs.join(' ')} exited with ${String(status)}\n${output}`);
  return output;
}

// ---------------------------------------------------------------------------------------------
// Extraction

const FENCE_OPEN = /^(\s*)```(?:ts|typescript)\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const MARKER = /<!--\s*docs-check:\s*(skip|no-run|expect-error\s+(TS\d+))\s*-->/;
const FILE_NAME = /^\/\/\s*([\w.-]+\.ts)\b/;

/** README.md and docs/*.md, as paths relative to the repo. */
function docFiles() {
  const docs = readdirSync(path.join(ROOT, 'docs'))
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => `docs/${file}`);
  const all = ['README.md', ...docs];
  if (!args.only) return all;
  const wanted = args.only.split(',').map((name) => name.trim());
  const unknown = wanted.filter((name) => !all.some((doc) => doc === name || path.basename(doc) === name));
  if (unknown.length > 0) throw new Error(`--only: unknown doc(s) ${unknown.join(', ')}`);
  return all.filter((doc) => wanted.includes(doc) || wanted.includes(path.basename(doc)));
}

/**
 * The ts blocks of one doc: `{ doc, line, name, code, marker, expectCode }`. `line` is the line of
 * the opening fence (1-based), so line `n` of the block is line `line + n` of the doc.
 */
function extractBlocks(doc) {
  const lines = readFileSync(path.join(ROOT, doc), 'utf8').split('\n');
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const open = FENCE_OPEN.exec(lines[index] ?? '');
    if (!open) continue;
    const indent = open[1]?.length ?? 0;
    const body = [];
    let end = index + 1;
    for (; end < lines.length && !FENCE_CLOSE.test(lines[end] ?? ''); end += 1) body.push(lines[end] ?? '');
    let before = index - 1;
    while (before >= 0 && (lines[before] ?? '').trim() === '') before -= 1;
    const marker = MARKER.exec(lines[before] ?? '');
    const code = body.map((line) => line.slice(Math.min(indent, line.length - line.trimStart().length))).join('\n');
    blocks.push({
      doc,
      line: index + 1,
      name: FILE_NAME.exec(code)?.[1] ?? `block-${String(blocks.length + 1)}.ts`,
      code: `${code}\n`,
      marker: marker ? (marker[2] ? 'expect-error' : marker[1]) : undefined,
      expectCode: marker?.[2],
    });
    index = end;
  }
  const seen = new Set();
  for (const block of blocks) {
    if (seen.has(block.name)) throw new Error(`${doc}:${String(block.line)}: a second block named ${block.name}`);
    seen.add(block.name);
  }
  return blocks;
}

function docDir(doc) {
  return path.basename(doc, '.md').toLowerCase();
}

/** `./jobs.dto.js` → `jobs.dto.ts`, for each relative import of the code. */
function relativeImports(code) {
  return [...code.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]\.\/([\w.-]+)\.js['"]/g)].map(
    (match) => `${match[1]}.ts`,
  );
}

const LISTEN = /await\s+([\w$]+)\.listen\(([^)]*)\)\s*;?/g;

/** The code written to disk: `listen(port)` becomes listen on a free port and close. */
function runnableCode(code) {
  return code.replace(LISTEN, (_match, app) => `await ${app}.listen(0); await ${app}.close();`);
}

/**
 * Writes the checked blocks into `<blocksDir>/<doc>/`, with the blocks they import from other docs.
 * Returns `{ files, origins }`: the checked blocks by file, and every written file's block.
 */
function writeBlocks(blocksDir, docs, allBlocks) {
  const byName = new Map();
  for (const block of allBlocks) {
    if (block.marker === 'skip') continue;
    byName.set(block.name, [...(byName.get(block.name) ?? []), block]);
  }
  const files = new Map();
  const origins = new Map();
  for (const doc of docs) {
    const dir = path.join(blocksDir, docDir(doc));
    mkdirSync(dir, { recursive: true });
    const own = allBlocks.filter((block) => block.doc === doc && block.marker !== 'skip');
    const pending = [...own];
    const written = new Set();
    while (pending.length > 0) {
      const block = pending.shift();
      if (written.has(block.name)) continue;
      written.add(block.name);
      const file = path.join(dir, block.name);
      writeFileSync(file, runnableCode(block.code));
      origins.set(file, block);
      if (block.doc === doc) files.set(file, block);
      for (const name of relativeImports(block.code)) {
        if (written.has(name) || own.some((other) => other.name === name)) continue;
        const candidates = (byName.get(name) ?? []).filter((other) => other.doc !== doc);
        const source =
          candidates.find((other) => other.doc === PRIMARY_DOC) ??
          (candidates.length === 1 ? candidates[0] : undefined);
        if (!source) {
          const where = candidates.map((other) => other.doc).join(', ') || 'no doc';
          throw new Error(
            `${block.doc}:${String(block.line)}: imports ./${name.replace(/\.ts$/, '.js')}, found in ${where}`,
          );
        }
        pending.push(source);
      }
    }
  }
  return { files, origins };
}

// ---------------------------------------------------------------------------------------------
// Consumer

function packTarball(destination) {
  run('pnpm', ['pack', '--pack-destination', destination], { cwd: ROOT });
  const tarball = readdirSync(destination).find((file) => file.endsWith('.tgz'));
  if (!tarball) throw new Error(`pnpm pack wrote no .tgz to ${destination}`);
  return path.join(destination, tarball);
}

/** The repo's devDependency versions for the packages a doc block imports. */
function consumerDependencies(tarball) {
  const repo = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const dev = repo.devDependencies;
  const pick = (name) => {
    if (!dev[name]) throw new Error(`package.json has no devDependency ${name}`);
    return dev[name];
  };
  return {
    'nest-zod-kit': `file:${tarball}`,
    '@nestjs/common': pick('@nestjs/common'),
    '@nestjs/core': pick('@nestjs/core'),
    '@nestjs/microservices': pick('@nestjs/core'),
    '@nestjs/platform-express': pick('@nestjs/platform-express'),
    '@nestjs/swagger': pick('@nestjs/swagger'),
    '@nestjs/testing': pick('@nestjs/testing'),
    'reflect-metadata': pick('reflect-metadata'),
    rxjs: pick('rxjs'),
    zod: pick('zod'),
    typescript: pick('typescript'),
    '@types/node': pick('@types/node'),
    vitest: pick('vitest'),
    'unplugin-swc': pick('unplugin-swc'),
    '@swc/core': pick('@swc/core'),
    'react-hook-form': 'latest',
    react: 'latest',
    '@types/react': 'latest',
    '@types/express': 'latest',
  };
}

const TSCONFIG = {
  compilerOptions: {
    target: 'es2023',
    lib: ['es2023', 'dom'],
    module: 'nodenext',
    moduleResolution: 'nodenext',
    strict: true,
    noUncheckedIndexedAccess: true,
    noImplicitOverride: true,
    experimentalDecorators: true,
    emitDecoratorMetadata: true,
    skipLibCheck: false,
    types: ['node'],
    rootDir: 'blocks',
    outDir: 'out',
    noEmitOnError: false,
  },
  include: ['blocks/**/*.ts'],
};

/** Used when no doc has a `vitest.config.ts` block. */
const FALLBACK_VITEST_CONFIG = `import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
});
`;

/**
 * Imports one emitted block, then starts its exported modules (and the controllers no module of
 * the doc lists). argv: <file> <comma-separated controller names that a module of the doc lists>.
 */
const RUNNER = `import 'reflect-metadata';
import { pathToFileURL } from 'node:url';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

const [file, listed = ''] = process.argv.slice(2);
const inModules = new Set(listed.split(',').filter(Boolean));
const MODULE_KEYS = ['imports', 'controllers', 'providers', 'exports'];
const exports = await import(pathToFileURL(file).href);
const started = [];

async function start(label, module) {
  const app = await NestFactory.create(module, { logger: ['error'], abortOnError: false });
  await app.init();
  await app.close();
  started.push(label);
}

for (const [name, value] of Object.entries(exports)) {
  if (typeof value !== 'function') continue;
  const keys = Reflect.getMetadataKeys(value);
  if (MODULE_KEYS.some((key) => keys.includes(key))) {
    await start(\`module \${name}\`, value);
  } else if (Reflect.getMetadata('__controller__', value) && !inModules.has(name)) {
    const params = Reflect.getMetadata('design:paramtypes', value) ?? [];
    if (params.length > 0) {
      started.push(\`controller \${name} not started (constructor parameters)\`);
      continue;
    }
    const { NestZodModule } = await import('nest-zod-kit/nest');
    class DocsCheckModule {}
    Module({ imports: [NestZodModule.forRoot()], controllers: [value] })(DocsCheckModule);
    await start(\`controller \${name}\`, DocsCheckModule);
  }
}
console.log(started.length > 0 ? \`started: \${started.join('; ')}\` : 'imported');
process.exit(0);
`;

function createConsumer(workDir, tarball) {
  const consumer = path.join(workDir, 'consumer');
  mkdirSync(consumer, { recursive: true });
  const manifest = {
    name: 'nest-zod-kit-docs-check',
    private: true,
    type: 'module',
    dependencies: consumerDependencies(tarball),
  };
  writeFileSync(path.join(consumer, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(consumer, 'tsconfig.json'), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
  writeFileSync(path.join(consumer, 'run-block.mjs'), RUNNER);
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: consumer,
    timeout: INSTALL_TIMEOUT_MS,
  });
  return consumer;
}

// ---------------------------------------------------------------------------------------------
// Checks

/** tsc diagnostics as `{ file, line, code, text }`; `file` is absolute. */
function diagnostics(consumer, output) {
  const found = [];
  for (const line of output.split('\n')) {
    const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);
    if (match) {
      found.push({
        file: path.resolve(consumer, match[1] ?? ''),
        line: Number(match[2]),
        code: match[4] ?? '',
        text: match[5] ?? '',
      });
    } else if (found.length > 0 && /^\s/.test(line)) {
      found[found.length - 1].text += `\n${line.trim()}`;
    }
  }
  return found;
}

function typeCheck(consumer, origins) {
  const { output } = exec(
    process.execPath,
    [path.join(consumer, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', '.'],
    {
      cwd: consumer,
    },
  );
  const byBlock = new Map();
  const elsewhere = [];
  for (const diagnostic of diagnostics(consumer, output)) {
    const block = origins.get(diagnostic.file);
    if (!block) {
      elsewhere.push(diagnostic);
      continue;
    }
    // A block copied into another doc reports under its own doc (once).
    const key = `${block.doc}:${block.name}`;
    const list = byBlock.get(key) ?? [];
    const text = `${block.doc}:${String(block.line + diagnostic.line)} ${diagnostic.code}: ${diagnostic.text}`;
    if (!list.some((d) => d.text === text)) list.push({ code: diagnostic.code, text });
    byBlock.set(key, list);
  }
  return { byBlock, elsewhere };
}

/** Controller class names that an `@Module({ controllers: [...] })` of the doc lists. */
function listedControllers(doc, files) {
  const names = new Set();
  for (const block of files.values()) {
    if (block.doc !== doc) continue;
    for (const match of block.code.matchAll(/controllers:\s*\[([^\]]*)\]/g)) {
      for (const name of (match[1] ?? '').split(',')) if (name.trim()) names.add(name.trim());
    }
  }
  return [...names];
}

function emitted(consumer, file) {
  const relative = path.relative(path.join(consumer, 'blocks'), file).replace(/\.ts$/, '.js');
  return path.join(consumer, 'out', relative);
}

function runBlock(consumer, file, block, files) {
  const listed = listedControllers(block.doc, files).join(',');
  const { status, output } = exec(process.execPath, ['run-block.mjs', emitted(consumer, file), listed], {
    cwd: consumer,
    timeout: RUN_TIMEOUT_MS,
    env: { NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  if (status !== 0) throw new Error(output || `exited with ${String(status)}`);
  return output.split('\n').at(-1) ?? '';
}

function runTests(consumer, testFiles, allBlocks) {
  if (testFiles.length === 0) return new Map();
  const configBlock = allBlocks.find((block) => block.name === 'vitest.config.ts' && block.marker !== 'skip');
  const config = path.join(consumer, 'vitest.docs.config.ts');
  writeFileSync(config, configBlock ? configBlock.code : FALLBACK_VITEST_CONFIG);
  const results = new Map();
  for (const file of testFiles) {
    const { status, output } = exec(
      process.execPath,
      [
        path.join(consumer, 'node_modules', 'vitest', 'vitest.mjs'),
        'run',
        '--config',
        config,
        '--root',
        path.join(consumer, 'blocks'),
        path.relative(path.join(consumer, 'blocks'), file),
      ],
      { cwd: consumer, timeout: COMMAND_TIMEOUT_MS, env: { NO_COLOR: '1', FORCE_COLOR: '0' } },
    );
    results.set(file, { ok: status === 0, output });
  }
  return results;
}

function indent(text) {
  return text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
}

async function main() {
  const docs = docFiles();
  const allDocs = ['README.md', ...readdirSync(path.join(ROOT, 'docs')).map((file) => `docs/${file}`)].filter((doc) =>
    doc.endsWith('.md'),
  );
  const allBlocks = allDocs.flatMap(extractBlocks);
  const workDir = mkdtempSync(path.join(tmpdir(), 'nest-zod-kit-docs-'));
  let failed = 0;
  let skipped = 0;
  let passed = 0;
  try {
    const tarball = args.tarball ? path.resolve(args.tarball) : packTarball(workDir);
    console.log(`Node.js ${process.version}, tarball ${tarball}\nInstalling into ${workDir} …`);
    const consumer = createConsumer(workDir, tarball);
    const { files, origins } = writeBlocks(path.join(consumer, 'blocks'), docs, allBlocks);
    const { byBlock, elsewhere } = typeCheck(consumer, origins);

    const ours = elsewhere.filter(
      (d) => !d.file.includes(`${path.sep}node_modules${path.sep}`) || d.file.includes('node_modules/nest-zod-kit/'),
    );
    for (const d of ours) {
      failed += 1;
      console.log(`FAIL ${path.relative(consumer, d.file)}:${String(d.line)} ${d.code}: ${d.text}`);
    }
    if (elsewhere.length > ours.length) {
      console.log(`NOTE ${String(elsewhere.length - ours.length)} type error(s) in other packages' .d.ts (ignored)`);
    }

    const testFiles = [];
    for (const block of allBlocks) {
      if (docs.includes(block.doc) && block.marker === 'skip') {
        skipped += 1;
        console.log(`SKIP ${block.doc}:${String(block.line)} ${block.name} (marker)`);
      }
    }
    for (const [file, block] of files) {
      const label = `${block.doc}:${String(block.line)} ${block.name}`;
      const errors = byBlock.get(`${block.doc}:${block.name}`) ?? [];
      if (block.marker === 'expect-error') {
        const others = errors.filter((error) => error.code !== block.expectCode);
        if (errors.length === 0 || others.length > 0) {
          failed += 1;
          const got = errors.map((error) => error.text).join('\n') || 'no type error';
          console.log(`FAIL ${label}: expected only ${block.expectCode ?? ''}\n${indent(got)}`);
        } else {
          passed += 1;
          console.log(`PASS ${label} (fails with ${block.expectCode ?? ''} as expected)`);
        }
        continue;
      }
      if (errors.length > 0) {
        failed += 1;
        console.log(`FAIL ${label}: type errors\n${indent(errors.map((error) => error.text).join('\n'))}`);
        continue;
      }
      if (block.name.endsWith('.test.ts') && block.marker !== 'no-run') {
        testFiles.push(file);
        continue;
      }
      if (block.marker === 'no-run' || block.name === 'vitest.config.ts') {
        passed += 1;
        console.log(`PASS ${label} (type-checked only)`);
        continue;
      }
      try {
        const result = runBlock(consumer, file, block, files);
        passed += 1;
        console.log(`PASS ${label}: ${result}`);
      } catch (error) {
        failed += 1;
        console.log(`FAIL ${label}: run failed\n${indent(error instanceof Error ? error.message : String(error))}`);
      }
    }
    for (const [file, result] of runTests(consumer, testFiles, allBlocks)) {
      const block = files.get(file);
      const label = `${block.doc}:${String(block.line)} ${block.name}`;
      if (result.ok) {
        passed += 1;
        console.log(`PASS ${label} (vitest)`);
      } else {
        failed += 1;
        console.log(`FAIL ${label}: vitest failed\n${indent(result.output)}`);
      }
    }
  } finally {
    if (args.keep) console.log(`Kept ${workDir}`);
    else if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
  }
  console.log(`\n${String(passed)} passed, ${String(failed)} failed, ${String(skipped)} skipped`);
  if (failed > 0) process.exitCode = 1;
}

await main();
