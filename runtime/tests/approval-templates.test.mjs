// Offline checks for the approval step in three template workflows.
// The same files run in a real n8n in approval-templates.e2e.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = (relative) => JSON.parse(readFileSync(new URL(`../../${relative}`, import.meta.url), 'utf8'));

const TEMPLATES = {
  'missed-call-recovery': {
    wait: 'Wait — SMS Decision',
    gate: 'IF SMS Approved',
    actions: ['Send SMS Follow-up — OpenPhone'],
    refused: 'Log — SMS Not Sent',
  },
  'case-routing': {
    wait: 'Wait — Assignment Decision',
    gate: 'IF Assignment Approved',
    actions: ['Assign — PI (J. Greenfield)', 'Assign — DUI (S. Park)', 'Assign — Criminal (M. Torres)', 'Assign — Other (A. Chen)'],
    refused: 'Audit Log — Not Assigned',
  },
  'billing-sync': {
    wait: 'Wait — Billing Decision',
    gate: 'IF Billing Approved',
    actions: ['Create Billing Entries — Clio'],
    refused: 'Audit Log — Not Posted',
  },
};

const nodeNamed = (graph, name) => {
  const node = graph.nodes.find((item) => item.name === name);
  assert.ok(node, `${name} must exist`);
  return node;
};

/** Every node reachable from `starts`; `blocked` edges are [node, output] pairs. */
function reachable(graph, starts, blocked = []) {
  const seen = new Set();
  const queue = [...starts];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    (graph.connections[name]?.main ?? []).forEach((edges, output) => {
      if (blocked.some(([from, index]) => from === name && index === output)) return;
      queue.push(...(edges ?? []).map((edge) => edge.node));
    });
  }
  return seen;
}

const targets = (graph, name, output) => (graph.connections[name]?.main?.[output] ?? []).map((edge) => edge.node);
const triggers = (graph) => graph.nodes.filter((node) => /webhook$|scheduleTrigger$/i.test(node.type) && node.type !== 'n8n-nodes-base.respondToWebhook').map((node) => node.name);

function runCode(graph, name, input, others = {}) {
  const run = new Function('$input', '$', nodeNamed(graph, name).parameters.jsCode);
  const items = (json) => ({ first: () => ({ json }) });
  return run(items(input), (other) => items(others[other]))[0].json;
}

const aiReply = (content) => ({ choices: [{ message: { content: JSON.stringify(content) } }] });

for (const [name, { wait, gate, actions, refused }] of Object.entries(TEMPLATES)) {
  const graph = load(`workflows/${name}.json`);

  test(`${name}: no action is reachable without the approved output`, () => {
    const starts = triggers(graph);
    assert.equal(starts.length, 1);
    const all = reachable(graph, starts);
    const withoutApproval = reachable(graph, starts, [[gate, 0]]);
    for (const action of actions) {
      assert.ok(all.has(action), `${action} must be reachable after approval`);
      assert.ok(!withoutApproval.has(action), `${action} must not be reachable without approval`);
    }
    assert.ok(withoutApproval.has(refused), 'a refusal must be logged');
  });

  test(`${name}: the gate reads the reviewer form directly`, () => {
    const feeders = Object.keys(graph.connections).filter((from) =>
      (graph.connections[from].main ?? []).some((edges) => (edges ?? []).some((edge) => edge.node === gate)));
    assert.deepEqual(feeders, [wait]);
    const { type, parameters } = nodeNamed(graph, wait);
    assert.equal(type, 'n8n-nodes-base.wait');
    assert.equal(parameters.resume, 'form');
    assert.equal(parameters.incomingAuthentication, 'basicAuth', 'the form must ask for a login');
    assert.equal(parameters.limitWaitTime, true, 'a request nobody answers must close');
    const [decision, reviewer] = parameters.formFields.values;
    assert.equal(decision.fieldLabel, 'Decision');
    assert.deepEqual(decision.fieldOptions.values.map((item) => item.option), ['Approve', 'Reject']);
    assert.ok(decision.requiredField && reviewer.requiredField);
  });

  test(`${name}: only an exact Approve passes the gate`, () => {
    const [condition, ...rest] = nodeNamed(graph, gate).parameters.conditions.conditions;
    assert.equal(rest.length, 0);
    assert.deepEqual([condition.rightValue, condition.operator.operation], [true, 'equals']);
    const [, expression] = /^=\{\{(.*)\}\}$/.exec(condition.leftValue);
    const decide = new Function('$json', `return ${expression}`);
    assert.equal(decide({ Decision: 'Approve' }), true);
    for (const answer of [{ Decision: 'Reject' }, { Decision: 'approve' }, { Decision: ['Approve'] }, { Decision: '' }, {}, { data: 'ok' }]) {
      assert.equal(decide(answer), false, JSON.stringify(answer));
    }
  });

  test(`${name}: one approval makes one attempt and a failure is logged`, () => {
    for (const action of actions) {
      const node = nodeNamed(graph, action);
      assert.equal(node.retryOnFail, false, `${action} must not repeat by itself`);
      assert.equal(node.onError, 'continueErrorOutput');
      assert.deepEqual(targets(graph, action, 1), [refused]);
    }
  });

  test(`${name}: nodes after an HTTP call read the case from its source node`, () => {
    const passThrough = /\.(if|switch|respondToWebhook)$/;
    const sources = (target, seen = new Set()) => graph.nodes
      .filter((node) => !seen.has(node.name) && (graph.connections[node.name]?.main ?? []).some((edges) => (edges ?? []).some((edge) => edge.node === target)))
      .flatMap((node) => (passThrough.test(node.type) ? sources(node.name, new Set([...seen, node.name])) : [node]));
    const afterCall = graph.nodes.filter((node) => /\.(httpRequest|respondToWebhook)$/.test(node.type)
      && sources(node.name).some((source) => /\.(httpRequest|wait)$/.test(source.type)));
    assert.ok(afterCall.length > actions.length);
    for (const node of afterCall) {
      assert.doesNotMatch(JSON.stringify(node.parameters), /\$json\b/, `${node.name} would read the previous HTTP response`);
    }
  });

  test(`${name}: no expression reads a field name that n8n blocks`, () => {
    for (const node of graph.nodes.filter((item) => !/\.(code|stickyNote)$/.test(item.type))) {
      assert.doesNotMatch(JSON.stringify(node.parameters), /\.(caller|callee|arguments|constructor|prototype)\b/, node.name);
    }
  });
}

