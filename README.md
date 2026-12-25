# n8n-legal-ops-templates

Putting a request in a review queue doesn't mean the workflow waits for approval. This local n8n demo separates intake, the reviewer's decision and delivery to a mock CRM.

In the recorded tests, a request without approval never reached the mock CRM. In a second test, I simulated a failure before saving an approved request. One deliberate retry left a single saved record across two attempts. The data is fictional and the tests simulate the reviewer.

[Read the walkthrough](docs/case-study.md) · [See the recorded results](docs/evidence-summary.md#per-case-counted-results) · [Inspect the demo](runtime/demo/)

Three of the [template files](#template-files) also stop for a reviewer: missed-call texts, case assignments and billing entries go out only after someone approves them on a form. The original intake template does not, so use the demo instead. This is not legal advice or a production integration.

## Who it is for

Legal operations staff and n8n builders who want to see how an intake handoff can be staged, held for a reviewer decision, and only then delivered to a CRM, and how that can be tested without real records or live accounts.

## What is implemented and what is not

Implemented and tested (fictional data, local mocks only):

- The sandbox splits intake into three n8n workflows: `intake-stage`, `reviewer-decision` and `approved-delivery`. Intake validates and stages a fictional record. Delivery needs a recorded reviewer decision.
- The mock CRM counts write attempts and committed writes. On pinned n8n 2.37.10, five case groups passed: the unapproved and rejected paths made zero CRM attempts; approved delivery made one attempt and one committed write; the failure and retry case made two attempts and one committed write.
- The reviewer action in those runs is simulated by the test, not made by a person.
- Three templates in `workflows/` stop at a review form with a login. On n8n 2.50.18 and 3.5.6, with local stand-ins for every service, Approve led to exactly one attempt, and Reject, no answer and a wrong login led to none. A failed attempt was logged and not repeated.
- These are local engineering results, not a client outcome or a production guarantee. Limits are listed in `docs/case-study.md` and `docs/evidence-summary.md`.

Not implemented, and what to add before any real use:

- `client-intake-pipeline.json` is kept unchanged because the published evidence records its exact contents. Do not use it. It queues a review request but nothing reads the decision, so the graph goes on to its CRM node without approval. An unpublished prior local diagnostic observed this original intake webhook returning HTTP 400 on the pinned n8n; the public attachments do not independently reproduce that observation. Only a narrowly adapted local copy reached HTTP 202, and it exposed an ungated mock CRM write in the committed baseline.
- `missed-call-recovery.json` does not check opt-outs, consent, quiet hours or repeated calls from the same number. A reviewer's approval is not the caller's consent.
- `billing-sync.json` holds back repeated matter IDs within one batch, but does not check Clio for entries posted on an earlier day.
- `case-routing.json` lets the reviewer approve or reject, not pick another attorney.
- In all three, a failure before the approval step stops the run without a log entry. Set an error workflow in n8n to catch those.
- The requests to OpenPhone, Clio and Filevine were never sent to the real services. Check each one against the current API documentation first.
- The template files use real service URLs with placeholder IDs and no credentials. Importing and configuring them can make external calls.
- Consent checks, data custody rules, and recovery from untested failure modes are not supplied for any real system.

## Prerequisites

- To run the offline tests: Node.js 24 (the version used here)
- For the sandbox runs: Docker, and one download of the pinned n8n image (about 2.5 GB on disk). The scripts never download it themselves; they stop if it is missing. The command is in [Quick start](#quick-start)
- No accounts, keys or `.env` file are needed

## Quick start

**Can a batch balance and still need review?** Run these [offline checks](examples/README.md) with Node.js 24. No Docker or accounts needed.

```sh
node examples/check-billing.mjs examples/repeated-matter.json
node examples/check-billing.mjs payloads/billing-sync-batch.json
```

The first batch adds up, but row 2 repeats the ID from row 1. It exits `1` so you can compare the rows before billing. The second passes both rows and exits `0`. Neither command submits records or runs the billing workflow.

Run the billing tests and the offline runtime checks from this checkout:

```bash
git clone https://github.com/lorenzespinosa/n8n-legal-ops-templates.git
cd n8n-legal-ops-templates
node --test runtime/tests/approval-templates.test.mjs runtime/tests/baseline-evidence.test.mjs runtime/tests/baseline-post-ambiguity.test.mjs runtime/tests/body-bridge.test.mjs runtime/tests/case-study-contract.test.mjs runtime/tests/deadline-watchdog.test.mjs runtime/tests/evidence-manifest.test.mjs runtime/tests/final-evidence.test.mjs runtime/tests/gated-mock-contracts.test.mjs runtime/tests/gated-workflows.test.mjs runtime/tests/launcher-cleanup.test.mjs runtime/tests/mock-contracts.test.mjs runtime/tests/provenance.test.mjs runtime/tests/public-guidance-contract.test.mjs runtime/tests/release-attachments.test.mjs examples/check-billing.test.mjs
```

The billing tests need no Docker. One runtime check skips if Docker or the pinned image is unavailable. Check the skipped count before treating the run as complete.

To run the separate sandbox, download the pinned image once, then start the demo. A run takes about two minutes and ends with `FULL-SUITE PASS: 5/5`:

```bash
docker pull n8nio/n8n@sha256:307d6065be25619aa24cfc63a7c2f04ca56d084a08c05c8e9f189a89f353b1ec
./runtime/run-gated-demo.sh
```

To compare a new run with the accepted record and check the published evidence:

```bash
./runtime/run-clean-rerun.sh
node runtime/scripts/final-evidence.mjs verify runtime/evidence/final-evidence-log.json
```

The clean rerun only compares a new run with the accepted record and throws its result away. `./runtime/run-final-evidence.sh` is a separate step that rewrites the published evidence; after that the case study must be reviewed again. Read `runtime/README.md` before running anything.

### If the sandbox stops

- **`pinned image ... not cached locally`**: run the `docker pull` command above, then try again.
- **`n8n /healthz never became ready`**: your Docker host may have IPv6 turned off. n8n listens on an IPv6 address by default and cannot start without one. In `runtime/demo/docker-compose.yml`, add this line under `N8N_PORT`:

  ```yaml
        N8N_LISTEN_ADDRESS: "0.0.0.0"
  ```

  Keep this change local. The published evidence records the exact contents of that file, so the evidence tests report a difference until you undo it.

## Template files

| File | Trigger | What the graph attempts |
|---|---|---|
| `workflows/client-intake-pipeline.json` (historical, no approval) | `POST intake-webhook` | Validate fields, normalize the phone number, look for duplicates in Airtable, classify the case type, queue a review request, create a Lawmatics CRM contact, alert Slack |
| `workflows/missed-call-recovery.json` | `POST missed-call-webhook` | Read the caller, classify intent, draft a text, **wait for approval (4 hours)**, send it through OpenPhone, log the result |
| `workflows/billing-sync.json` | Weekdays at 06:00 | Read unbilled time from Filevine, hold back bad and repeated rows, **wait for approval (8 hours)**, create Clio entries, log to Airtable |
| `workflows/case-routing.json` | `POST case-routing-webhook` | Classify case type and urgency, queue the case, answer `202 pending_review`, **wait for approval (24 hours)**, assign the attorney in Filevine, log to Airtable, notify Slack |

### Setting up the approval step

1. Import the file. In the node whose name starts with `Wait`, add a **Basic Auth** credential. This is the reviewer's login. n8n shows the form to nobody without it, and n8n 3 does not publish the workflow until it is set.
2. Put your Slack webhook address in the node whose name starts with `Slack — Ask`. The message holds only the link and a short line; the details are on the form.
3. The reviewer opens the link, logs in, picks Approve or Reject and types a name. Everyone shares one login, so the name is what they typed, not proof of who it was.

Each template uses HTTP Header Auth credentials, one per service. Sample payloads are in `payloads/` and use the fictional firm "Greenfield & Associates". Make and Zapier notes are in `docs/`.

## Safe use

- Keep real client names, matter details, credentials and contact data out of this repository and the sandbox.
- Do not activate the template files in a live environment before you have tested them with your own accounts and test records.
- Before adapting any pattern, design and test approval, consent, idempotency, failure recovery and data custody for that system, with a person responsible for each.
- A structural check such as [n8n-lint](https://github.com/lorenzespinosa/n8n-lint) is not proof of a working approval gate, valid credentials or safe deployment.
- Have a qualified person review any messaging or client-contact rules.

## Running tests

```bash
# Billing preflight only, no Docker needed
node --test examples/check-billing.test.mjs

# The approval step in three templates: offline, then in a real n8n (needs Docker)
node --test runtime/tests/approval-templates.test.mjs
docker pull n8nio/n8n:2.50.18
node --test runtime/tests/approval-templates.e2e.test.mjs

# Billing and all runtime tests, including Docker (needs both images)
node --test examples/check-billing.test.mjs runtime/tests/
```

Without the pinned image, the Docker tests (`*.e2e.test.mjs`, `launcher-deadline`, `launcher-teardown-publication`, `launcher-lifecycle`, `gated-launcher-lifecycle`, `runtime-workflow`) fail or stop early. CI runs the offline tests and checks every JSON file on each push and pull request.

## Related projects

- [n8n-error-handling-pattern](https://github.com/lorenzespinosa/n8n-error-handling-pattern): retry, fallback and dead-letter examples. Not imported by these files.
- [n8n-ai-agent-delegator](https://github.com/lorenzespinosa/n8n-ai-agent-delegator): a separate routing example. Not integrated here.

## License

MIT, see [LICENSE](LICENSE).

## Implementation and support

[Discuss a similar workflow](https://lorenzespinosa.com/#contact). Please leave out client names, matter details and confidential information.
