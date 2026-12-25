// Runs the three approval templates in a real n8n container and answers the
// review form the way a reviewer would. Every outside service is a stand-in on
// this machine: each https:// address is rewritten before import.
//
//   node --test runtime/tests/approval-templates.e2e.test.mjs
//
// Needs Docker and a cached n8n image, 2.50.18 unless N8N_IMAGE names another.
// Takes about 90 seconds: n8n looks for expired waits once a minute.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const IMAGE = process.env.N8N_IMAGE ?? 'n8nio/n8n:2.50.18';
const CONTAINER = `approval-templates-${process.pid}`;
const LOGIN = `Basic ${Buffer.from('reviewer:fictional-reviewer').toString('base64')}`;
const WRONG_LOGIN = `Basic ${Buffer.from('reviewer:guess').toString('base64')}`;
const load = (relative) => JSON.parse(readFileSync(new URL(`../../${relative}`, import.meta.url), 'utf8'));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const calls = [];
let mock;
let base;
let importDir;

function answer(host, body, url) {
  if (host === 'api.openai.com') {
    const prompt = body.messages.at(-1).content;
    const content = prompt.startsWith('Missed call')
      ? { intent: 'new_client', confidence: 0.9, suggested_response: 'We missed your call. <b>How</b> can we help?', priority: 'high' }
      : { case_type: 'dui_defense', confidence: 0.9, urgency: 'high', urgency_score: 8, reason: 'Fictional', recommended_attorney: 'Someone Else' };
    return [200, { choices: [{ message: { content: JSON.stringify(content) } }] }];
  }
  if (host === 'api.filevine.com' && !body) return [200, billing];
  const outage = { 'api.openphone.com': body?.to === '+15555550500', 'api.filevine.com': url.includes('matter_20500'), 'app.clio.com': clioDown };
  if (outage[host]) return [500, { message: 'fictional outage' }];
  return host === 'hooks.slack.com' ? [200, 'ok'] : [200, { id: 'rec' }];
}

let billing = { matters: [] };
let clioDown = false;

