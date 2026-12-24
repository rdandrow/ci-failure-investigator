# Redaction engine

Removes secrets and personal data from text before it is sent anywhere. It reduces the
risk and doesn't remove it, and it can't see text inside a screenshot.

**Copied from [`qa-evidence-toolkit`](https://github.com/rdandrow/qa-evidence-toolkit)**
(MIT, same owner), `packages/core/src/redaction/`, at commit
`7f5393e29b1788d25b2d34ea08ca6dc8acfc82d6` (2026-12-22). The directory last changed there
in `6b67c4712d734b0ab3ee512cc832edca88d7baa3` (2026-12-15).

## What differs from the source

Nothing that changes what the engine does:

- `redact.ts` declares `RedactionRecord` itself. The toolkit keeps it in `finding.ts`,
  which isn't copied.
- Non-null assertions (`!`) where this repo's `noUncheckedIndexedAccess` asks for them:
  five in `jsonShape.ts`, ten in `redact.ts`, two in `redact.test.ts`. They are erased
  with the types.
- `redact.test.ts` imports `describe`, `expect` and `it` from `vitest-shim.ts`, and the
  engine from `./index.ts`. The toolkit tests with Vitest; this repo uses `node:test`.
- `index.ts` and `vitest-shim.ts` are new here.

## Copying it again

Fix the engine in the toolkit first, then copy: don't edit `redact.ts`, `rules.ts`,
`jsonShape.ts`, `samples.ts` or `redact.test.ts` here beyond the list above.
`git diff --no-index` against the toolkit's directory should show only those changes.
Update the commit above, and run `npm test`: the copied tests are the check that the copy
still works.
