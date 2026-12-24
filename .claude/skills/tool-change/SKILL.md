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
   `LIMITS.resultChars`. Don't call `redact` yourself and don't return around
   `runTool`. Add a limit to `LIMITS` for anything that can grow (lines, matches,
   bytes), and say in the cut text how to ask for the rest.
5. **A problem the model can fix is a `ToolProblem`,** shown to it as an error result
   that says what to do next (which attempts have a trace, which files the diff
   changes). Anything else is a bug and throws.
6. **Tests, in `src/agent/tools.test.ts`** (made-up bundle, stand-in trace command):
   - what it returns, exactly, for the usual case and each input
   - each `ToolProblem`
   - if it takes a path: add the tool to the escape cases (`../`, an absolute path, a
     symlink out of the bundle), and check the error holds none of the outside file
   - add a call to the planted-secret test, with the secret somewhere the tool reads,
     and assert the placeholder appears (so the secret was really there)
   - if it returns text from a file Playwright wrote, check what else is in that file:
     `error-context.md` opens with instructions to a model, and only its YAML block is
     returned
7. **Run it on the real runs.** Add an assertion to `src/realRuns.test.ts`, and look at
   the output yourself with `npm run -s cfi -- tool <bundle> <group> <name> '<json>'`
   on a bundle under `work/bundles/` (built by `cfi bundle`). The made-up bundle shows
   the code works; only a real one shows the output is what a diagnosis needs.
8. **Mutation-check what you added** (`kit-dev:work-step` step 5): take out the path
   check, the limit or the filter, and see its test fail.
9. **If the tool list, a description or an output's wording changed,** that changes
   what the model sees. Once the agent exists (plan step 4), it counts as a prompt
   change: bump the prompt version, and the paid PR check applies (plan, "The gate").
   Until then, say so in the PR.
