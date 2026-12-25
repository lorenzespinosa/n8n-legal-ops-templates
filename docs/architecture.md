# Legal-Ops Patterns — Not a Deployment Architecture

## Overview

The four `workflows/*.json` files are importable examples, not an integrated, tested, or deployment-ready system. They contain real external-service hosts with placeholder identifiers and missing credential bindings; configuring them may make outbound calls. Three of them wait for a reviewer before they act. The fourth, `client-intake-pipeline.json`, is the historical version and does not; its tested replacement is the fictional-data sandbox under `runtime/demo/`.

The sketch below is conceptual only. It does **not** prove the templates are connected to each other, failure-safe, or fully audit-logged.

```
                    ┌──────────────┐
                    │  CAPTURE     │
                    │  LAYER       │
                    ├──────────────┤
                    │ Web forms    │
                    │ Phone calls  │
                    │ Referrals    │
                    └──────┬───────┘
                           │
                    ┌──────▼───────┐
                    │  INTAKE      │
                    │  PIPELINE    │──── Missed Call Recovery
                    ├──────────────┤
                    │ Validate     │
                    │ Classify     │
                    │ Route        │
                    └──────┬───────┘
                           │
              ┌────────────┼────────────┐
              │            │            │
       ┌──────▼───┐ ┌─────▼─────┐ ┌───▼──────┐
       │  CASE    │ │  BILLING  │ │  COMMS   │
       │  ROUTING │ │  SYNC     │ │  LAYER   │
       ├──────────┤ ├───────────┤ ├──────────┤
       │ AI type  │ │ Time →    │ │ SMS      │
       │ classify │ │ Invoice   │ │ Email    │
       │ Assign   │ │ Conflict  │ │ Slack    │
       │ attorney │ │ detect    │ │ alerts   │
       └──────────┘ └───────────┘ └──────────┘
```

## Data Flow

A row in an Airtable queue is a record, not a reviewer decision. The decision is made on the review form described below. The error-handler, dead-letter, and audit paths drawn below are design intentions, not acceptance-tested controls on every branch.

```
Source → Airtable (staging) → Destination
                ↓
          Error Handler → Dead Letter Queue
                ↓
          Audit Log (PII masked)
```

## Review boundary — what each template does

- **Client intake:** a queue write has no approval consumer; the CRM path can proceed without a recorded reviewer decision. An urgent Slack alert is not approval.
- **Missed-call recovery, case routing and billing sync:** these three templates stop at a review form that asks for a login. Only the answer Approve leads to the text, the assignment or the Clio entries. Reject, or no answer within the time limit, does nothing and is logged. After an approval the action is tried once.

The intake sandbox and the three templates were tested with fictional data, simulated reviewers and local stand-ins. They were not tested against live accounts. The templates do not check consent, opt-outs or what an earlier run already did in Clio or Filevine.
