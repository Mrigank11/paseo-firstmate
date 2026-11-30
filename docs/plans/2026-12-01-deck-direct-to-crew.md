# Deck: direct-to-crew page actions

Spec: the approved plan canvas (state/tasks/deck-direct-to-crew/canvas.final.tsx). Size M, five steps, one switch.

**Rule:** whoever asked gets the answer. A crew's canvas question goes to the crew; a first-mate (registry) ask and a plain comment go to the first mate. Shift on a pick flips it. A comment starting `@crew` / `@fm` routes itself (`crew:` / `fm:` if Lavish strips the `@`). All behind `direct: on` in `state/decisions.md`; absent or `off` means today's path, byte for byte.

## Steps (tests first for each)

1. **Direct lane** (`server/direct.ts`, runtime, relay). Pure `decideRoute` + `parseRoutePrefix` + `directSwitchOn`. Runtime `ingest` routes each new inbox entry: to the crew (canvas pick via agent-canvas `/api/fm/deliver`; anything else as a steer to the crew agent) or to the first mate as before. Crew gone, permission pending, offline host, or a failed send fall back to the first mate, with a note on the line. A crew-delivered entry is marked delivered with `route: "crew"`; the first mate is not woken, and its next message starts with an "already delivered, FYI" block.
2. **Route by who asked; the click carries Shift.** The option click sends `shift: true` in its prompt data; the server recomputes the route (never trusts the page).
3. **Route tags** on every option row: `→ crew` (blue) / `→ first mate` (amber), hover/focus brightens, Shift held swaps live (CSS on `html.fd-shift`), reasons in words when the crew cannot take it (`crew gone`, `permission pending`) and Shift does nothing then.
4. **Comments:** the line under each card (where it goes, how to flip it) and the chip `crew has it`.
5. **Bounce line** in the crew's steer ("outside your brief: end with `BLOCKED: out-of-scope`"), docs (OVERVIEW, STATE), the demo.

Not built (not in the approved five): the log-only trial, a "Sent to crew" stage, closing registry asks from the plugin.