test('missed-call-recovery: reads the webhook body and drafts the exact text to approve', () => {
  const graph = load('workflows/missed-call-recovery.json');
  const caller = runCode(graph, 'Extract Caller Info', { headers: {}, body: load('payloads/missed-call-webhook.json') });
  assert.equal(caller.skip, false);
  assert.equal(caller.contact.phone, '+15555559876');
  const draft = runCode(graph, 'Parse AI Response', aiReply({ intent: 'new_client', suggested_response: 'Call us <b>back</b> & ask' }), { 'Extract Caller Info': caller });
  assert.equal(draft.sms_message, 'Call us <b>back</b> & ask');
  assert.match(draft.review_summary, /\+15555559876/);
  assert.match(draft.review_summary, /Call us &lt;b&gt;back&lt;\/b&gt; &amp; ask/, 'the reviewer must see the literal text');
});

test('missed-call-recovery: the text on the form is the text that is sent', () => {
  const graph = load('workflows/missed-call-recovery.json');
  const caller = runCode(graph, 'Extract Caller Info', { body: load('payloads/missed-call-webhook.json') });
  const draft = runCode(graph, 'Parse AI Response', aiReply({ intent: 'new_client', suggested_response: ' Hello\n\n  there ' }), { 'Extract Caller Info': caller });
  assert.equal(draft.sms_message, 'Hello there', 'a web page would hide line breaks and repeated spaces');
  assert.ok(draft.review_summary.endsWith('Hello there'));
});

test('missed-call-recovery: the caller is not kept waiting for the reviewer', () => {
  const graph = load('workflows/missed-call-recovery.json');
  assert.equal(nodeNamed(graph, 'Webhook — OpenPhone Missed Call').parameters.responseMode, 'onReceived');
});

test('case-routing: the reviewer approves the attorney who will be assigned', () => {
  const graph = load('workflows/case-routing.json');
  const details = runCode(graph, 'Extract Case Details', { body: { case_id: 'matter_10003', client: 'Chen, David', description: '<img src=x>' } });
  assert.equal(details.valid, true);
  const parse = (reply) => runCode(graph, 'Parse Classification', aiReply(reply), { 'Extract Case Details': details });
  const dui = parse({ case_type: 'dui_defense', recommended_attorney: 'Someone Else' });
  assert.deepEqual([dui.route_key, dui.assigned_attorney], ['dui_defense', 'S. Park']);
  assert.match(dui.review_summary, /S\. Park/);
  assert.match(dui.review_summary, /&lt;img src=x&gt;/);
  for (const odd of ['toString', 'family_law', undefined]) {
    const other = parse({ case_type: odd });
    assert.deepEqual([other.route_key, other.assigned_attorney], ['other', 'A. Chen'], String(odd));
  }
});

