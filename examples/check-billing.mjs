import { readFileSync } from 'node:fs';

// Parse the original decimal token so rounding cannot hide fractional cents.
function moneyInCents(key, value, context) {
  if (key !== 'unbilled_amount' && key !== 'total_unbilled') return value;
  if (!Number.isFinite(value) || value <= 0) return null;
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(context.source);
  if (!match) return null;
  const [, whole, fraction = ''] = match;
  const cents = Number(whole + fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

const moneyRule = 'must be a positive decimal number in whole cents within the safe integer range.';

function checkBatch(batch) {
  const { matters, total_unbilled } = batch ?? {};
  if (!Array.isArray(matters) || !matters.length) return ['Batch: matters must be a nonempty array.'];

  const issues = [];
  const firstRow = new Map();
  let sum = 0;
  let complete = true;
  for (const [index, matter] of matters.entries()) {
    const row = index + 1;
    if (!matter || typeof matter !== 'object' || Array.isArray(matter)) {
      issues.push(`Row ${row}: expected a matter object.`);
      complete = false;
      continue;
    }
    const id = typeof matter.matter_id === 'string' ? matter.matter_id.trim() : '';
    if (!id) {
      issues.push(`Row ${row}: matter_id must be a nonblank string.`);
    } else if (firstRow.has(id)) {
      issues.push(`Row ${row}: duplicate matter_id. Compare with row ${firstRow.get(id)}.`);
    } else {
      firstRow.set(id, row);
    }
    if (!Number.isFinite(matter.unbilled_hours) || matter.unbilled_hours <= 0) {
      issues.push(`Row ${row}: unbilled_hours must be a positive number.`);
    }
    if (matter.unbilled_amount == null) {
      issues.push(`Row ${row}: unbilled_amount ${moneyRule}`);
      complete = false;
    } else {
      sum += matter.unbilled_amount;
    }
  }
  if (total_unbilled == null) {
    issues.push(`Batch: total_unbilled ${moneyRule}`);
  } else if (complete && sum !== total_unbilled) {
    issues.push('Batch: total_unbilled does not match the sum of unbilled_amount. Recheck the rows and total.');
  }
  return issues;
}

function main(args) {
  if (args.length !== 1) {
    console.error('Usage: node examples/check-billing.mjs <batch.json | ->');
    return 2;
  }
  let batch;
  try {
    const text = readFileSync(args[0] === '-' ? 0 : args[0], 'utf8');
    batch = JSON.parse(text, moneyInCents);
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON. Check the input syntax.' : 'Cannot read the input. Check the file and permissions.');
    return 2;
  }
  const issues = checkBatch(batch);
  if (issues.length) {
    console.error(issues.join('\n'));
    return 1;
  }
  const count = batch.matters.length;
  console.log(`Billing preflight passed: ${count} ${count === 1 ? 'row' : 'rows'} checked. No records sent.`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
