import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

function run(args, input) {
  const result = spawnSync(process.execPath, ['examples/check-billing.mjs', ...args], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', input,
  });
  assert.ifError(result.error);
  return result;
}

const row = { matter_id: 'matter_99901', unbilled_hours: 1, unbilled_amount: 12.34 };
const check = (matters, total_unbilled) => run(['-'], JSON.stringify({ matters, total_unbilled }));

test('the included batch passes and prints only a count and status', () => {
  const { status, stdout, stderr } = run(['payloads/billing-sync-batch.json']);
  assert.equal(status, 0);
  assert.equal(stdout, 'Billing preflight passed: 2 rows checked. No records sent.\n');
  assert.equal(stderr, '');
});

test('the review example catches a repeat even though the amounts add up', () => {
  const { status, stdout, stderr } = run(['examples/repeated-matter.json']);
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.equal(stderr, 'Row 2: duplicate matter_id. Compare with row 1.\n');
});

test('a repeated entry points to both rows without exposing the record', () => {
  const { status, stdout, stderr } = check([row, row], 24.68);
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.equal(stderr, 'Row 2: duplicate matter_id. Compare with row 1.\n');
});

test('trim IDs, catch changed repeats and report bad IDs and hours together', () => {
  const { status, stderr } = check([
    row,
    { ...row, matter_id: ` ${row.matter_id} `, unbilled_hours: 2 },
    { ...row, matter_id: ' ', unbilled_hours: 0 },
    { ...row, matter_id: undefined, unbilled_hours: '1' },
  ], 49.36);
  assert.equal(status, 1);
  assert.match(stderr, /Row 2: duplicate matter_id.*row 1/);
  for (const n of [3, 4]) {
    assert.match(stderr, new RegExp(`Row ${n}: matter_id`));
    assert.match(stderr, new RegExp(`Row ${n}: unbilled_hours`));
  }
  assert.doesNotMatch(stderr, /matter_99901/);
});

test('rejects missing, nonnumeric, nonpositive and fractional-cent amounts by row', () => {
  const values = [undefined, null, true, '12.34', 0, -1, 12.345];
  const matters = values.map((unbilled_amount, i) => ({ ...row, matter_id: `matter_9990${i}`, unbilled_amount }));
  const { status, stdout, stderr } = check(matters, 12.34);
  assert.equal(status, 1);
  assert.equal(stdout, '');
  matters.forEach((_, i) => assert.match(stderr, new RegExp(`Row ${i + 1}: unbilled_amount`)));
  assert.doesNotMatch(stderr, /12\.34|total_unbilled/);
});

test('sums decimal amounts exactly and flags a one-cent discrepancy', () => {
  const matters = [
    { ...row, unbilled_amount: 0.1 },
    { ...row, matter_id: 'matter_99902', unbilled_amount: 0.2 },
  ];
  assert.equal(check(matters, 0.3).status, 0);
  const { status, stderr } = check(matters, 0.31);
  assert.equal(status, 1);
  assert.equal(stderr, 'Batch: total_unbilled does not match the sum of unbilled_amount. Recheck the rows and total.\n');
});

test('requires a valid total even if every row passes', () => {
  for (const total of [undefined, '12.34', 12.341, 0]) {
    const { status, stderr } = check([row], total);
    assert.equal(status, 1);
    assert.match(stderr, /total_unbilled must be/);
  }
});

test('rejects absent or empty batches and identifies malformed rows', () => {
  for (const input of [null, {}, { matters: [] }, { matters: 'invalid' }]) {
    const { status, stderr } = run(['-'], JSON.stringify(input));
    assert.equal(status, 1);
    assert.match(stderr, /^Batch: matters must be a nonempty array/);
  }
  const { status, stderr } = check([null, [], row], 12.34);
  assert.equal(status, 1);
  assert.equal(stderr, 'Row 1: expected a matter object.\nRow 2: expected a matter object.\n');
});

test('input failures do not echo paths, parser excerpts or stack traces', () => {
  for (const result of [run([]), run(['missing-example.json']), run(['-'], '{private-marker')]) {
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^(Usage:|Cannot read|Invalid JSON)/);
    assert.doesNotMatch(result.stderr, /missing-example|private-marker|\n\s+at /);
  }
});
