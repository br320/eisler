# Integrator notes

## Pending actions
- After wave 1: the knowledge package was built while the library style was still "Octopart, provisional if
  unreadable". The owner has since replaced Octopart with a documented internal house style (REQUIREMENTS §3).
  Run a follow-up on `packages/knowledge` to make the house style authoritative and complete: line widths per layer,
  pin-1 marking, zero-orientation, assembly-layer content, courtyard, silkscreen, text sizes, naming — every rule
  documented and lint-enforceable. Remove the Octopart import path and "provisional" wording.
- Apply accepted findings from `docs/reviews/plan.md` to specs/contracts before wave 2.
- Wave 4 deploy: owner added (2026-11-28) desktop deployment on this host plus access over Tailscale
  (REQUIREMENTS §4). Give the deploy builder this explicitly; `docs/specs/deploy.md` predates it. At the end, actually
  deploy on this desktop and verify reachability over the tailnet.

## Build state (keep current; used to resume after an interruption)
- Workflow script: `(session-local workflow script, not in the repository)`
  (args: `{wave, features, planReview, followups, extra}`).
- Wave 1 (kicad-core, kicad-runner, store, knowledge): done, verified from root (tsc -b clean, 42 tests).
- Plan revision 2: done.
- Wave 2 (harness, kicad-lib, parts, sim, server, viewers, report + wave-1 follow-ups): done, verified from root (tsc -b clean, 128 tests).
- Plan revision 3: done (docs/notes/wave2-followups.md written, contracts extended, root tsc clean).
- Wave 3 (kicad-sch, kicad-pcb, verification, web + wave-2 follow-ups): done, verified from root (tsc -b clean, 190 tests).
- Wave 4a (app): done, verified from root (tsc -b clean, 197 tests, e2e demo + SIGKILL resume pass).
- Wave 4b (deploy): done. Service installed on this desktop (user systemd unit `eisler`, port 8081, data in
  ~/eisler-data); verified by the integrator: active, enabled, listens on 127.0.0.1 and the Tailscale IP only,
  API 401 without token / 200 with it; root tsc -b clean, 197 tests pass.
- Final owner report: docs/build-report.html (also published as an artifact). Watchdog cron job deleted.
- Build complete 2026-11-28. Nothing is committed to git (owner has not asked). Open owner decisions:
  docs/notes/integrator-open.md and PLAN §12.2.
- 2026-11-28, after the build: owner asked for sign-in with a Claude subscription from the web UI instead of API
  keys. Spec docs/specs/model-login.md; workflow run `wf_1ba31968-6d2` (args wave 5, features ["model-login"]).
  When it lands: verify service + root build, update docs/build-report.html (models section) and republish.
