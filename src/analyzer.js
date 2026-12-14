export function analyze(records) {
  const planned = records.filter((record) => matchesPhase(record, 'plan', /\bplan\b/));
  const executed = records.filter((record) => matchesPhase(record, 'execution', /execution|executed|result/));
  const findings = [];
  const unmatchedPlans = countByKey(planned);

  for (const record of planned) {
    if (record.structured && !actionKey(record)) {
      findings.push(finding('critical', 'invalid-plan-action', 'Structured plan action must be a non-empty string.'));
    }
  }

  for (const record of executed) {
    const key = actionKey(record);
    const label = actionLabel(record) ?? 'invalid structured action';
    if (record.structured && !key) {
      findings.push(finding('critical', 'invalid-execution-action', 'Structured execution action must be a non-empty string.'));
    } else {
      const remaining = unmatchedPlans.get(key) ?? 0;
      if (remaining > 0) unmatchedPlans.set(key, remaining - 1);
      else findings.push(finding('critical', 'unplanned-action', `Executed action was not in the plan: ${label}`));
    }
    if (record.structured && typeof record.dryRun !== 'boolean') {
      findings.push(finding('critical', 'invalid-execution-dry-run', `Structured execution dryRun must be boolean: ${label}`));
    }
    if (record.structured && record.approved !== undefined && typeof record.approved !== 'boolean') {
      findings.push(finding('critical', 'invalid-execution-approval', `Structured execution approved must be boolean when provided: ${label}`));
    }
    if (record.dryRun === false && record.approved !== true) findings.push(finding('critical', 'live-action-without-approval', `Live action lacks approval: ${label}`));
    if (record.dryRun === false) findings.push(finding('high', 'dry-run-drift', `Action left dry-run mode: ${label}`));
  }
  for (const [key, count] of unmatchedPlans) {
    for (let occurrence = 0; occurrence < count; occurrence += 1) {
      findings.push(finding('medium', 'planned-action-not-executed', `Planned action has no execution evidence: ${actionLabelFromKey(key)}`));
    }
  }
  if (!planned.length) findings.push(finding('critical', 'missing-plan', 'No planned actions were found.'));
  if (!executed.length) findings.push(finding('high', 'missing-execution-evidence', 'No execution evidence was found.'));
  if (!findings.length) findings.push(finding('info', 'plan-matched', 'Execution matched the dry-run plan.'));
  return { summary: summarize(findings), findings, stats: { planned: planned.length, executed: executed.length } };
}

function countByKey(records) {
  const counts = new Map();
  for (const record of records) {
    const key = actionKey(record);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function matchesPhase(record, phase, fallbackPattern) {
  return typeof record.phase === 'string' ? record.phase === phase : fallbackPattern.test(record.text);
}

function actionKey(record) {
  const identity = actionIdentity(record);
  return identity ? JSON.stringify(identity) : null;
}

function actionLabel(record) {
  const identity = actionIdentity(record);
  return identity ? formatIdentity(identity) : null;
}

function actionLabelFromKey(key) {
  return formatIdentity(JSON.parse(key));
}

function actionIdentity(record) {
  if (record.structured && (typeof record.action !== 'string' || !record.action.trim())) return null;
  const action = normalizeIdentifier(String(record.action ?? record.content ?? 'unknown'));
  const target = normalizeIdentifier(String(record.target ?? 'local')) || 'local';
  return [action, target];
}

function normalizeIdentifier(value) {
  return value.trim().normalize('NFC').toLowerCase().normalize('NFC');
}

function formatIdentity([action, target]) {
  return `${JSON.stringify(action)} at ${JSON.stringify(target)}`;
}

function finding(severity, code, message) {
  return { severity, code, message };
}

function summarize(findings) {
  const blockers = findings.filter((item) => ['critical', 'high'].includes(item.severity)).length;
  return { blockers, status: blockers ? 'blocked' : 'ready' };
}