test('case-routing: a case ID that could carry a link or markup is refused', () => {
  const graph = load('workflows/case-routing.json');
  const check = (case_id) => runCode(graph, 'Extract Case Details', { body: { case_id, client: 'Chen, David', description: 'Fictional' } });
  for (const good of ['matter_10003', 'A-17', 42]) assert.equal(check(good).valid, true, String(good));
  for (const bad of ['x <https://evil.example|Review here>', 'https://evil.example', 'a b', '../1', 'a'.repeat(65), { id: 1 }]) {
    assert.equal(check(bad).valid, false, JSON.stringify(bad));
  }
});

test('case-routing: an assignment is logged before the notice goes out', () => {
  const graph = load('workflows/case-routing.json');
  for (const action of TEMPLATES['case-routing'].actions) assert.deepEqual(targets(graph, action, 0), ['Audit Log — Airtable']);
  assert.deepEqual(targets(graph, 'Audit Log — Airtable', 0), ['Slack Notification — Assignment']);
});

test('case-routing: answers pending_review before the reviewer is asked', () => {
  const graph = load('workflows/case-routing.json');
  const respond = nodeNamed(graph, 'Respond — Pending Review');
  assert.equal(respond.parameters.options.responseCode, 202);
  const parsed = runCode(graph, 'Parse Classification', aiReply({ case_type: 'criminal_defense' }), { 'Extract Case Details': { case_id: 'matter_10003' } });
  const body = new Function('$', `return ${respond.parameters.responseBody.replace(/^=\{\{|\}\}$/g, '')}`)(() => ({ first: () => ({ json: parsed }) }));
  assert.deepEqual(JSON.parse(body), load('payloads/case-routing-result.json'), 'the sample must match the real answer');
  assert.ok(!reachable(graph, ['Wait — Assignment Decision']).has(respond.name));
});

test('case-routing: every case type leads to its own attorney', () => {
  const graph = load('workflows/case-routing.json');
  const rules = nodeNamed(graph, 'Switch — Case Type').parameters.rules.values;
  const routes = rules.map((rule, output) => [rule.conditions.conditions[0].rightValue, targets(graph, 'Switch — Case Type', output)]);
  assert.deepEqual(routes, [
    ['personal_injury', ['Assign — PI (J. Greenfield)']],
    ['dui_defense', ['Assign — DUI (S. Park)']],
    ['criminal_defense', ['Assign — Criminal (M. Torres)']],
    ['other', ['Assign — Other (A. Chen)']],
  ]);
});

test('billing-sync: repeated, empty and zero rows are held back from the batch', () => {
  const graph = load('workflows/billing-sync.json');
  const row = (matter_id, unbilled_hours, unbilled_amount) => ({ matter_id, client: 'Fictional', type: 'other', unbilled_hours, unbilled_amount });
  const batch = runCode(graph, 'Format Billing Records', {
    matters: [row('matter_1', 2, 700), row('matter_2', 1, 350), row(' matter_2 ', 1, 350), row('', 1, 350), row('matter_3', 0, 0), row('matter_4', 1, 0)],
  });
  assert.deepEqual(batch.valid_records.map((record) => record.matter_id), ['matter_1']);
  assert.equal(batch.conflicts.length, 5);
  assert.equal(batch.total_amount, 700);
  assert.match(batch.review_summary, /matter_1/);
  assert.doesNotMatch(batch.review_summary, /matter_2/);
});

test('billing-sync: the form shows every value that is posted', () => {
  const graph = load('workflows/billing-sync.json');
  const batch = runCode(graph, 'Format Billing Records', load('payloads/billing-sync-batch.json'));
  const [first] = batch.valid_records;
  for (const value of [first.matter_id, first.hours, first.rate, first.total, first.last_activity, first.description, first.attorney]) {
    assert.ok(batch.review_summary.includes(String(value)), String(value));
  }
});

test('billing-sync: an empty batch never reaches a reviewer', () => {
  const graph = load('workflows/billing-sync.json');
  assert.deepEqual(targets(graph, 'IF Anything To Bill', 0), ['Slack — Ask Billing Reviewer']);
  assert.deepEqual(targets(graph, 'IF Anything To Bill', 1), ['Audit Log — Not Posted']);
});
