# Changelog

All notable changes to n8n-legal-ops-templates are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html)

## [Unreleased]

### Added
- An approval step in the missed-call, case-routing and billing templates: the workflow stops at a review form with a login, and only Approve leads to the text, the assignment or the Clio entries. Tested offline in CI and in n8n 2.50.18 and 3.5.6 with local stand-ins.
- CI job that runs the offline Node tests.

### Fixed
- The missed-call and case-routing templates read the webhook payload from `body`, where the Webhook node puts it. Before this, every call was skipped and every case was refused.
- Steps after an HTTP request read the case data from its own node instead of the previous response, and no expression uses the field name `caller`, which n8n blocks.
- The case-routing Switch uses the current rule format, and the attorney comes from the fixed list instead of the AI reply.
- The billing template holds back rows with a repeated matter ID or no amount.

### Changed
- The case-routing webhook now answers `202` with `status: pending_review` and `proposed_attorney` before the decision. It used to answer `200` with `status: routed` and `assigned_to`.
- The case-routing webhook refuses a case ID with anything but letters, digits, `_` and `-`.
- README reorganized: who it is for, what is implemented and what is not, prerequisites, a quick start that was run, safe use and how to run tests.

## [0.1.0] - 2024-11-01

### Added
- Initial repository scaffold with MIT license, CONTRIBUTING.md, and issue templates
- GitHub Actions CI for JSON validation (credential leak detection, active flag check)
- Stale issue bot configuration (auto-close after 30 days)
- `.gitignore` blocking credential files and n8n instance metadata
- README shell with legal ops system architecture diagram
- Legal disclaimer: templates provide workflow logic, not legal advice
- Error handling patterns referenced from n8n-error-handling-pattern
- Repository structure: `workflows/`, `payloads/`, `docs/`
