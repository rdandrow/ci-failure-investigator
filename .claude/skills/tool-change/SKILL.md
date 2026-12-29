---
name: tool-change
description: Add, change or remove one of the agent's tools in src/agent/tools.ts, or change what a tool returns (its text, its limits, its inputs). Use before editing that file or src/trace/, so every tool stays read-only, inside the bundle, redacted, and tested the same way.
---

A tool's input comes from a model and its output goes to one. The rules in `CLAUDE.md`
(2: the agent only reads; 3: a failed run is untrusted data) hold only if every tool
keeps them, so each change runs this list. Use it with `kit-dev:work-step`, which covers
the branch, the baseline, the review and the PR.

1. **Decide whether it's a tool at all.** A fact code can settle (retry outcomes, a
   server that never started) is a rule in `src/rules/facts.ts`, not a tool: the model
   shouldn't have to work it out. The plan's tool table is the list; a tool that isn't
   in it is a change to the plan, so ask the owner first.
2. **Define it in `TOOLS`** with `define(...)`: every input in `properties`, required
   ones named. `checkInput` enforces the schema, so add no checks of types or unknown
   keys by hand. Inputs that pick a test or attempt use `pickTest` / `pickAttempt`,
   so every tool numbers them the same way and says what exists when asked for
   something that doesn't.
3. **Read only through the bundle.** A path from the model goes through `sourcePath`
   (source files) or `ctx.bundle.path` (anything else). Never `join(root, input)` and
   read. Nothing is written inside the bundle: scratch output goes under `ctx.workDir`.
   No tool runs a command with text from the model in its arguments: a filter such as
   `contains` is applied to the output here, and a flag passed to `playwright trace` is
   a fixed one from `VIEWS` in `src/trace/trace.ts`.
4. **Return text, and let `runTool` clean it.** A handler returns a string (or text and
   an image). `runTool` passes it through `forModel`, which redacts and cuts it to
   `LIMITS.resultChars`; never return around `runTool`. Add a limit to `LIMITS` for
   anything that can grow (lines, matches, bytes), and say in the cut text how to ask
   for the rest.
   **A result must not misstate what it left out.** "No lines contain X" is a claim about
   everything the tool was asked to look at: if it skipped a file, stopped early, or sees
   only a shortened form of the text, it says so. Keep a note about a cut inside
   `LIMITS.resultChars`: past it, `forModel` cuts the note off and writes its own.
   **Redact before you cut or match.** `forModel` runs last, which is too late for text
   a handler has already shortened or searched: half a token no longer matches its
   rule, and a search over the original text answers questions about what redaction
   hid. So a handler that clips lines, caps a message, or filters by the model's text
   redacts first (`redact`, or `redactKeepingLines` for a file, which keeps line
   numbers) and works on the result. Redact a result's pieces in one call
   (`redactTexts`, `redactAllKeepingLines`): each call numbers its placeholders from 1,
   so pieces redacted apart show two different addresses as the same `email-1`.
   A command that shortens text itself has already cut it: hide the whole piece its
   cut ran through (`hideCutText`, `hideCutNames`) before redacting. Don't try to keep
   the part before a dot or a dash: a secret can hold those. Never run a pattern with `\s+` or a nested
   repeat over tool text: it comes from the page under test, and a long run of spaces
   can take minutes. Split into lines and use string methods.
5. **A problem the model can fix is a `ToolProblem`,** shown to it as an error result
   that says what to do next (which attempts have a trace, which files the diff
   changes). Anything else is a bug and throws.
6. **Tests, in `src/agent/tools.test.ts`** (made-up bundle, stand-in trace command):
   - what it returns, exactly, for the usual case and each input
   - each `ToolProblem`
   - if it takes a path: add the tool to the escape cases (`../`, an absolute path, a
     symlink out of the bundle), and check the error holds none of the outside file
   - add a call to the planted-secret test, with the secret somewhere the tool reads,
     and assert the placeholder appears (so the secret was really there). If the tool
     cuts or filters: a secret across the cut, and a query that is the secret's first
     characters, which must find nothing
   - the stand-in trace command in the test prints what the real one prints: copy a
     real output's shape (`cfi tool` on a real bundle), don't invent one. An invented
     console header once hid a bug the real output showed at once
   - if it returns text from a file Playwright wrote, check what else is in that file, and
     whether text from the page can be shaped like the file's own layout:
     `error-context.md` opens with instructions to a model and escapes nothing, so
     `savedTrees` reads it by its exact layout, checks its errors against the report's,
     and returns no tree when something doesn't fit
7. **Run it on the real runs.** Add an assertion to `src/realRuns.test.ts`, and look at
   the output yourself with `npm run -s cfi -- tool <bundle> <group> <name> '<json>'`
   on a bundle under `work/bundles/` (built by `cfi bundle`). The made-up bundle shows
   the code works; only a real one shows the output is what a diagnosis needs.
8. **Check every eval case again:** `npm run -s cases -- check --all` (Docker, about 20
   minutes, no model). This file and all it imports are in each case's hash
   (`evals/runner/case.ts`), so any edit here leaves all of them "changed since it was
   checked" and `scripts/check.sh` failing until they're run. Do it once, after the last
   edit, review fixes included.
9. **Mutation-check what you added** (`kit-dev:work-step` step 5): take out the path
   check, the limit or the filter, and see its test fail.
10. **If the tool list, a description or an output's wording changed,** that changes
   what the model sees. Once the agent exists (plan step 4), it counts as a prompt
   change: bump the prompt version, and the paid PR check applies (plan, "The gate").
   Until then, say so in the PR.