const freePort = () => new Promise((resolve) => {
  const probe = http.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

/** The committed template with local addresses, test credentials and a unique path. */
function derive(name, id, { webhookPath, waitSeconds }) {
  const local = `http://host.docker.internal:${mock.address().port}/`;
  const graph = JSON.parse(JSON.stringify(load(`workflows/${name}.json`)).replaceAll('https://', local));
  assert.ok(!JSON.stringify(graph).includes('https://'));
  const nodes = graph.nodes.map((node) => {
    if (node.type.endsWith('.scheduleTrigger')) {
      return { ...node, type: 'n8n-nodes-base.webhook', typeVersion: 2, webhookId: id, parameters: { httpMethod: 'POST', path: webhookPath, options: {} } };
    }
    if (node.type.endsWith('.webhook')) return { ...node, webhookId: id, parameters: { ...node.parameters, path: webhookPath } };
    if (node.type.endsWith('.wait')) {
      const limit = waitSeconds ? { resumeAmount: waitSeconds, resumeUnit: 'seconds' } : {};
      return { ...node, webhookId: `${id}wait`, parameters: { ...node.parameters, ...limit }, credentials: { httpBasicAuth: { id: 'reviewerLogin001', name: 'Reviewer' } } };
    }
    if (node.parameters.genericAuthType === 'httpHeaderAuth') return { ...node, credentials: { httpHeaderAuth: { id: 'fictionalKey0001', name: 'Fictional' } } };
    return node;
  });
  return { ...graph, id, nodes };
}

const WORKFLOWS = [
  ['missed-call-recovery', 'smsApproval00001', { webhookPath: 'sms' }],
  ['missed-call-recovery', 'smsTimeout000001', { webhookPath: 'sms-timeout', waitSeconds: 3 }],
  ['case-routing', 'caseApproval0001', { webhookPath: 'case' }],
  ['case-routing', 'caseTimeout00001', { webhookPath: 'case-timeout', waitSeconds: 3 }],
  ['billing-sync', 'billApproval0001', { webhookPath: 'bill' }],
  ['billing-sync', 'billTimeout00001', { webhookPath: 'bill-timeout', waitSeconds: 3 }],
];

before(async () => {
  mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const [, host, ...rest] = req.url.split('/');
      const body = raw ? JSON.parse(raw) : undefined;
      calls.push({ host, path: rest.join('/'), body });
      const [status, reply] = answer(host, body, req.url);
      res.writeHead(status, { 'content-type': typeof reply === 'string' ? 'text/plain' : 'application/json' });
      res.end(typeof reply === 'string' ? reply : JSON.stringify(reply));
    });
  });
  await new Promise((resolve) => mock.listen(0, '0.0.0.0', resolve));

  importDir = mkdtempSync(path.join(tmpdir(), 'approval-templates-'));
  const put = (file, data) => writeFileSync(path.join(importDir, file), JSON.stringify(data));
  put('credentials.json', [
    { id: 'reviewerLogin001', name: 'Reviewer', type: 'httpBasicAuth', data: { user: 'reviewer', password: 'fictional-reviewer' } },
    { id: 'fictionalKey0001', name: 'Fictional', type: 'httpHeaderAuth', data: { name: 'x-fictional', value: 'none' } },
  ]);
  for (const [name, id, options] of WORKFLOWS) put(`${id}.json`, derive(name, id, options));

  const port = await freePort();
  base = `http://127.0.0.1:${port}/`;
  // n8n 3 creates its encryption key on the first start, so credentials can only
  // be imported after that. The second start then registers the webhooks.
  const firstStart = `n8n start & first=$!; until node -e "fetch('http://127.0.0.1:5678/healthz/readiness').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"; do sleep 1; done`;
  const activate = WORKFLOWS.map(([, id]) => `n8n import:workflow --input=/import/${id}.json && (n8n publish:workflow --id=${id} || n8n update:workflow --id=${id} --active=true)`);
  docker('run', '-d', '--pull', 'never', '--name', CONTAINER, '-p', `127.0.0.1:${port}:5678`,
    '--add-host', 'host.docker.internal:host-gateway', '-v', `${importDir}:/import:ro`,
    '-e', `WEBHOOK_URL=${base}`, '-e', 'N8N_ENCRYPTION_KEY=greenfield-local-only', '-e', 'N8N_DIAGNOSTICS_ENABLED=false',
    '-e', 'N8N_VERSION_NOTIFICATIONS_ENABLED=false', '-e', 'N8N_TEMPLATES_ENABLED=false', '-e', 'N8N_LISTEN_ADDRESS=0.0.0.0',
    '--entrypoint', '/bin/sh', IMAGE, '-c', `set -e; ${firstStart}; ${['n8n import:credentials --input=/import/credentials.json', ...activate].join('; ')}; kill $first; wait $first || true; exec n8n start`);

  // A GET to a registered POST webhook says so without starting the workflow.
  const registered = ([, , { webhookPath }]) => fetch(`${base}webhook/${webhookPath}`)
    .then((res) => res.text(), () => '').then((text) => text.includes('not registered for GET'));
  for (let tries = 0; tries < 240; tries += 1) {
    if ((await Promise.all(WORKFLOWS.map(registered))).every(Boolean)) return;
    if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() !== 'true') break;
    await sleep(500);
  }
  throw new Error(`n8n did not start:\n${docker('logs', CONTAINER).slice(-3000)}`);
}, { timeout: 180_000 });

after(() => {
  try { docker('rm', '-f', CONTAINER); } catch { /* already gone */ }
  mock?.close();
  mock?.closeAllConnections();
  if (importDir) rmSync(importDir, { recursive: true, force: true });
});

const about = (marker) => calls.filter((call) => JSON.stringify([call.path, call.body]).includes(marker));
const sent = (host, marker) => about(marker).filter((call) => call.host === host);

async function until(find, label, seconds = 10) {
  for (let tries = 0; tries < seconds * 4; tries += 1) {
    const found = find();
    if (found) return found;
    await sleep(250);
  }
  const seen = calls.map((call) => `${call.host}/${call.path}`).join('\n  ');
  const log = docker('logs', '--tail', '40', CONTAINER);
  throw new Error(`timed out waiting for ${label}\ncalls so far:\n  ${seen}\nn8n log:\n${log}`);
}

