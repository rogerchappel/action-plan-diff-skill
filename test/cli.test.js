import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

test('prints usage help', () => {
  const output = execFileSync('node', ['src/cli.js', '--help'], { encoding: 'utf8' });
  assert.match(output, /Usage:\n  action-plan-diff-skill/);
  assert.match(output, /--format <markdown\|json\|sarif>/);
  assert.match(output, /--json/);
  assert.match(output, /--output report/);
  assert.match(output, /--version/);
});

test('prints package version', () => {
  const output = execFileSync('node', ['src/cli.js', '--version'], { encoding: 'utf8' });
  assert.equal(output.trim(), pkg.version);
});

test('requires help and version to be standalone terminal modes', () => {
  for (const args of [
    ['--help', 'fixtures/sample.jsonl'],
    ['fixtures/sample.jsonl', '--help'],
    ['--version', '--json'],
    ['--output', '.tmp-terminal-side-effect.md', '--help'],
    ['--help', '--version']
  ]) {
    const result = runCli(args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Error: --(?:help|version) must be used alone\n$/);
  }
  assert.equal(spawnSync('node', ['-e', "process.exit(require('fs').existsSync('.tmp-terminal-side-effect.md') ? 1 : 0)"]).status, 0);
});

function runCli(args) {
  return spawnSync('node', ['src/cli.js', ...args], { encoding: 'utf8' });
}

test('emits SARIF rule metadata and exact finding details from CLI input', () => {
  const input = `.tmp-cli-sarif-details-${process.pid}.jsonl`;
  try {
    execFileSync('node', ['-e', `require('node:fs').writeFileSync('${input}', ${JSON.stringify('{"phase":"execution","action":"deploy","target":"production","dryRun":false}\n')})`]);
    const result = runCli([input, '--format', 'sarif']);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, '');
    const report = JSON.parse(result.stdout);
    assert.equal(report.$schema, 'https://json.schemastore.org/sarif-2.1.0.json');
    assert.equal(report.runs.length, 1);
    const run = report.runs[0];
    assert.equal(run.tool.driver.name, 'action-plan-diff-skill');
    const resultFinding = run.results.find((finding) => finding.ruleId === 'live-action-without-approval');
    assert.deepEqual(resultFinding, {
      ruleId: 'live-action-without-approval',
      level: 'error',
      message: { text: 'Live action lacks approval: "deploy" at "production"' }
    });
    assert.ok(run.tool.driver.rules.some((rule) => rule.id === resultFinding.ruleId && rule.shortDescription.text));
  } finally {
    execFileSync('node', ['-e', `require('node:fs').rmSync('${input}', { force: true })`]);
  }
});

