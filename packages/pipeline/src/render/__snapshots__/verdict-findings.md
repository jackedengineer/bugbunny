**2 findings** in 3 files at `0123456`: 1 blocker, 1 high.

### 1. Blocker: Stripe live key committed to the repository

`src/pay.ts:2` · `secret/stripe-live-key` · confidence 100%

This line adds what looks like a Stripe live key (sk_liv********).

<details>
<summary>How it was verified: a deterministic check</summary>

- Code path: Matches the format of a Stripe live key: sk_liv********

Reported by `check:secret-scan`.

</details>

### 2. High: The loop skips the last invoice

`src/billing/charge.ts:42-44` · `correctness/off-by-one` · confidence 86%

The loop stops at `length - 1`, so the last invoice is never charged.

Use `<=` or iterate the array directly.

Caused by the change at `src/api/routes.ts:9`.

<details>
<summary>How it was verified: reading the code</summary>

- Code path: Traced `chargeAll` with three invoices: two charged.

Reported by `finder:logic`.

</details>

7 candidates were held back and are not shown: 4 on code this change did not touch, 2 not confirmed by the verifier, 1 beyond the number shown.

<!-- bugbunny-result: {"v":1,"status":"complete","findings":{"blocker":1,"high":1,"medium":0,"low":0},"heldBack":7,"head":"0123456789abcdef0123456789abcdef01234567"} -->
