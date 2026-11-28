# Working rules for agents building Eisler

Read `docs/REQUIREMENTS.md` first, then `docs/PLAN.md`, then the spec for your feature in `docs/specs/`.

## One feature, one owner
- You own exactly one feature and the directories your spec lists. Do not edit files outside them.
- `packages/contracts` is shared. Only the integrator edits it. If you need a change there, write the request to
  `docs/contract-requests/<your-feature>.md` (what, why, proposed type) and code against a local adapter meanwhile.
- If another feature's code looks wrong, do not fix it. Write it to `docs/notes/<your-feature>.md` under
  "Issues for other owners".
- Root files (`package.json`, `tsconfig.base.json`, `AGENTS.md`, `docs/PLAN.md`, `docs/REQUIREMENTS.md`) belong to
  the integrator. Add dependencies only to your own package's `package.json`.
- Do not run `git commit`, `git stash`, `git checkout` or anything that changes git state. Others share the tree.
- Do not run `npm install` at the repo root while others work; run `npm install -w <your-package>` only if you need
  a new dependency, and say so in your notes.

## Leave context for others
Keep `docs/notes/<your-feature>.md` current. It must let someone who has never seen your code use and extend it:
what exists, the public API with one example each, decisions and why, what is unfinished, known limits.
Record facts you had to discover (KiCad format details, pi durable behaviour) so nobody rediscovers them.

## Spend time on progress
- Build the working path end to end first, then harden.
- Tests: a small number that would catch real breakage. For file tooling that means round trips on real KiCad 10
  files and acceptance by `bin/kicad-cli`. No exhaustive unit matrices, no tests of trivial getters, no snapshot
  farms. If a test takes more than a few minutes to get working and guards nothing important, drop it and note why.
- If you are blocked for more than a few attempts on one approach, stop, write down what you tried, pick the
  simplest alternative, and move on.
- Do not gold-plate. Do not add features your spec does not ask for; note ideas instead.

## Engineering standards
- TypeScript, ESM, strict mode, Node >= 24. Put `~/.local/node-v26.13.1-linux-x64/bin` first on PATH.
- No `any` in public APIs. Errors carry enough context to act on. No silent fallbacks that hide a failed check.
- KiCad: always `bin/kicad-cli` / `bin/kicad-python` (KiCad 10). The Flatpak sandbox cannot see `/tmp`; use a
  directory under the repo (e.g. `<package>/.tmp/`, git-ignored) for scratch files.
- Tools that modify design or library files must be idempotent: running the same call twice leaves the same result.
- Write code a professional would sign. Clear names, short functions, comments only where the reason is not obvious.

## When you finish
Report: what you built, what you verified and how (commands and results), what is not done, and anything the
integrator must decide. State failures plainly.
