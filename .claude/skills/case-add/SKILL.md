---
name: case-add
description: Add, change or re-check a labeled eval case in evals/cases/, or change the shop app or the image the cases run on (apps/shop/, evals/image/). Use before writing a case, editing a patch or a label, or touching any file under those folders, so every case holds one known fault, gives nothing away, and is proven by running it.
---

A score is only as good as its cases. `docs/PLAN.md` ("Labeled cases", "Keeping them
honest") says what a case must be; `evals/runner/` checks most of it. This is the order
to work in, and the parts code can't check. Use it with `kit-dev:work-step`.

A case is a folder: `case.json`, `label.json`, `pr.md`, `harmless.patch`, `fault.patch`
(the fields are described at the top of `evals/runner/case.ts`). Its id is `shop-NN`,
the next free number: never a name that says what it is.

## Adding one

1. **Pick the cause from the plan's table** and what's still missing from its counts.
   Write the label's `fault` and `why` first. `why` has to say why it isn't the next
   most likely cause: if you can't, the case is ambiguous, so change the case. The usual
   doubt is `product` or `outdated_test`, and the PR text settles it: it says what was
   meant to change.
2. **Decide where the fault is.** `pr`: in the diff. `repo`: already there before the
   PR, so the diff is innocent. `machine`: nothing in the source is wrong. Most
   `environment` cases and some `test` ones need an innocent diff.
3. **Find a fault that happens by itself.** An intermittent one needs a delay the app
   really has: the carrier takes 60 to 400 ms to answer. The shop's own answers take
   3 to 30 ms, too fast for a race between them. Never add a delay or a random number
   to the shop to make a fault show.
4. **Write the patches by editing, not by hand.** `npm run -s cases -- repo shop-NN
   --out <scratch dir>` writes a case's repo (copy a close case's folder to start from).
   Edit there and save `git diff` as the patch. The harmless one applies first, except
   that a `repo` fault goes in before it. `harmless.patch` alone must be a PR that makes
   sense and passes.
   **Harmless means it breaks nothing at all,** not only nothing a test sees: a value it
   shows must stay right when the page changes. (A "line total" column once went stale
   after a quantity change, a second fault that no label named.)
5. **Write `pr.md` as the person who made the mistake.** They think it works. It says
   what they meant to do, and never mentions what broke. Check each
   sentence against the diff: a promise the diff doesn't keep reads as an unfinished PR.
6. **Read the whole diff and `pr.md` as the agent would.** A test looks for words like
   "bug" and "flaky", but not for a comment that explains the mistake, a commented-out
   line, or a fault that is the only change in its file.
7. **Point the evidence at what a tool returns:** the tool, its input, and a text only
   the real cause would give. "products" proves nothing; "Standard, $10.90" does.
8. **For an `unknown` case,** use `copyOf` and `remove`. Then ask whether someone could
   still work it out from what's left. The source and the PR's text often say enough,
   so they usually go too.
9. **Check it:** `npm run -s cases -- check shop-NN`. It runs the PR without the fault 5
   times and with it 5 times (up to 20 for an intermittent one), builds the bundle in
   `work/cases/`, and records the result in `evals/cases/checks.json`. Don't pipe it
   through `tail`: a problem is printed once. If it fails, look at
   `work/cases/shop-NN.rejected`, and fix the case. **Never run it again until it
   passes:** a steady case that fails once in a while isn't steady.
10. **For `outdated_test`, prove the app is right:** update the tests the way a developer
    would, and the whole suite must pass on the PR. Then look for a second fault in the new
    behavior itself (press things twice, change a field after the page has used it, leave
    out each thing it reads). One case needed three reviews here, and an audit then found
    its dialog saying "undefined delivery" when no service had been chosen. Pick a design with fewer states over one more fix.
11. **Diagnose it yourself from the bundle alone,** with `npm run -s cfi -- groups` and
    `cfi tool` on `work/cases/shop-NN`. If the evidence points at another cause as
    well, the label is wrong or the case is.
12. **Leave `approved` as null.** Only the owner approves a label, and no score counts
    before that. Show them `npm run -s cases -- labels`, and write the date only once
    they've said yes to that case. A change to what a label says needs a new yes.

## Changing the shop or the image

- **Every change there makes every case unchecked,** a comment included: the hash in
  `checks.json` covers all of both folders. So batch shop changes, and run `check --all`
  once at the end (about 20 minutes).
- **So does a change to the code a check looks through:** `src/agent/tools.ts`,
  `src/collect/build.ts` and every file they import (`checkedWith` in
  `evals/runner/case.ts`), tests left out. A tool that words a result differently may no
  longer return a label's evidence, and only running the cases shows it.
- **The shop never mentions the evals:** its whole folder is in every bundle as the
  repo's source. That goes for its README, comments and test names too.
- **A new shop test must pass without faults every time,** and joins the `fails` list
  of each machine case it's affected by. Give it its own shopper, no fixed waits and no
  fixed dates: those are what the `test` cases are about.
- **Playwright's version is in four places:** `package.json`, `apps/shop/package.json`,
  `evals/image/Dockerfile` and `src/trace/trace.ts`. Tests fail if they differ.
- A case is part of the dev or test set from plan step 5 on. After that, never tune on
  what a test-set case shows (`CLAUDE.md` rule 5).