test('supports documented output formats and the json alias', () => {
  for (const args of [
    ['fixtures/sample.jsonl', '--format', 'markdown'],
    ['fixtures/sample.jsonl', '--format', 'json'],
    ['fixtures/sample.jsonl', '--format', 'sarif'],
    ['fixtures/sample.jsonl', '--json']
  ]) {
    const result = runCli(args);
    assert.notEqual(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    if (args.includes('sarif')) assert.equal(JSON.parse(result.stdout).version, '2.1.0');
    else assert.match(result.stdout, /(?:Status: blocked|"status": "blocked")/);
  }
});

test('writes fixture-backed SARIF 2.1.0 to a file and exits nonzero for blocked findings', () => {
  const output = `.tmp-cli-sarif-${process.pid}.sarif`;
  try {
    const result = runCli(['fixtures/sample.jsonl', '--format', 'sarif', '--output', output]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');

    const report = JSON.parse(execFileSync('node', ['-e', `process.stdout.write(require('fs').readFileSync('${output}', 'utf8'))`], { encoding: 'utf8' }));
    assert.equal(report.version, '2.1.0');
    assert.equal(report.$schema, 'https://json.schemastore.org/sarif-2.1.0.json');
    assert.equal(report.runs.length, 1);
    assert.equal(report.runs[0].tool.driver.name, 'action-plan-diff-skill');
    assert.ok(report.runs[0].results.length > 0);
    assert.ok(report.runs[0].results.every((finding) => finding.ruleId && finding.message.text));
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${output}', { force: true })`]);
  }
});

test('exits zero for a ready audit report', () => {
  const result = runCli(['fixtures/ready.jsonl', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(JSON.parse(result.stdout).summary.status, 'ready');
});

test('reports duplicate JSONL identities with occurrence-aware cardinality', () => {
  const input = `.tmp-cli-duplicate-cardinality-${process.pid}.jsonl`;
  try {
    const jsonl = [
      { phase: 'plan', action: 'send', target: 'slack', dryRun: true },
      { phase: 'plan', action: ' SEND ', target: ' SLACK ', dryRun: true },
      { phase: 'execution', action: 'send', target: 'slack', dryRun: true }
    ].map(JSON.stringify).join('\n');
    execFileSync('node', ['-e', `require('fs').writeFileSync('${input}', ${JSON.stringify(jsonl)})`]);

    const result = runCli([input, '--json']);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.stats, { planned: 2, executed: 1 });
    assert.equal(report.findings.filter((finding) => finding.code === 'planned-action-not-executed').length, 1);
    assert.ok(!report.findings.some((finding) => finding.code === 'plan-matched'));
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${input}', { force: true })`]);
  }
});

test('reports delimiter-containing JSONL identities without cross-matching', () => {
  const input = `.tmp-cli-delimiter-identity-${process.pid}.jsonl`;
  try {
    const jsonl = [
      { phase: 'plan', action: 'notify@team', target: 'slack', dryRun: true },
      { phase: 'plan', action: 'notify@team', target: 'slack', dryRun: true },
      { phase: 'execution', action: 'notify@team', target: 'slack', dryRun: true },
      { phase: 'execution', action: 'notify', target: 'team@slack', dryRun: true }
    ].map(JSON.stringify).join('\n');
    execFileSync('node', ['-e', `require('fs').writeFileSync('${input}', ${JSON.stringify(jsonl)})`]);

    const result = runCli([input, '--json']);
    assert.notEqual(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.stats, { planned: 2, executed: 2 });
    assert.match(report.findings.find((finding) => finding.code === 'unplanned-action').message, /"notify" at "team@slack"/);
    assert.match(report.findings.find((finding) => finding.code === 'planned-action-not-executed').message, /"notify@team" at "slack"/);
    assert.ok(!report.findings.some((finding) => finding.code === 'plan-matched'));
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${input}', { force: true })`]);
  }
});

test('rejects conflicting output format selectors regardless of ordering or output file', () => {
  const output = `.tmp-cli-conflicting-format-${process.pid}.md`;
  for (const args of [
    ['fixtures/sample.jsonl', '--json', '--format', 'markdown'],
    ['--format', 'markdown', '--json', 'fixtures/sample.jsonl'],
    ['fixtures/sample.jsonl', '--output', output, '--format', 'markdown', '--json']
  ]) {
    const result = runCli(args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Error: Conflicting output formats: markdown and json\n$/);
  }
  assert.equal(spawnSync('node', ['-e', `process.exit(require('fs').existsSync('${output}') ? 1 : 0)`]).status, 0);
});

test('produces the same audit for BOM-prefixed and BOM-free JSONL', () => {
  const withBomInput = `.tmp-cli-bom-${process.pid}.jsonl`;
  const withoutBomInput = `.tmp-cli-no-bom-${process.pid}.jsonl`;
  try {
    const jsonl = '{"phase":"plan","action":"inspect","dryRun":true}\n{"phase":"execution","action":"inspect","dryRun":true}\n';
    execFileSync('node', ['-e', `const fs = require('fs'); fs.writeFileSync('${withBomInput}', '\\uFEFF' + ${JSON.stringify(jsonl)}); fs.writeFileSync('${withoutBomInput}', ${JSON.stringify(jsonl)})`]);

    const withBom = runCli([withBomInput, '--json']);
    const withoutBom = runCli([withoutBomInput, '--json']);
    assert.equal(withBom.status, 0, withBom.stderr);
    assert.equal(withBom.stderr, '');
    assert.deepEqual(JSON.parse(withBom.stdout), JSON.parse(withoutBom.stdout));
  } finally {
    execFileSync('node', ['-e', `const fs = require('fs'); fs.rmSync('${withBomInput}', { force: true }); fs.rmSync('${withoutBomInput}', { force: true })`]);
  }
});

test('rejects malformed BOM-prefixed JSON on physical line 1', () => {
  const input = `.tmp-cli-bom-malformed-${process.pid}.jsonl`;
  try {
    execFileSync('node', ['-e', `require('fs').writeFileSync('${input}', '\\uFEFF{"phase":"execution"\\r\\n')`]);
    const result = runCli([input, '--json']);

    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Error: Input line 1 contains malformed JSON\n$/);
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${input}', { force: true })`]);
  }
});

test('rejects options with missing values', () => {
  for (const args of [
    ['fixtures/sample.jsonl', '--format'],
    ['fixtures/sample.jsonl', '--output']
  ]) {
    const result = runCli(args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /requires a value/);
    assert.equal(result.stdout, '');
  }
});

test('rejects unsupported formats, unknown flags, and extra positional arguments', () => {
  const cases = [
    { args: ['fixtures/sample.jsonl', '--format', 'yaml'], error: /Unsupported format "yaml"/ },
    { args: ['fixtures/sample.jsonl', '--bogus', 'value'], error: /Unknown option "--bogus"/ },
    { args: ['fixtures/sample.jsonl', 'extra.txt'], error: /Unexpected argument "extra.txt"/ }
  ];

  for (const { args, error } of cases) {
    const result = runCli(args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
    assert.equal(result.stdout, '');
  }
});

test('writes a report to the requested output file', () => {
  const output = `.tmp-cli-output-${process.pid}.md`;
  try {
    const result = runCli(['fixtures/sample.jsonl', '--output', output]);
    assert.notEqual(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(execFileSync('node', ['-e', `process.stdout.write(require('fs').readFileSync('${output}', 'utf8'))`], { encoding: 'utf8' }), /Status: blocked/);
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${output}', { force: true })`]);
  }
});

test('reports malformed structured execution state as blocking JSON', () => {
  const input = `.tmp-cli-input-${process.pid}.jsonl`;
  try {
    execFileSync('node', ['-e', `require('fs').writeFileSync('${input}', '{"phase":"plan","action":"inspect","dryRun":true}\\n{"phase":"execution","action":"inspect","dryRun":"true"}\\n')`]);
    const result = runCli([input, '--json']);
    assert.notEqual(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).summary.status, 'blocked');
    assert.match(result.stdout, /invalid-execution-dry-run/);
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${input}', { force: true })`]);
  }
});

test('rejects malformed JSON-looking input with a concise line diagnostic', () => {
  const input = `.tmp-cli-malformed-${process.pid}.jsonl`;
  try {
    execFileSync('node', ['-e', `require('fs').writeFileSync('${input}', 'Plan: inspect\\n  {"phase":"execution","action":"inspect"\\n')`]);
    const result = runCli([input, '--json']);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Error: Input line 2 contains malformed JSON\n$/);
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${input}', { force: true })`]);
  }
});

test('reports the physical CRLF line for malformed input after blank records', () => {
  const input = `.tmp-cli-malformed-blank-lines-${process.pid}.jsonl`;
  try {
    execFileSync('node', ['-e', `require('fs').writeFileSync('${input}', '\\r\\nPlan: inspect\\r\\n  \\r\\n{"phase":"execution"\\r\\n')`]);
    const result = runCli([input, '--json']);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Error: Input line 4 contains malformed JSON\n$/);
  } finally {
    execFileSync('node', ['-e', `require('fs').rmSync('${input}', { force: true })`]);
  }
});

test('does not leave Markdown or SARIF artifacts when input processing fails', () => {
  const input = `.tmp-cli-output-failure-${process.pid}.jsonl`;
  const outputs = [[`${input}.md`, 'markdown'], [`${input}.sarif`, 'sarif']];
  try {
    require('node:fs').writeFileSync(input, '{malformed json\n');
    for (const [output, format] of outputs) {
      const result = runCli([input, '--format', format, '--output', output]);
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^Error: Input line 1 contains malformed JSON\n$/);
      assert.equal(require('node:fs').existsSync(output), false, `unexpected artifact at ${output}`);
    }
  } finally {
    require('node:fs').rmSync(input, { force: true });
    for (const [output] of outputs) require('node:fs').rmSync(output, { force: true });
  }
});
