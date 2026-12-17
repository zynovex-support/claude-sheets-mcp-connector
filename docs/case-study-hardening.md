# Case study: three bugs found in review, fixed test-first

This connector worked in a live demo on day one. A second review then found three
places where it could still give a wrong answer. None of them showed up in the demo,
because they only happen at the edges: a full sheet, a reordered sheet, and a
response from Google that is missing its receipt.

Each fix followed the same steps: reproduce, write a test that fails on the old code,
fix, and confirm the test passes. The commits are small so each one can be read on
its own.

| # | Problem | Risk to the client | Fix commit | Old code | New code |
|---|---|---|---|---|---|
| 1 | With exactly 5,000 contacts, `add_contact` still wrote row 5,001 | A contact that search and the duplicate check can never see again | [`a46ee41`](../../../commit/a46ee41) | 1 of 20 tests failed | 26 / 26 pass |
| 2 | Search did not check the header row; the error message echoed row 1 | Wrong labels (a phone shown as an email) if someone reorders columns; a real contact leaked into an error | [`48267cd`](../../../commit/48267cd) | 2 of 21 tests failed | 27 / 27 pass |
| 3 | `add_contact` reported success even when Google returned no write receipt | Claude tells the user "added" when nothing may have been written, or retries and creates a duplicate | [`d7c53bf`](../../../commit/d7c53bf) | 4 of 24 tests failed | 30 / 30 pass |

"Old code" means the tests from the fix commit run against the code just before it.
"New code" is the full suite at the fix commit.

## 1. The last row nobody could find

**Reproduce.** Search reads a bounded range: the header plus up to 5,000 rows. The
write guard only fired when the read came back with *more* than 5,000 rows. With
exactly 5,000, the guard passed, the append succeeded, and the new row landed at
position 5,001, outside every future read.

**Failing test.**

```ts
it("treats a sheet with exactly the maximum number of rows as full", () => {
  expect(isFull(rows(MAX_ROWS_SCANNED - 1))).toBe(false);
  expect(isFull(rows(MAX_ROWS_SCANNED))).toBe(true);
});
```

**Fix.** A separate `isFull()` check for writes (`>=` the limit), while search keeps
warning only when rows were actually cut off. The tool now explains why it refused.

## 2. Columns that moved

**Reproduce.** The add tool verified the header; search did not. Swap the Email and
Phone columns in the sheet and search would happily return phone numbers labelled as
emails. Separately, the header error message printed the sheet's actual first row,
which in a misconfigured sheet can be a real contact.

**Failing tests.**

```ts
it("never echoes the sheet's real first row in the error", () => {
  const msg = headerMismatch(["Jane Secret", "jane@private.example", "+1 555 0000"]) ?? "";
  expect(msg).not.toContain("jane@private.example");
});
```

**Fix.** Both tools verify the header before reading positions. The message lists the
expected columns only.

## 3. Success without a receipt

**Reproduce.** `appendRow` returned `updatedRange` or `undefined`, and the tool said
`added: true` either way. A timeout, a proxy that strips the body, or an unexpected
API response would all be reported to the user as a successful write.

**Failing tests.** Three fake Google responses: an empty body, a body with no range,
and a body reporting two updated rows. Each must not count as confirmed.

**Fix.** A write is confirmed only when Google reports `updatedRows === 1` and a
range. Otherwise the tool says the outcome is unknown and asks Claude to search for
the email before trying again, instead of retrying blindly and risking a duplicate.

## What else changed in the same pass

- Tool inputs are strict objects: an extra field such as a `rows` array is rejected
  instead of being silently dropped ([`f67769d`](../../../commit/f67769d)).
- `ALLOW_WRITES` switch: anything other than `"true"` makes the connector read-only.
  Verified live: with it off, `add_contact` answers "Adding contacts is switched off"
  and the sheet is unchanged.
- A live smoke test (`scripts/smoke.mjs`, 16 checks) that a client can run against
  their own deployment.

## How it was checked end to end

After the fixes were deployed, the connector was added to claude.ai and exercised by
hand: search, add with approval (declined first, then allowed once), search again in
a new chat, duplicate with different capitalisation, and requests to edit, delete and
bulk-add. The sheet was read back after each step. The walkthrough video in the
README was recorded from that session, using synthetic data only.
