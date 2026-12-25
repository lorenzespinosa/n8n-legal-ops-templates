# Offline billing preflight

From the repository root, use Node.js 24 and fictional data only:

```sh
node examples/check-billing.mjs examples/repeated-matter.json  # exits 1: compare rows 1 and 2
node examples/check-billing.mjs payloads/billing-sync-batch.json
node --test examples/check-billing.test.mjs
```

Use `-` instead of a filename to read JSON from standard input. The checker reads one batch, sends nothing and never runs n8n.

- `matters` must be a nonempty array. Each row needs positive numeric `unbilled_hours` and a nonblank string `matter_id`. The example has no separate line ID, so repeated IDs are flagged for review after trimming surrounding whitespace. Case matters.
- `unbilled_amount` and `total_unbilled` must be positive plain decimal JSON numbers, not strings or exponents. Cents must be whole and fit in a JavaScript safe integer. The checker compares the sum with `total_unbilled` only when all row amounts are valid.

Exit `0` means the checks passed, `1` means review the batch and `2` means check the command or input file. Row numbers start at 1. For example, `Row 2: duplicate matter_id. Compare with row 1.` identifies both rows without printing their contents.

This demo cannot detect earlier submissions or enforce approval. It is separate from `workflows/billing-sync.json`, which has its own check for repeated rows. Do not use it for live billing.
