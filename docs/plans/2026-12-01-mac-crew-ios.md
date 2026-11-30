# Plan: every iOS build, install and iPhone task runs as a Mac crew

Task `lh-mac-crew-plan`, planning scout, 2026-12-01. Plan only: nothing was changed on the Mac, in Paseo or in any repo.

## Bottom line

Route by machine as well as by role: any LH task that builds, installs, hot-reloads or drives the iPhone runs as a crew on Paseo host `mac` (serverId `srv_u6NUp8rCF4XS`), in a Paseo worktree of the Mac's LH checkout, with the brief inlined in its first prompt. Everything else stays on Linux. Before the rule goes live, six one-time Mac gaps must be closed (four need the captain's hands or OK), then one pilot task proves it end to end.

The Mac can already do the work: crews there built and installed Debug builds on the iPhone on 2026-11-28 with no SSH or Terminal.app hop. What made those crews painful, and why use stopped, is the setup around them, not Paseo.

## What was verified (read-only, 2026-12-01)

| Area | State | How checked |
|---|---|---|
| Paseo host `mac` | online, enabled, registered on the Linux daemon over the tailnet (`tcp://100.112.135.59:6767`) | `list_hosts` |
| Providers on the Mac | `claude` available (Claude Code 2.1.326), also codex, agy, ccs-work; opencode unavailable | `paseo --host … provider ls` |
| Profiles on the Mac | none (the Mac's `config.json` has no `agentProfiles`); no Paseo plugins on the Mac | `config.json` keys, `plugin ls` |
| LH project on the Mac | registered (`prj_cb3a18656d8e9315`, `/Users/mrigank/projects/bespoke-healthcare/longitudehealth`) | `project ls` |
| Mac LH main checkout | local `main` at `cb1e9ad1` (2026-10-05), 3 uncommitted Xcode project/Xcode Cloud files; `origin/main` is current (`372e7053`, 2026-12-01) | ssh, git |
| Old Mac worktrees | 5 Paseo worktrees + 2 Claude worktrees from 11-27/28 tasks, all finished | `list_workspaces`, `git worktree list` |
| Disk | **7 GB free, 97% full**; `/tmp/shifu-dd` build caches alone are 8.8 GB | `df`, `du` |
| Sleep | system sleep disabled (0), display sleeps after 10 min; up 23 days | `pmset -g` |
| Xcode | `xcode-select` points at Xcode.app (the old CommandLineTools note is stale); xcodegen, node, InjectionNext present | ssh |
| Phone daemon | `~/.config/shifu-phone/client.env` present; `/health` answers 200 | ssh, curl |
| Signing from a Paseo crew | works: crew `950d6a74` (lh-ready-waits) ran `ios-device.sh debug` from Paseo and installed on the iPhone 15 | `paseo logs` |
| Canvas for Mac crews | merged and live since 2026-11-29 (paseo-firstmate #21, agent-canvas #1): agent-canvas listens on the tailnet (100.101.33.17:6790) and accepts keyed writes from a registered host; the Mac reaches it (403 without a key, as designed). Never used by a real LH Mac crew: all 10 ran with canvas off or unset | `ss`, README, curl from the Mac, `paseo ls -a` |
| Wiki MCP from the Mac | the Mac's Claude has **no MCP servers**; the wiki server (100.98.198.41:8091) is reachable from the Mac but needs its bearer token | `claude mcp list`, curl 401 |
| Superpowers on the Mac | **not installed** (no Claude plugins) | `installed_plugins.json` |
| Claude sandbox on the Mac | **on**, network limited to api.anthropic.com, no extra write paths: past crews saw xcodebuild, simctl and gh blocked and had to re-run unsandboxed | `~/.claude/settings.json`, crew logs |
| GitHub on the Mac | `gh` token **invalid**; `git` uses the macOS keychain helper (fails over ssh; fetch worked from a Paseo crew; push from a crew not verified) | `gh auth status`, crew logs |
| Git-ignored iOS config | the main checkout has only `Debug.local.xcconfig`; fresh worktrees lacked `Demo.local.xcconfig` (so no Demo panel) and `HotReload.local.xcconfig`; nothing copies them into a new worktree | `ls ios/Config` per worktree |
| Server tooling on the Mac | no `supabase`, `deno` or `gitleaks`; no LH env files | ssh |

### Why Mac crews stopped after 2026-11-28 (from their logs)

- The lh-cards-ios crew stopped at once: its brief pointed at plan files under `/home/mrigank/…` and the wiki, and neither exists on the Mac.
- The lh-ready-waits crew could install but could not show the Demo panel: the worktree had no `Demo.local.xcconfig`.
- The lh-hot-reload crew lost time to the sandbox blocking xcodebuild, simctl and gh.
- Nothing in routing named the Mac, so the next dispatches defaulted to Linux crews hopping over SSH.

## Design

### The routing rule

> **Host by task (LH).** A task runs on host `mac` when it must build the iOS app, install it on a device, run hot reload, drive the iPhone (`scripts/dev/phone`), take device screenshots, or archive/upload to TestFlight (upload still needs the captain's OK per build). Everything else runs on this Linux host: server and edge functions, worker, admin and coach dashboards, migrations, staging and prod deploys, wiki-only and planning work, reviews that only read code. The host is chosen per task, after the lane; the lane (planning or contributor) does not change.

Principle: "Developer iteration should be as fast as possible" (Working with agents). On the Mac the build, install, hot reload and phone loop runs locally: no ssh hop, no Terminal.app relay, no copying screenshots back.

### Mixed features (server + iOS)

The LH standing rule (2026-11-28) wants one PR per user-visible feature. Keep one branch and split the work by host, in order:

1. **Linux ship** owns the branch: server, admin, migrations, staging deploy. It pushes the branch and finishes with `DONE: server part on <branch> @ <sha>, ready for iOS`.
2. **Mac ship** (same task id, a second agent, `fm.task` unchanged) makes a Paseo worktree on the Mac from that branch, does the iOS part, builds, installs, verifies on the phone, pushes, and finishes `DONE:`.
3. The first mate opens the one draft PR from Linux (`gh` works there).

A feature that is iOS only is a single Mac ship. A feature whose iOS change is tiny may stay a single Mac ship if the server part needs no deploy tooling; the Mac has no supabase CLI or env files, so any deploy step stays on Linux.

Never run a Linux crew and a Mac crew on the same branch at the same time: hand over by push, one after the other.

Principles: "One responsibility per PR" and the LH rule "build both together"; "Smallest change": no new tooling on the Mac for server work.

### How the first mate dispatches to the Mac

1. Pick the lane as today (`dispatch-routing` §1-2), then the host (the rule above).
2. Profiles: the Mac daemon has none and runs no launch check. Read the lane profile with `list_profiles` on Linux and copy provider, model, mode and thinking exactly into the Mac `create_agent` (as the route-by-profile memory already says).
3. Base: on the Mac the local `main` is stale and dirty, so never fast-forward it. `create_workspace` with `serverId: srv_u6NUp8rCF4XS`, `cwd` the Mac LH checkout, `isolation: worktree`, `mode: branch-off`, `baseBranch: main`, then the brief's first step is `git fetch origin && git reset --hard origin/<base>` inside the new worktree (its own branch, so this is safe). For the iOS half of a mixed feature, the base is the feature branch.
4. Brief: the full brief text in `initialPrompt`, never a path. Inputs from Linux (a plan canvas, a spec) are pasted in, not linked. The canvas section is the normal one; the plugin sends the Mac crew its own keyed canvas commands on start (agent-canvas "Crews on other hosts").
5. Labels: the same as a local crew (`fm.task`, `fm.project`, `fm.shape`, `canvas=on`, `canvas.relay=<first mate id>`, `canvas.strict`, `canvas.nudge`, `canvas.kind`, `fm.notify=plugin`), `notifyOnFinish: false`.
6. Supervision is unchanged: wakes, answers and the page already work for Mac crews. Permissions, stop and archive go through `paseo --host "$(bin/page host-target <agentId>)"` (docs/STATE.md, "Acting on a crew there").
7. Teardown: archive the Mac workspace, and have the crew run `scripts/dev/ios-device.sh clean` before `DONE:` (the disk is the Mac's tightest resource).

### One-time Mac setup (needs the captain)

| # | Gap | Fix | Who |
|---|---|---|---|
| S1 | Disk 97% full | Remove `/tmp/shifu-dd` caches of finished branches and the 7 finished worktrees (archive the 5 Paseo workspaces; remove the 2 Claude worktrees). Frees about 9 GB or more. Never touch the main checkout's 3 uncommitted files. | a cleanup crew on the Mac, on the captain's OK |
| S2 | No wiki on the Mac | Add the wiki MCP to the Mac's Claude user config (same URL, token copied from Linux, never printed) | captain, or a crew on his OK |
| S3 | No superpowers on the Mac | Install the superpowers plugin for the Mac's Claude | captain, or a crew on his OK |
| S4 | Sandbox blocks the build tools | Recommended: keep the sandbox, and give LH worktrees a git-ignored `.claude/settings.local.json` (written by the worktree setup, S6) that excludes `xcodebuild`, `xcrun`, `xcodegen`, `git`, `gh` and `scripts/dev/*` from the sandbox. Simpler alternative: turn the Mac's global sandbox off | captain decides |
| S5 | `gh` signed out | `gh auth login` on the Mac (interactive, his account). Without it, Mac crews push and the first mate opens PRs from Linux, which also works | captain, optional |
| S6 | New worktrees lack the git-ignored iOS config | Put `Demo.local.xcconfig` and `HotReload.local.xcconfig` in the Mac main checkout's `ios/Config/` once (copy from an old worktree that has them), and add a Paseo `worktree.setup` to LH (`paseo.json` + `scripts/dev/worktree-setup.sh`) that copies every `ios/Config/*.local.xcconfig` from the main checkout and writes S4's settings file. Generic, no names in it, works on a Mac-only setup. | one small LH ship, draft PR, captain merges |

Principles: "Tools and skills are generic and live in the repo" and "support a Mac-only setup" (S6); "Cheapest infrastructure that works" (no new machines or services); "Clean up after the work" (S1, teardown).

## Exact text changes

All in paseo-firstmate unless named. One small contributor ship applies them after the captain approves; it reports the diff on its canvas.

1. **`state/decisions.md`, `## Routing`**, new subsection after "Per-task overrides":

   > **Host by task.** A lane says which model; the host says which machine. Default host: this one. LH: a task that builds, installs, hot-reloads or drives the iPhone runs on host `mac` (serverId `srv_u6NUp8rCF4XS`); server, admin, deploys, wiki and planning stay here. A mixed feature is a Linux ship (server, deploy, push) then a Mac ship on the same branch (iOS, verify, push), never both at once. The Mac has no `fm-*` profiles and no launch check: copy the lane profile's settings exactly.

2. **`.claude/skills/dispatch-routing/SKILL.md`**, new section between §4 and §5, "4b. Host":

   > Read `## Routing` → "Host by task" in `state/decisions.md`. For a Mac task: pass `serverId` to `create_workspace` and `create_agent`; `cwd` is the project's path on that host (`paseo --host <target> project ls`); never fast-forward the remote base checkout, the crew resets its own worktree to `origin/<base>` as its first step; the brief goes in `initialPrompt` in full; copy the lane profile from the local `list_profiles` because the remote daemon has none. Teardown and permissions use `paseo --host` (docs/STATE.md, "Acting on a crew there").

   And in §4 add: "A remote host's base checkout is never touched from here."

3. **`.claude/skills/writing-briefs/SKILL.md`**, after the absolute-paths paragraph:

   > A crew on another host cannot read this machine's files. Its brief carries every input inline (plan text, the relevant canvas sections), names only paths on its own host, and asks for no deliverable file here.

4. **`state/projects/longitudehealth/conventions.md`**, Standing rules, new line:

   > 2026-12-01 (captain): every iOS build, install, hot reload, TestFlight archive and iPhone drive runs as a crew on Paseo host `mac`, in a Paseo worktree of `/Users/mrigank/projects/bespoke-healthcare/longitudehealth`. On the Mac run `scripts/dev/ios-device.sh` and `scripts/dev/phone` directly, no ssh. First step in the worktree: `git fetch origin && git reset --hard origin/<base>`. Last step: `scripts/dev/ios-device.sh clean`. Never touch the main checkout or its uncommitted files. Linux crews do not build or drive the phone any more.

   Also update the 2026-11-26 iPhone line from `phone-ad.sh` to `scripts/dev/phone` (the wiki's current how-to).

5. **First-mate memory**: retire `lh-ios-sim-access` (simulator is off and `xcode-select` now points at Xcode) and point it at the conventions line.

6. **LH repo** (via the S6 ship, draft PR): `paseo.json` with `worktree.setup`, `scripts/dev/worktree-setup.sh`, and one line in `docs/runbooks/ios-shifu-staging.md`: "Paseo worktrees get the local xcconfigs from the main checkout automatically." `AGENTS.md` needs no change (it is host-agnostic). Fixing its stale `Docnition Staging` scheme name is out of scope.

7. **Wiki** (personal vault, needs the captain's OK to write): edit `shifu/today/how-to/iOS Build, Install and Devices.md` with a short "Who runs it" section (Mac crews, how they are started, the worktree setup) once the pilot passes and S6 is merged; until then a plan-folder note `shifu/plans/2026-11-lite-onboarding/Lite Onboarding — Mac Crews.md`. The 2026-11-30 note's "Mac access: ssh …" line in "Driving the Real iPhone" stays as the fallback for Linux tools.

## Order of work

1. Captain approves this plan and answers S4 (sandbox) and S5 (gh).
2. Captain does S2 and S3 (or OKs a crew to), and OKs S1.
3. S1 cleanup crew on the Mac.
4. Text-change ship (changes 1-5 here).
5. S6 LH ship (change 6), draft PR, captain merges.
6. **Pilot** (below).
7. Wiki write (change 7) after the pilot passes.

## Pilot (one task proves it)

A small real iOS-only task, or if none is queued, "install main's latest Debug build on the iPhone and screenshot Home", dispatched by the first mate on host `mac` with the new rules. It passes when all of these hold:

- The canvas updates live on the LH page and an ask on it is answered through the normal relay.
- The crew reads the wiki (S2) and names a superpowers skill it used (S3).
- The worktree had `Demo.local.xcconfig` without the crew asking (S6), and the Demo panel shows.
- `ios-device.sh debug` installs and `scripts/dev/phone` takes a screenshot, with no sandbox retry (S4).
- The crew pushes its branch (proves git push from a Paseo crew), finishes `DONE:` with a `Wiki:` line, the first mate gets the plugin wake, runs `ios-device.sh clean` and archives the Mac workspace.
- The crew reports its slowest step (Principles: developer iteration).

## Not verified

- `git push` from a Paseo crew on the Mac (fetch worked; push over the keychain helper should work in the GUI session but was not seen).
- A real LH Mac crew writing a canvas (proven only on a throwaway setup before the 2026-11-29 merge).
- Whether Paseo's `worktree.setup` exposes the main checkout's path to the script; if not, the script finds it with `git worktree list` (first entry).
- What uses the Mac's CPU (load 6-12 with syspolicyd and mediaanalysisd high); builds may be slower than measured.
- Behaviour after a Mac reboot (phone daemon, Paseo app). The Paseo daemon there is started by the desktop app, so it needs a logged-in session.
- The Mac daemon answered remote listings without a credential (from the fm-remote-crews review): anyone on the tailnet can likely drive its agents. Not in scope here; worth a separate look.
