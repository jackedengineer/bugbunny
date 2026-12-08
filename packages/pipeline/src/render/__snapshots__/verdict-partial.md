**Review incomplete.** Part of this review did not run, so it does not cover the whole change.

- finder:security did not finish within 300000 ms
- the change is over the size limit; 2 files were not reviewed

Not reviewed: `src/generated/schema.ts`, `src/legacy/import.ts`

**1 finding** in what was reviewed (3 files at `0123456`): 1 high.

### 1. High: The loop skips the last invoice

`src/billing/charge.ts:42-44` · `correctness/off-by-one` · confidence 86%

The loop stops at `length - 1`, so the last invoice is never charged.

Use `<=` or iterate the array directly.

<details>
<summary>How it was verified: reading the code</summary>

- Code path: Traced `chargeAll` with three invoices: two charged.

Reported by `finder:logic`.

</details>

<!-- bugbunny-result: {"v":1,"status":"partial","findings":{"blocker":0,"high":1,"medium":0,"low":0},"heldBack":0,"head":"0123456789abcdef0123456789abcdef01234567"} -->
