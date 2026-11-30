# CLAUDE.md

Redline is a live slide editor where Claude agents can only suggest edits and people accept or reject them. `mvp_spec.md` is the spec for the first version.

## Commands

- `npm run dev` runs the app at http://localhost:4321
- `npm test` runs the tests
- `npm run lint` checks style and types

## Code style

- TypeScript, formatted with Prettier defaults and linted with typescript-eslint's recommended rules. Run `npm run lint` before you finish.
- Keep it simple. Plain functions, clear names, no clever tricks.
- No abstractions for things we don't need yet.
- Only comment on why, not what.
- If your change leaves dead code behind, delete it.

## Rules

- Agents only suggest. Nothing an agent does should change the deck directly.
- Every deck change goes through a Yjs transaction.
- Use the one renderer for everything.

## Before you say it's done

- Add a test for anything that changes behavior.
- Run `npm test` and `npm run lint`.
- If something's unclear, ask.
