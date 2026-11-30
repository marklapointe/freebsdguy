# Agent instructions for MDWeb

Read [AGENTS_START_HERE.md](AGENTS_START_HERE.md) for the product itself
(architecture, FreeBSD test host, `npm run build` / `npm test` before a
submission). This file is the process every agent (Cursor, Claude Code,
OpenCode) follows before it changes anything in this repository.

## Before the first edit of a session

The fleet skills live in the checkout at `~/git/skills`
(`revytechinc/skills`). Override the location with `PREFLIGHT_SKILLS` if
yours is elsewhere. A missing checkout is a stop, not a reason to skip
the gate.

1. Refresh that checkout, and confirm the command exits 0:

   ```sh
   sh "${PREFLIGHT_SKILLS:-$HOME/git/skills}/update.sh"
   ```

   In Cursor, the `sessionStart` hook runs the same sync; still confirm it
   succeeded (exit 0, or a fresh `ok` status) before editing.

2. Run the preflight from that just-synced checkout against this
   repository, and confirm it exits 0:

   ```sh
   PREFLIGHT_REPO="$(git rev-parse --show-toplevel)" &&
     PREFLIGHT_REPO="$PREFLIGHT_REPO" \
     sh "${PREFLIGHT_SKILLS:-$HOME/git/skills}/skills/agent-session-preflight/scripts/preflight.sh"
   ```

3. Read the skills that match the task, at least `red-green-tdd` and
   `testing-standard` under the skills checkout.
4. If the sync or the preflight fails, say so and stop. Do not work around
   it, and do not skip hooks.

## Rules for every change

- Red, then green, then refactor: a failing test first, then the minimum
  code. `npm test` (Vitest unit tests) and `npm run build` may run in this
  checkout, including on a development workstation.
- Do not run the FreeBSD package-regression suite
  (`npm run regression:freebsd`, or anything against the hosts named in
  [AGENTS_START_HERE.md](AGENTS_START_HERE.md)) on a development
  workstation. That suite runs only on the FreeBSD test host described
  there.
- Work on a branch (`agent/<topic>`), never directly on `main`. Every
  change goes through a pull request and the review gate: run
  `review-and-record` (from `~/.local/bin`, installed by
  `revytechinc/skills`) over the staged diff, then `git commit`.
- The commit author must be the fleet owner identity in
  `~/git/skills/owner-identity` (currently Mark LaPointe
  `<mark@cloudbsd.org>`), with no tool trailers (`Co-authored-by`,
  `Generated with`, and the like). The hook `require-author-identity`
  enforces this. Never use `--no-verify`, `-n`, or change `core.hooksPath`.
- Never commit secrets. `.gitignore` ignores `*.secret` and `*.secret.*`
  (including `jwt.secret` and rotation leftovers such as `jwt.secret.bak`).
  The commit gate's gitleaks scan is what refuses a staged secret, including
  a file already tracked or added with `-f`.
- Put the OpenProject Track ticket number in the commit subject, for
  example `(#1234)`. The number is the ticket at
  https://track.cloudbsd.org, not a GitHub issue number.
