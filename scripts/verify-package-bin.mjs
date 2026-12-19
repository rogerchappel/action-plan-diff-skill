import { execFileSync, spawnSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const bins = Object.entries(pkg.bin ?? {});

if (bins.length === 0) {
  throw new Error('package.json does not declare any CLI bin entries');
}

const missing = [];
for (const [name, target] of bins) {
  try {
    const binUrl = new URL(`../${target}`, import.meta.url);
    await access(binUrl);
    const { stdout } = await execFileAsync('node', [fileURLToPath(binUrl), '--version']);
    if (stdout.trim() !== pkg.version) {
      throw new Error(`${name} --version returned ${JSON.stringify(stdout.trim())}, expected ${pkg.version}`);
    }
  } catch {
    missing.push(`${name} -> ${target}`);
  }
}

if (missing.length > 0) {
  throw new Error(`package bin target(s) missing: ${missing.join(', ')}`);
}

console.log(`Verified ${bins.length} package bin target(s) and version command(s).`);

for (const entry of ['README.md', 'LICENSE', 'SECURITY.md', 'CHANGELOG.md', 'CONTRIBUTING.md']) {
  if (!pkg.files?.includes(entry)) {
    throw new Error(`package files allowlist is missing ${entry}`);
  }

  await access(new URL(`../${entry}`, import.meta.url));
}

console.log('Verified package support documents.');

// This deterministic check inspects the files allowlist without invoking npm pack
// or contacting a package registry. The installed-tarball smoke remains below.
const expectedPackedFiles = [
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'README.md',
  'SECURITY.md',
  'SKILL.md',
  'docs/ORCHESTRATION.md',
  'docs/PRD.md',
  'docs/RELEASE_CANDIDATE.md',
  'docs/TASKS.md',
  'docs/release-checklist.md',
  'fixtures/ready.jsonl',
  'fixtures/sample.jsonl',
  'package.json',
  'scripts/build-check.js',
  'scripts/check-syntax.mjs',
  'scripts/smoke-cli.mjs',
  'scripts/validate-release-readiness.mjs',
  'scripts/validate.sh',
  'scripts/verify-package-bin.mjs',
  'src/analyzer.js',
  'src/cli.js',
  'src/index.js',
  'src/parser.js',
  'src/report.js',
  'test/analyzer.test.js',
  'test/check-syntax.test.js',
  'test/cli.test.js',
  'test/parser.test.js',
  'test/report.test.js'
];

const { readdir } = await import('node:fs/promises');
const sourceFiles = new Set();
async function collectFiles(path) {
  for (const entry of await readdir(new URL(`../${path}`, import.meta.url), { withFileTypes: true })) {
    const relativePath = `${path}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectFiles(relativePath);
    } else if (entry.isFile()) {
      sourceFiles.add(relativePath);
    }
  }
}
for (const entry of pkg.files ?? []) {
  try {
    const url = new URL(`../${entry}`, import.meta.url);
    const { stat } = await import('node:fs/promises');
    if ((await stat(url)).isDirectory()) await collectFiles(entry);
    else sourceFiles.add(entry);
  } catch {
    // Missing allowlist entries are reported in the same comparison below.
  }
}
sourceFiles.add('package.json');
const publishedFiles = sourceFiles;
const missingPackedFiles = expectedPackedFiles.filter((file) => !publishedFiles.has(file));
const unexpectedPackedFiles = [...publishedFiles].filter((file) => !expectedPackedFiles.includes(file));

if (missingPackedFiles.length > 0 || unexpectedPackedFiles.length > 0) {
  const details = [
    ...(missingPackedFiles.length > 0 ? [`missing: ${missingPackedFiles.join(', ')}`] : []),
    ...(unexpectedPackedFiles.length > 0 ? [`unexpected: ${unexpectedPackedFiles.sort().join(', ')}`] : [])
  ];
  throw new Error(`package dry-run contents do not match expected files (${details.join('; ')})`);
}

console.log(`Verified exact local package allowlist contents (${publishedFiles.size} file(s); no npm/registry access).`);

if (process.argv.includes('--offline')) {
  console.log('Offline package check complete; installed-tarball smoke was not run.');
  process.exit(0);
}

const consumerDir = await mkdtemp(join(tmpdir(), 'action-plan-diff-package-smoke-'));

try {
  const packOutput = execFileSync('npm', ['pack', '--json', '--pack-destination', consumerDir], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const [packedArtifact] = JSON.parse(packOutput);
  const tarball = join(consumerDir, packedArtifact.filename);
  const packedFiles = new Set(packedArtifact.files.map((file) => file.path));
  const packageTargets = [
    ...Object.values(pkg.bin ?? {}),
    ...(pkg.exports && typeof pkg.exports === 'object' ? Object.values(pkg.exports) : [pkg.exports]),
    ...(pkg.main ? [pkg.main] : [])
  ].filter(Boolean).map((target) => target.replace(/^\.\//, ''));
  const missingPackageTargets = [...new Set(packageTargets)].filter((target) => !packedFiles.has(target));
  if (missingPackageTargets.length > 0) {
    throw new Error(`packed artifact missing declared package target(s): ${missingPackageTargets.join(', ')}`);
  }

  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], {
    cwd: consumerDir,
    stdio: 'inherit'
  });

  const fixture = [
    JSON.stringify({ phase: 'plan', action: 'send summary', target: 'slack', approval: 'required', dryRun: true }),
    JSON.stringify({ phase: 'execution', action: 'send summary', target: 'slack', approved: true, dryRun: false })
  ].join('\n');
  const librarySmoke = [
    "import { runAudit } from 'action-plan-diff-skill';",
    `const report = runAudit(${JSON.stringify(fixture)}, { format: 'markdown' });`,
    "if (typeof report !== 'string' || !report.includes('send summary')) throw new Error('runAudit returned an invalid report');"
  ].join('\n');

  execFileSync('node', ['--input-type=module', '--eval', librarySmoke], {
    cwd: consumerDir,
    stdio: 'inherit'
  });

  const installedBin = join(consumerDir, 'node_modules', '.bin', 'action-plan-diff-skill');
  const installedVersion = execFileSync(installedBin, ['--version'], {
    cwd: consumerDir,
    encoding: 'utf8'
  }).trim();
  if (installedVersion !== pkg.version) {
    throw new Error(`installed CLI --version returned ${JSON.stringify(installedVersion)}, expected ${pkg.version}`);
  }
  const installedHelp = execFileSync(installedBin, ['--help'], {
    cwd: consumerDir,
    encoding: 'utf8'
  });
  if (!installedHelp.includes('Usage:') || !installedHelp.includes('--help')) {
    throw new Error('installed CLI --help did not display expected usage');
  }

  const invalidIdentityFixture = join(consumerDir, 'missing-action.jsonl');
  await writeFile(invalidIdentityFixture, [
    JSON.stringify({ phase: 'plan', dryRun: true }),
    JSON.stringify({ phase: 'execution', dryRun: true })
  ].join('\n'));
  const invalidIdentityResult = spawnSync(installedBin, [invalidIdentityFixture, '--json'], {
    cwd: consumerDir,
    encoding: 'utf8'
  });
  if (invalidIdentityResult.status === 0 || invalidIdentityResult.stderr !== '') {
    throw new Error('installed CLI did not return a clean nonzero blocker exit');
  }
  const invalidIdentityReport = JSON.parse(invalidIdentityResult.stdout);
  const invalidIdentityCodes = new Set(invalidIdentityReport.findings.map((finding) => finding.code));
  if (invalidIdentityReport.summary.status !== 'blocked'
    || !invalidIdentityCodes.has('invalid-plan-action')
    || !invalidIdentityCodes.has('invalid-execution-action')
    || invalidIdentityCodes.has('plan-matched')) {
    throw new Error('installed CLI did not block missing structured action identities');
  }

  console.log('Verified installed tarball library import, audit output, CLI, and identity diagnostics.');
} finally {
  await rm(consumerDir, { recursive: true, force: true });
}