async function start(webhookPath, payload) {
  const response = await fetch(`${base}webhook/${webhookPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  return { status: response.status, body: await response.json() };
}

const formLink = (marker) => until(() => /Review: (\S+)/.exec(sent('hooks.slack.com', marker)[0]?.body.text ?? '')?.[1], `a review link for ${marker}`);

async function openForm(link) {
  assert.equal((await fetch(link)).status, 401, 'the form must refuse a visitor without the login');
  for (const headers of [{}, { authorization: WRONG_LOGIN }]) {
    assert.ok([401, 403].includes((await submit(link, 'Approve', headers)).status), 'an answer without the login must be refused');
  }
  const page = await fetch(link, { headers: { authorization: LOGIN } });
  assert.equal(page.status, 200);
  return page.text();
}

function submit(link, decision, headers = { authorization: LOGIN }) {
  const form = new FormData();
  form.set('field-0', decision);
  form.set('field-1', 'Fictional Reviewer');
  return fetch(link, { method: 'POST', headers, body: form });
}

const missedCall = (from) => ({ ...load('payloads/missed-call-webhook.json'), from });
const newCase = (case_id) => ({ case_id, client: 'Chen, David', description: 'Fictional <b>stop</b>' });
const logged = (table, marker) => until(() => sent('api.airtable.com', marker).find((call) => call.path.endsWith(table)), `${table} entry for ${marker}`, 75);

// The waiting cases do not depend on each other, so they run together.
test('approval templates in a real n8n', { concurrency: true, timeout: 180_000 }, async (t) => {
  await Promise.all([
    t.test('SMS: sent once, only after Approve', async () => {
      const phone = '+15555550111';
      assert.equal((await start('sms', missedCall(phone))).status, 200);
      const link = await formLink('ending 0111');
      const page = await openForm(link);
      assert.ok(page.includes(phone) && page.includes('&lt;b&gt;How&lt;/b&gt;'), 'the form must show the number and the literal text');
      await sleep(1000);
      assert.equal(sent('api.openphone.com', phone).length, 0, 'nothing may be sent before the decision');
      assert.equal((await submit(link, 'Approve')).status, 200);
      const { fields } = (await logged('MissedCallLog', phone)).body;
      assert.deepEqual([fields.SMSSent, fields.FollowUpStatus, fields.ReviewedBy], [true, 'sms_sent', 'Fictional Reviewer']);
      await submit(link, 'Approve');
      await sleep(1000);
      assert.deepEqual(sent('api.openphone.com', phone).map((call) => call.body), [{ from: '+15555550100', to: phone, text: 'We missed your call. <b>How</b> can we help?' }]);
    }),
    t.test('SMS: Reject sends nothing', async () => {
      const phone = '+15555550222';
      await start('sms', missedCall(phone));
      await submit(await formLink('ending 0222'), 'Reject');
      const { fields } = (await logged('MissedCallLog', phone)).body;
      assert.deepEqual([fields.SMSSent, fields.FollowUpStatus], [false, 'sms_rejected']);
      assert.equal(sent('api.openphone.com', phone).length, 0);
    }),
    t.test('SMS: no answer sends nothing', async () => {
      const phone = '+15555550333';
      await start('sms-timeout', missedCall(phone));
      const { fields } = (await logged('MissedCallLog', phone)).body;
      assert.deepEqual([fields.SMSSent, fields.FollowUpStatus, fields.ReviewedBy], [false, 'sms_review_timed_out', '']);
      assert.equal(sent('api.openphone.com', phone).length, 0);
    }),
    t.test('SMS: a failed send is tried once and logged as failed', async () => {
      const phone = '+15555550500';
      await start('sms', missedCall(phone));
      await submit(await formLink('ending 0500'), 'Approve');
      const { fields } = (await logged('MissedCallLog', phone)).body;
      assert.deepEqual([fields.SMSSent, fields.FollowUpStatus], [false, 'send_failed_check_before_retry']);
      assert.equal(sent('api.openphone.com', phone).length, 1);
    }),
    t.test('Case: assigned once to the attorney on the form, only after Approve', async () => {
      const id = 'matter_20001';
      const reply = await start('case', newCase(id));
      assert.deepEqual([reply.status, reply.body.status, reply.body.proposed_attorney], [202, 'pending_review', 'S. Park']);
      const link = await formLink(id);
      const page = await openForm(link);
      assert.ok(page.includes('S. Park') && page.includes('&lt;b&gt;stop&lt;/b&gt;') && !page.includes('Someone Else'));
      assert.equal(sent('api.filevine.com', id).length, 0);
      await submit(link, 'Approve');
      const entry = (await until(() => sent('api.airtable.com', id).find((call) => call.path.endsWith('CaseRoutingAuditLog')), 'audit entry')).body.fields;
      assert.deepEqual([entry.Status, entry.AssignedAttorney, entry.ReviewedBy], ['assigned', 'S. Park', 'Fictional Reviewer']);
      const assigned = sent('api.filevine.com', id);
      assert.deepEqual(assigned.map((call) => [call.path, call.body.attorney]), [[`v2/projects/${id}/assignments`, 'S. Park']]);
    }),
    t.test('Case: Reject assigns nobody', async () => {
      const id = 'matter_20002';
      await start('case', newCase(id));
      await submit(await formLink(id), 'Reject');
      assert.equal((await logged('CaseRoutingAuditLog', id)).body.fields.Status, 'rejected');
      assert.equal(sent('api.filevine.com', id).length, 0);
    }),
    t.test('Case: a failed assignment is tried once and logged as failed', async () => {
      const id = 'matter_20500';
      await start('case', newCase(id));
      await submit(await formLink(id), 'Approve');
      assert.equal((await logged('CaseRoutingAuditLog', id)).body.fields.Status, 'assignment_failed_check_before_retry');
      assert.equal(sent('api.filevine.com', id).length, 1);
    }),
    t.test('Case: no answer assigns nobody', async () => {
      const id = 'matter_20003';
      await start('case-timeout', newCase(id));
      assert.equal((await logged('CaseRoutingAuditLog', id)).body.fields.Status, 'review_timed_out');
      assert.equal(sent('api.filevine.com', id).length, 0);
    }),
    t.test('Case: a request with missing fields gets 400 and stops', async () => {
      const reply = await start('case', { client: 'Nobody, Fictional' });
      assert.equal(reply.status, 400);
      assert.equal(about('Nobody, Fictional').length, 0);
    }),
    // Billing reads one shared list, so these steps follow each other.
    t.test('Billing: posted once, only after Approve, without the held rows', async () => {
      const clio = () => calls.filter((call) => call.host === 'app.clio.com');
      const audits = () => calls.filter((call) => call.path.endsWith('BillingSyncAuditLog')).map((call) => call.body.fields);
      const asks = () => calls.filter((call) => /billing entries, total/.test(call.body?.text ?? ''));
      const { matters } = load('payloads/billing-sync-batch.json');

      await start('bill', {});
      await until(() => audits().length === 1, 'the empty run');
      assert.equal(audits()[0].Status, 'nothing_to_bill');
      assert.equal(asks().length, 0);

      billing = { matters: [...matters, { ...matters[1], matter_id: 'matter_repeat' }, { ...matters[1], matter_id: 'matter_repeat' }] };
      await start('bill-timeout', {});
      await until(() => asks().length === 1, 'the first request');
      await until(() => audits().length === 2, 'the unanswered run', 75);
      assert.equal(audits()[1].Status, 'review_timed_out');
      assert.equal(clio().length, 0);

      await start('bill', {});
      const link = /Review: (\S+)/.exec((await until(() => asks()[1], 'the second request')).body.text)[1];
      const page = await openForm(link);
      assert.ok(page.includes('matter_10001') && page.includes('1575.00') && !page.includes('matter_repeat'));
      assert.equal(clio().length, 0);
      await submit(link, 'Approve');
      await until(() => audits().length === 3, 'the approved run');
      assert.deepEqual([audits()[2].Status, audits()[2].RecordsSynced, audits()[2].TotalAmount], ['partial_with_conflicts', 2, 1575]);
      assert.deepEqual(clio().map((call) => call.body.data.map((entry) => entry.matter.id)), [['matter_10001', 'matter_10002']]);

      await start('bill', {});
      await submit(/Review: (\S+)/.exec((await until(() => asks()[2], 'the third request')).body.text)[1], 'Reject');
      await until(() => audits().length === 4, 'the rejected run');
      assert.equal(audits()[3].Status, 'rejected');
      assert.equal(clio().length, 1);

      clioDown = true;
      await start('bill', {});
      await submit(/Review: (\S+)/.exec((await until(() => asks()[3], 'the fourth request')).body.text)[1], 'Approve');
      await until(() => audits().length === 5, 'the failed run');
      assert.equal(audits()[4].Status, 'post_failed_check_before_retry');
      assert.equal(clio().length, 2, 'a failed post must not repeat');
    }),
  ]);
});
