import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const text = (relative) => readFileSync(path.join(ROOT, relative), 'utf8');
const workflow = (name) => JSON.parse(text(`workflows/${name}.json`));
const note = (graph, name) => {
  const node = graph.nodes.find((item) => item.name === name);
  assert.equal(node?.type, 'n8n-nodes-base.stickyNote', `${name} must remain a sticky note`);
  return node.parameters.content;
};

function honestQueueWarning(content, consequence) {
  return /not|no|does not|without/i.test(content) &&
    /queue|review/i.test(content) &&
    consequence.test(content) &&
    /do not|not safe|not deployment-ready/i.test(content);
}

test('the historical intake notes refuse the decorative CRM gate, and the source remains a separate graph', () => {
  const graph = workflow('client-intake-pipeline');
  const overview = note(graph, 'Sticky Note — Overview');
  const review = note(graph, 'Sticky Note — Human Review');
  assert.match(overview, /INSPECTION ONLY/);
  assert.ok(honestQueueWarning(review, /CRM|Lawmatics/i));
  assert.match(review, /no consumer/i);
  assert.match(review, /without checking an approved decision/i);
  assert.ok(!honestQueueWarning('Queue for review; CRM requires approval before any write.', /CRM/i),
    'an old affirmative claim without a warning must not pass the disclosure helper');
});

test('the approval templates say what was tested and what approval does not cover', () => {
  for (const name of ['missed-call-recovery', 'case-routing', 'billing-sync']) {
    assert.match(note(workflow(name), 'Sticky Note — Overview'), /local stand-ins.*not against live accounts/s, name);
  }
  const call = workflow('missed-call-recovery');
  assert.match(note(call, 'Sticky Note — Human Review'), /Only Approve leads to Send SMS/);
  assert.match(note(call, 'Sticky Note — Edge Cases'), /Approval is not consent/);
  const billing = workflow('billing-sync');
  assert.match(note(billing, 'Sticky Note — Conflicts'), /appears more than once goes to manual review/);
  assert.match(note(billing, 'Sticky Note — Transformation'), /does not check Clio for entries posted on an earlier day/);
});

test('the companion guides stage and STOP before separate conceptual approval-triggered delivery', () => {
  for (const [file, prefix] of [
    ['docs/make-equivalent.md', 'Scenario'],
    ['docs/zapier-equivalent.md', 'Zap'],
  ]) {
    const guide = text(file);
    assert.match(guide, /no (Make scenario|Zap) has been built or tested here/i);
    assert.equal((guide.match(new RegExp(`${prefix} A \\(proposed staging\\)|${prefix} 1 \\(proposed staging\\)`, 'g')) ?? []).length, 3,
      `${file} must mark three staging flows as proposed`);
    assert.ok((guide.match(/→ STOP/g) ?? []).length >= 3, `${file} must stop intake, SMS, and assignment staging`);
    assert.ok((guide.match(/SEPARATE approved-/g) ?? []).length >= 3, `${file} must show a separately triggered path for each action`);
    assert.doesNotMatch(guide, /← MANDATORY GATE/);
  }
});

test('the public architecture and contribution guidance do not present historical files as production-gated', () => {
  const architecture = text('docs/architecture.md');
  const contributing = text('CONTRIBUTING.md');
  assert.match(architecture, /not an integrated, tested, or deployment-ready system/i);
  assert.match(architecture, /no approval consumer/i);
  assert.match(architecture, /three templates stop at a review form/i);
  assert.match(architecture, /not tested against live accounts/i);
  assert.match(contributing, /not production-ready templates/i);
  assert.match(contributing.replace(/\*\*/g, ''), /client-intake graph does not enforce human approval/i);
  assert.doesNotMatch(architecture, /Every decision-making workflow includes a mandatory human review gate/);
  assert.doesNotMatch(contributing, /provides production-quality n8n workflow templates/);
});

test('all prominent HTTP 400 statements identify an unpublished prior observation, not reverified release evidence', () => {
  const readme = text('README.md');
  const historical = workflow('client-intake-pipeline');
  const overview = note(historical, 'Sticky Note — Overview');
  const validation = note(historical, 'Sticky Note — Validation');
  for (const [label, statement] of [
    ['README', readme],
    ['intake overview', overview],
    ['intake validation', validation],
  ]) {
    assert.match(statement, /unpublished prior local diagnostic/i, `${label}: 400 must be labeled as an unpublished prior observation`);
    assert.match(statement, /observed[^.]*HTTP 400|HTTP 400[^.]*observed/i, `${label}: 400 is an observation, not a new measured claim`);
    assert.match(statement, /public attachments do not independently reproduce/i, `${label}: no raw negative-control capture is included`);
  }
});
