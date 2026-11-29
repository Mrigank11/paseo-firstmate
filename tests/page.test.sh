#!/usr/bin/env bash
# Tests for bin/page. Needs bash, jq, node. Uses a temp FIRSTMATE_ROOT and fake lavish-axi / paseo on PATH.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
P="$HERE/bin/page"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/fakebin" "$T/root/state"
export FIRSTMATE_ROOT="$T/root"
export FAKE_LOG="$T/fake.log"
export FAKE_PLUGIN_STATUS=running
export PASEO_AGENT_ID=agent-fm-1
export PAGE_VERIFY_SECS=3 PAGE_INSTALL_WAIT=6
export STAGE_AGENTS_JSON="$T/no-agents.json"; echo '[{"id":"crew-9","task":"scout-1","status":"running","archived":false,"createdAt":null,"lastActivityAt":null,"pending":0}]' >"$T/no-agents.json"
unset LAVISH_AXI_PORT LAVISH_AXI_STATE_DIR LAVISH_AXI_BIN FIRSTMATE_LABEL
export PASEO_HOME="$T/paseo-home-default"  # never read the live ~/.paseo settings (lavishBin)
pass=0; fail=0
ok()  { echo "PASS $1"; pass=$((pass+1)); }
bad() { echo "FAIL $1 ${2:-}"; fail=$((fail+1)); }
eq()  { if [[ "$1" == "$2" ]]; then ok "$3"; else bad "$3" "(got '$1', want '$2')"; fi; }

cat >"$T/fakebin/lavish-axi" <<'F'
#!/usr/bin/env bash
echo "lavish-axi $* port=${LAVISH_AXI_PORT:-} sdir=${LAVISH_AXI_STATE_DIR:-}" >>"$FAKE_LOG"
case "$1" in
  reply) cat >>"$FAKE_LOG"; echo >>"$FAKE_LOG"; echo "status: sent" ;;
  *) printf 'session:\n  file: %s\n  url: "http://fake.test:4390/session/abc123"\n  status: opened\nnext_step: "run poll"\n' "$1" ;;
esac
F
cat >"$T/fakebin/paseo" <<'F'
#!/usr/bin/env bash
echo "paseo $*" >>"$FAKE_LOG"
if [[ "$1" == --home ]]; then shift 2; fi
# other hosts: FAKE_HOSTS is `host ls`; FAKE_REMOTE_AGENTS (started by this daemon) and FAKE_FOREIGN_AGENTS (by another
# one) live on FAKE_REMOTE_TARGET, so this daemon does not know them
host="" prev=""; for a in "$@"; do [[ "$prev" == --host ]] && host="$a"; prev="$a"; done
if [[ "$1 $2" == "host ls" ]]; then echo "${FAKE_HOSTS:-[]}"; exit 0; fi
aid=""; [[ "$1" != inspect ]] || aid="$2"; [[ "$1 $2" != "agent update" ]] || aid="$3"
remote=0; [[ -n "$aid" && " ${FAKE_REMOTE_AGENTS:-} ${FAKE_FOREIGN_AGENTS:-} " == *" $aid "* ]] && remote=1
if [[ -n "$host" ]]; then
  if [[ " $* " == *" --home "* ]]; then echo "error: Choose either --home or --host, not both." >&2; exit 1; fi
  if [[ -n "$aid" ]]; then
    [[ $remote -eq 1 && "$host" == "${FAKE_REMOTE_TARGET:-}" ]] || { echo "agent not found: $aid" >&2; exit 1; }
    [[ "$1" != inspect ]] || echo '{"Archived":false,"ArchivedAt":null}'
  elif [[ "$1" == ls && "$host" == "${FAKE_REMOTE_TARGET:-}" ]]; then
    for pair in "srv_local:${FAKE_REMOTE_AGENTS:-}" "srv_other:${FAKE_FOREIGN_AGENTS:-}"; do
      for a in ${pair#*:}; do jq -cn --arg id "$a" --arg s "${pair%%:*}" '{id:$id,status:"running",labels:{"fm.task":"scout-1","paseo.parent-server-id":$s}}'; done
    done | jq -cs .
  else echo '[]'; fi
  exit 0
fi
if [[ $remote -eq 1 ]]; then echo "agent not found: $aid" >&2; exit 1; fi
case "$1 $2" in
  "plugin ls")
    if [[ -n "${FAKE_PLUGINS_DISABLED:-}" ]]; then echo "error: plugins are disabled" >&2; exit 1; fi
    case "${FAKE_PLUGIN_STATUS:-running}" in
      missing) echo '[{"id":"other","status":"running"}]' ;;
      installable) if [[ -f "$FAKE_INSTALLED" ]]; then echo '[{"id":"firstmate-deck","status":"running"}]'; else echo '[]'; fi ;;
      *) printf '[{"id":"other","status":"running"},{"id":"firstmate-deck","status":"%s"}]\n' "$FAKE_PLUGIN_STATUS" ;;
    esac ;;
  "plugin install") if [[ -n "${FAKE_PLUGINS_DISABLED:-}" ]]; then echo "error: plugins are disabled" >&2; exit 1; fi; : >"$FAKE_INSTALLED" ;;
  "plugin reload") : ;;
  "agent update") : ;;
  "daemon config")
    if [[ -n "${FAKE_DAEMON_DOWN:-}" ]]; then echo "error: daemon not running" >&2; exit 1; fi
    case "$3" in
      get) if [[ -f "$FAKE_PROFILES" ]]; then jq -n --slurpfile v "$FAKE_PROFILES" '{set:true,value:$v[0]}'; else echo '{"set":false}'; fi ;;
      set) printf '%s' "$5" >"$FAKE_PROFILES" ;;
    esac ;;
  "daemon reload") : ;;
esac
if [[ "$1" == inspect ]]; then
  case " ${FAKE_UNKNOWN_AGENTS:-} " in *" $2 "*) echo "agent not found: $2" >&2; exit 1 ;; esac
  case " ${FAKE_ARCHIVED_AGENTS:-} " in *" $2 "*) echo '{"Archived":true,"ArchivedAt":"2026-10-21T00:00:00Z"}'; exit 0 ;; esac
  echo '{"Archived":false,"ArchivedAt":null}'; exit 0
fi
if [[ "$1" == ls ]]; then cat "$FAKE_LS" 2>/dev/null || echo '[]'; fi
F
cat >"$T/fakebin/npm" <<'F'
#!/usr/bin/env bash
echo "npm $* (cwd $PWD)" >>"$FAKE_LOG"
F
chmod +x "$T/fakebin/"*
export FAKE_PROFILES="$T/profiles.json" FAKE_INSTALLED="$T/installed" FAKE_LS="$T/ls.json"
export PATH="$T/fakebin:$PATH"

# A stand-in for the plugin: once bin/page has reset a page to listener=pending, answer like the real plugin would.
sim_plugin() { # project listener pluginRoot lavishPort(json: "4387" | null)
  local f="$T/root/state/projects/$1/page.json"
  (
    for _ in $(seq 1 60); do
      if [[ -f "$f" && "$(jq -r .listener "$f" 2>/dev/null)" == pending ]]; then
        jq --arg l "$2" --arg r "$3" --argjson p "$4" '.listener=$l | .pluginRoot=$r | .lavishPort=$p | .lavishStateDir=null | .listenerDetail=(if $l=="ok" then null else "sim detail" end)' "$f" >"$f.sim" && mv "$f.sim" "$f"
        break
      fi
      sleep 0.1
    done
  ) >/dev/null 2>&1 &
  SIM=$!
}
go() { # start a page with a plugin stand-in that answers ok
  local p="$1"; shift
  sim_plugin "$p" ok "$T/root" null
  "$P" start "$p" "$@" 2>>"$T/go.err"; local rc=$?
  end_sim; return $rc
}
end_sim() { kill "$SIM" 2>/dev/null; wait "$SIM" 2>/dev/null; true; }

# ---- start: scaffold + render + open + page.json ----
out="$(go demo --repo /tmp/some-repo --title "Demo project")"
PROJ="$T/root/state/projects/demo"
eq "$(jq -r .project <<<"$out")" demo "start prints the project"
eq "$(jq -r .url <<<"$out")" "http://fake.test:4390/session/abc123" "start prints the lavish url"
eq "$(jq -r .page <<<"$out")" "$PROJ/page.html" "default page path"
[[ -f "$PROJ/page.html" && ! -f "$PROJ/page.live.js" ]] && ok "start renders the page, with no files beside it" || bad "start renders the page"
eq "$(jq -c '[.title,.repo,(.sections|length)]' "$PROJ/project.json")" '["Demo project","/tmp/some-repo",5]' "project.json scaffolded"
for s in endpoints flags code decisions how; do [[ -s "$PROJ/sections/$s.md" ]] || bad "stub $s"; done; ok "five section stubs"
eq "$(jq -r '[.session,.lavishUrl]|join(" ")' "$PROJ/page.json")" "open http://fake.test:4390/session/abc123" "page.json session open + url"
grep -q "Demo project" "$PROJ/page.html" && ok "page title rendered" || bad "page title rendered"

# ---- idempotent: sections and edits survive, no reopen flag ----
echo "- my note" >>"$PROJ/sections/flags.md"
: >"$FAKE_LOG"
go demo >/dev/null
grep -q "my note" "$PROJ/sections/flags.md" && ok "second start keeps section edits" || bad "second start keeps section edits"
eq "$(jq -r .title "$PROJ/project.json")" "Demo project" "second start keeps the title"
grep -q -- "--reopen" "$FAKE_LOG" && bad "no --reopen unless asked" || ok "no --reopen unless asked"
go demo --reopen >/dev/null
grep -q -- "--reopen" "$FAKE_LOG" && ok "--reopen is passed through" || bad "--reopen is passed through"

# ---- custom page path ----
go other --page "$T/elsewhere/other.html" >/dev/null
[[ -f "$T/elsewhere/other.html" ]] && ok "--page renders to the given path" || bad "--page renders to the given path"
eq "$(jq -r .page "$T/root/state/projects/other/project.json")" "$T/elsewhere/other.html" "--page recorded in project.json"
go Bad_Name >/dev/null 2>&1 && bad "bad slug refused" || ok "bad slug refused"
go rel --page relative.html >/dev/null 2>&1 && bad "relative --page refused" || ok "relative --page refused"

# ---- note ----
"$P" note demo decisions "Use Lavish polling" >/dev/null
grep -qE -- '^- [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} Use Lavish polling$' "$PROJ/sections/decisions.md" && ok "note appends a dated line" || bad "note appends a dated line"
"$P" note demo newsec "fresh" >/dev/null
grep -q "fresh" "$PROJ/sections/newsec.md" && ok "note creates the section file" || bad "note creates the section file"
"$P" note nope how "x" >/dev/null 2>&1 && bad "note on unknown project fails" || ok "note on unknown project fails"

# ---- reply marks delivered, unanswered comments answered ----
now=2026-10-21T10:00:00Z
{
  echo '{"id":"c1","at":"'$now'","project":"demo","target":"page","text":"one","prompt":{},"delivered":true,"answered":false}'
  echo '{"id":"c2","at":"'$now'","project":"demo","target":"endpoints","text":"two","prompt":{},"delivered":false,"answered":false}'
  echo '{"id":"c3","at":"'$now'","project":"demo","target":"t-x","text":"three","prompt":{},"delivered":true,"answered":true}'
} >"$PROJ/inbox.jsonl"
: >"$FAKE_LOG"
msg="$("$P" reply demo "Done, see the new row")"
grep -q "lavish-axi reply $PROJ/page.html --agent-reply-file -" "$FAKE_LOG" && ok "reply calls lavish-axi reply with the file on stdin" || bad "reply calls lavish-axi reply"
grep -q "Done, see the new row" "$FAKE_LOG" && ok "reply text reaches lavish" || bad "reply text reaches lavish"
eq "$(jq -r '[.id,.delivered,.answered]|join(":")' "$PROJ/inbox.jsonl" | paste -sd' ')" "c1:true:true c2:false:false c3:true:true" "only delivered comments are marked answered"
eq "$(wc -l <"$PROJ/inbox.jsonl")" 3 "inbox keeps every line"
grep -q "1 comment" <<<"$msg" && ok "reply reports the count" || bad "reply reports the count" "$msg"
printf 'from stdin\nsecond line' | "$P" reply demo - >/dev/null
grep -q "second line" "$FAKE_LOG" && ok "reply - reads stdin" || bad "reply - reads stdin"
"$P" reply nope "x" >/dev/null 2>&1 && bad "reply to unknown project fails" || ok "reply to unknown project fails"
# T12: --task answers only the comments on those tasks; without it the note names every task a reply touches
cp "$PROJ/inbox.jsonl" "$PROJ/inbox.keep"
{
  echo '{"id":"d1","at":"'$now'","project":"demo","target":"t-aa#a1","text":"one","prompt":{},"delivered":true,"answered":false}'
  echo '{"id":"d2","at":"'$now'","project":"demo","target":"t-bb","text":"two","prompt":{},"delivered":true,"answered":false}'
} >"$PROJ/inbox.jsonl"
"$P" reply demo "only aa" --task aa >/dev/null
eq "$(jq -r '[.id,.answered]|join(":")' "$PROJ/inbox.jsonl" | paste -sd' ')" "d1:true d2:false" "T12: reply --task answers only that task's comments"
sed -i 's/"answered":true/"answered":false/' "$PROJ/inbox.jsonl"
note="$("$P" reply demo "all" 2>&1 >/dev/null)"
grep -q "2 targets (aa, bb)" <<<"$note" && ok "T12: a reply without --task names the tasks it answers" || bad "T12: reply scope note" "$note"
eq "$(jq -r '[.id,.answered]|join(":")' "$PROJ/inbox.jsonl" | paste -sd' ')" "d1:true d2:true" "...and without --task still answers every delivered comment"
mv "$PROJ/inbox.keep" "$PROJ/inbox.jsonl"

# ---- status: listener, banner, last render, the plugin's root, undelivered ----
jq '.lastRender=(now-45|todate) | .banner="First mate unreachable, 1 comment queued" | .listener="ok" | .pluginRoot=$r' --arg r "$T/root" "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
st="$("$P" status)"
grep -q "^PROJECT" <<<"$st" && ok "status has a header" || bad "status has a header"
for col in LISTENER BANNER RENDERED "PLUGIN ROOT" UNDELIVERED DRIFT; do grep -q "$col" <<<"$st" && ok "status column $col" || bad "status column $col" "$st"; done
grep -E "^demo +[^ ]+ +open +ok +First mate unreachable, 1 comment queued +[0-9]+s ago +$T/root +1 +0 +- +running +http://fake.test:4390/session/abc123" <<<"$st" >/dev/null && ok "status row: session, listener, banner, age, root, undelivered, plugin, url" || bad "status row" "$st"
cp "$T/root/state/fleet.json" "$T/fleet.pre-drift" 2>/dev/null || echo '{"version":2,"tasks":[]}' >"$T/fleet.pre-drift"
echo '{"version":2,"tasks":[{"id":"drifted","intent":"x","shape":"ship","state":"queued","project":"demo","asks":[]}]}' >"$T/root/state/fleet.json"
echo '[{"id":"ag-d","task":"drifted","status":"running","archived":false,"createdAt":"2026-10-24T10:00:00Z","lastActivityAt":null,"pending":0}]' >"$T/agents-drift.json"
dst="$(STAGE_AGENTS_JSON="$T/agents-drift.json" "$P" status demo 2>"$T/drift.err")"
grep -E "^demo .* +1 +- +running" <<<"$dst" >/dev/null && ok "status: DRIFT counts a queued task that has a running agent" || bad "status DRIFT" "$dst"
grep -q "drift: drifted" "$T/drift.err" && ok "...and names the drifted task on stderr" || bad "drift stderr" "$(cat "$T/drift.err")"
cp "$T/fleet.pre-drift" "$T/root/state/fleet.json"
grep -q "^other" <<<"$st" && ok "status lists every project" || bad "status lists every project"
eq "$("$P" status demo | wc -l)" 2 "status <project> shows one row"
jq '.pluginRoot="/somewhere/else"' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
"$P" status demo | grep -q "/somewhere/else (NOT this checkout)" && ok "status flags a plugin root that is not this checkout" || bad "status flags a foreign plugin root"

# ---- heal ----
: >"$FAKE_LOG"
"$P" heal | grep -q "nothing to do" && ok "heal leaves a running plugin alone" || bad "heal leaves a running plugin alone"
grep -q "plugin reload" "$FAKE_LOG" && bad "no reload when running" || ok "no reload when running"
FAKE_PLUGIN_STATUS=failed "$P" heal | grep -q "reloaded" && ok "heal reports the reload" || bad "heal reports the reload"
grep -q "paseo plugin reload firstmate-deck" "$FAKE_LOG" && ok "heal reloads a failed plugin" || bad "heal reloads a failed plugin"
PASEO_HOME=/x/home FAKE_PLUGIN_STATUS=failed "$P" heal >/dev/null
grep -q "plugin reload firstmate-deck --home /x/home" "$FAKE_LOG" && ok "heal pins --home to PASEO_HOME" || bad "heal pins --home"
jq '.session="open" | .lastRender=(now-600|todate)' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
: >"$FAKE_LOG"
"$P" heal | grep -q "had not rendered for over 120s (demo)" && ok "heal reloads a running plugin that stopped rendering an open page" || bad "heal stalled plugin"
grep -q "plugin reload firstmate-deck" "$FAKE_LOG" && ok "...with a real reload" || bad "stalled heal reloads"
jq '.lastRender=(now-5|todate)' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
"$P" heal | grep -q "nothing to do" && ok "a recently rendered page is not stalled" || bad "fresh render is not stalled"
FAKE_PLUGIN_STATUS=missing "$P" heal | grep -q "bin/page install" && ok "heal points a missing plugin at install" || bad "heal missing"

# ---- render ----
"$P" render demo --out "$T/out.html" >/dev/null
[[ -f "$T/out.html" ]] && ok "render --out" || bad "render --out"

# ---- claim ----
rm -f "$T/root/state/firstmate.json"
msg="$(PASEO_AGENT_ID= "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "PASEO_AGENT_ID is empty" <<<"$msg" && ok "claim refuses without PASEO_AGENT_ID, with a clear message" || bad "claim refuses without PASEO_AGENT_ID" "$msg"
[[ ! -e "$T/root/state/firstmate.json" ]] && ok "...and writes nothing" || bad "refused claim wrote a file"
: >"$FAKE_LOG"
msg="$(PASEO_AGENT_ID=agent-elsewhere FAKE_UNKNOWN_AGENTS=agent-elsewhere "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "is not on this Paseo daemon" <<<"$msg" && ok "claim refuses an agent that is not on this daemon" || bad "claim refuses a foreign agent" "$msg"
[[ ! -e "$T/root/state/firstmate.json" ]] && ! grep -q "agent update" "$FAKE_LOG" && ok "...and neither writes a claim nor touches any label" || bad "foreign claim had side effects"
msg="$(PASEO_AGENT_ID=agent-old FAKE_ARCHIVED_AGENTS=agent-old "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "is archived" <<<"$msg" && ok "claim refuses an archived agent" || bad "claim refuses an archived agent" "$msg"
echo '[{"id":"agent-fm-1","status":"idle"},{"id":"old-fm","status":"idle"},{"id":"older-fm","status":"closed"}]' >"$FAKE_LS"
: >"$FAKE_LOG"
"$P" claim >/dev/null
eq "$(jq -r .agentId "$T/root/state/firstmate.json")" agent-fm-1 "claim writes state/firstmate.json with the caller's agent id"
eq "$(jq -r '.claimedAt | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T")' "$T/root/state/firstmate.json")" true "claim records claimedAt"
ls "$T/root/state/" | grep -q 'firstmate.json.' && bad "no temp file left behind" || ok "no temp file left behind"
grep -q "paseo agent update agent-fm-1 --label firstmate=true" "$FAKE_LOG" && ok "claim labels the caller" || bad "claim labels the caller"
grep -q "paseo agent update old-fm --label firstmate=superseded" "$FAKE_LOG" && grep -q "paseo agent update older-fm --label firstmate=superseded" "$FAKE_LOG" && ok "claim demotes every other labelled agent" || bad "claim demotes the others"
grep -q "agent update agent-fm-1 --label firstmate=superseded" "$FAKE_LOG" && bad "claim never demotes itself" || ok "claim never demotes itself"
PASEO_AGENT_ID=agent-fm-2 "$P" claim >/dev/null
eq "$(jq -r .agentId "$T/root/state/firstmate.json")" agent-fm-2 "a later claim replaces the earlier one"
PASEO_AGENT_ID=agent-fm-1 "$P" claim >/dev/null
rm -f "$FAKE_LS"

# ---- start claims first ----
rm -f "$T/root/state/firstmate.json"
PASEO_AGENT_ID=agent-fm-9 go claimdemo >/dev/null
eq "$(jq -r .agentId "$T/root/state/projects/claimdemo/claim.json")" agent-fm-9 "start claims the new page first"
[[ ! -e "$T/root/state/firstmate.json" ]] && ok "...and leaves the checkout-wide claim alone" || bad "start wrote the checkout-wide claim"
rm -f "$T/root/state/firstmate.json"
PASEO_AGENT_ID= go refused >/dev/null 2>&1 && bad "start without PASEO_AGENT_ID refused" || ok "start without PASEO_AGENT_ID refused"
[[ ! -d "$T/root/state/projects/refused" ]] && ok "...before scaffolding anything" || bad "refused start scaffolded"

# ---- crew can never become the first mate (C2) ----
cp "$T/root/state/fleet.json" "$T/fleet.keep" 2>/dev/null || true
cat >"$T/root/state/fleet.json" <<'J'
{"version":2,"tasks":[{"id":"scout-1","intent":"x","shape":"scout","state":"active"}]}
J
echo '{"id":"old-crew","intent":"x","shape":"ship","status":"done","agentId":"crew-archived"}' >"$T/root/state/fleet-archive.jsonl"
echo '{"agentId":"agent-fm-1","claimedAt":"2026-10-21T00:00:00Z"}' >"$T/root/state/firstmate.json"
: >"$FAKE_LOG"
msg="$(PASEO_AGENT_ID=crew-9 "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "agent crew-9 is crew on task scout-1; only the first mate may claim" <<<"$msg" && ok "claim refuses an agent that is crew on a live task" || bad "claim refuses live crew" "$msg"
eq "$(jq -r .agentId "$T/root/state/firstmate.json")" agent-fm-1 "...the real claim is untouched"
grep -q "agent update" "$FAKE_LOG" && bad "...and no label is touched" || ok "...and no label is touched"
msg="$(PASEO_AGENT_ID=crew-archived "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "is crew on task old-crew" <<<"$msg" && ok "claim refuses an agent that is crew in the archive" || bad "claim refuses archived crew" "$msg"
printf '{garbage\n{"id":"old-crew2","agentId":"crew-after-garbage"}\n' >"$T/root/state/fleet-archive.jsonl"
msg="$(PASEO_AGENT_ID=crew-after-garbage "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "is crew on task old-crew2" <<<"$msg" && ok "...a malformed archive line does not hide later crew" || bad "archive with a bad line" "$msg"
# ---- claim re-points the open crews' canvas relay ----
echo '[{"id":"crew-9","task":"scout-1","status":"running","archived":false,"createdAt":null,"lastActivityAt":null,"pending":0,"labels":{"canvas.relay":"agent-fm-1"}},{"id":"crew-8","task":"scout-1","status":"running","archived":false,"createdAt":null,"lastActivityAt":null,"pending":0,"labels":{"canvas.relay":"agent-fm-2"}}]' >"$T/relay-agents.json"
: >"$FAKE_LOG"
PASEO_AGENT_ID=agent-fm-2 STAGE_AGENTS_JSON="$T/relay-agents.json" "$P" claim >"$T/relay.out" 2>&1
grep -q "agent update crew-9 --label canvas.relay=agent-fm-2" "$FAKE_LOG" && ok "claim re-labels an open crew's canvas.relay to the new first mate" || bad "claim relabel" "$(cat "$FAKE_LOG")"
grep -q "agent update crew-8 --label canvas.relay" "$FAKE_LOG" && bad "...but not a crew that already relays to it" || ok "...but not a crew that already relays to it"
# ---- crews and agents on other Paseo hosts ----
export FAKE_REMOTE_TARGET="tcp://mac:6767"
mkdir -p "$PASEO_HOME"; echo srv_local >"$PASEO_HOME/server-id"
MACUP='[{"serverId":"srv_mac","label":"mac","enabled":true,"status":"online","targetDescription":"tcp://mac:6767"}]'
MACDOWN='[{"serverId":"srv_mac","label":"mac","enabled":true,"status":"offline","targetDescription":"tcp://mac:6767"}]'
echo '[{"id":"crew-mac","task":"scout-1","status":"running","archived":false,"createdAt":null,"lastActivityAt":null,"pending":0,"labels":{"canvas.relay":"agent-fm-1"},"host":"mac"}]' >"$T/mac-agents.json"
: >"$FAKE_LOG"
msg="$(FAKE_HOSTS="$MACUP" FAKE_REMOTE_AGENTS=crew-mac PASEO_AGENT_ID=agent-fm-2 STAGE_AGENTS_JSON="$T/mac-agents.json" "$P" claim 2>&1)"
grep -q "agent update crew-mac --label canvas.relay=agent-fm-2 --host tcp://mac:6767" "$FAKE_LOG" && grep -q "crew crew-mac now relays canvas picks to agent-fm-2" <<<"$msg" && ok "claim re-points a crew on another host through --host" || bad "remote relabel" "$msg $(cat "$FAKE_LOG")"
echo '[{"id":"crew-theirs","task":"scout-1","status":"running","archived":false,"createdAt":null,"lastActivityAt":null,"pending":0,"labels":{"canvas.relay":"agent-fm-1"},"host":"mac"}]' >"$T/theirs-agents.json"
: >"$FAKE_LOG"
msg="$(FAKE_HOSTS="$MACUP" FAKE_FOREIGN_AGENTS=crew-theirs PASEO_AGENT_ID=agent-fm-2 STAGE_AGENTS_JSON="$T/theirs-agents.json" "$P" claim 2>&1)"
grep -qE "(agent update|inspect) crew-theirs .*--host" "$FAKE_LOG" && bad "another daemon's agent on a host is never looked at or relabelled" "$(cat "$FAKE_LOG")" || ok "another daemon's agent on a host is never looked at or relabelled"
msg="$(FAKE_HOSTS="$MACDOWN" FAKE_REMOTE_AGENTS=crew-mac PASEO_AGENT_ID=agent-fm-2 STAGE_AGENTS_JSON="$T/mac-agents.json" "$P" claim 2>&1)"; rc=$?
[[ $rc -eq 0 ]] && grep -q "could not re-point crew crew-mac" <<<"$msg" && ok "...an offline host's crew is reported as not re-pointed, and the claim stands" || bad "offline relabel" "rc=$rc $msg"
out="$(FAKE_HOSTS="$MACUP" FAKE_REMOTE_AGENTS=crew-mac "$P" host-target crew-mac 2>"$T/ht.err")"; rc=$?
eq "$rc $out" "0 tcp://mac:6767" "host-target prints what --host takes for our crew on another host"
out="$(FAKE_HOSTS="$MACUP" FAKE_FOREIGN_AGENTS=crew-theirs "$P" host-target crew-theirs 2>"$T/ht.err")"; rc=$?
[[ $rc -ne 0 && -z "$out" ]] && grep -q "crew-theirs is not our crew on a reachable host" "$T/ht.err" && ok "...and refuses another daemon's agent" || bad "host-target foreign" "rc=$rc out=$out $(cat "$T/ht.err")"
out="$(FAKE_HOSTS="$MACDOWN" FAKE_REMOTE_AGENTS=crew-mac "$P" host-target crew-mac 2>"$T/ht.err")"; rc=$?
[[ $rc -ne 0 && -z "$out" ]] && ok "...and a crew whose host is offline" || bad "host-target offline" "rc=$rc out=$out"
echo '{"agentId":"agent-fm-1","claimedAt":"2026-10-21T00:00:00Z"}' >"$T/root/state/firstmate.json"
: >"$FAKE_LOG"
msg="$(FAKE_HOSTS="$MACUP" FAKE_REMOTE_AGENTS=fm-on-mac PASEO_AGENT_ID=fm-on-mac "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "is not on this Paseo daemon" <<<"$msg" && ok "claim still refuses an agent that lives on another host" || bad "claim a remote agent" "$msg"
eq "$(jq -r .agentId "$T/root/state/firstmate.json")" agent-fm-1 "...the claim is untouched"
grep -q "agent update" "$FAKE_LOG" && bad "...and no label is touched anywhere" || ok "...and no label is touched anywhere"
"$P" scaffold remoteheld >/dev/null
echo '{"agentId":"fm-on-mac","claimedAt":"2026-10-21T00:00:00Z"}' >"$T/root/state/projects/remoteheld/claim.json"
sim_plugin remoteheld ok "$T/root" null
msg="$(FAKE_HOSTS="$MACUP" FAKE_REMOTE_AGENTS=fm-on-mac PASEO_AGENT_ID=agent-fm-2 "$P" start remoteheld 2>&1 >"$T/vout")"; end_sim
grep -q "fm-on-mac is the live first mate" <<<"$msg" && ok "start sees that a claimant of ours on another host is live" || bad "remote claimant" "$msg"
rm -rf "$T/root/state/projects/remoteheld" "$T/root/state/remote-agents.json"
"$P" scaffold remoteheld >/dev/null
echo '{"agentId":"fm-theirs","claimedAt":"2026-10-21T00:00:00Z"}' >"$T/root/state/projects/remoteheld/claim.json"
sim_plugin remoteheld ok "$T/root" null
msg="$(FAKE_HOSTS="$MACUP" FAKE_FOREIGN_AGENTS=fm-theirs PASEO_AGENT_ID=agent-fm-2 "$P" start remoteheld 2>&1 >"$T/vout")"; end_sim
grep -q "fm-theirs is the live first mate" <<<"$msg" && bad "...but someone else's agent there does not hold the page" "$msg" || ok "...but someone else's agent there does not hold the page"
rm -rf "$T/root/state/projects/remoteheld"
unset FAKE_REMOTE_TARGET
rm -f "$PASEO_HOME/server-id" "$T/root/state/remote-agents.json"
echo '{"agentId":"agent-fm-1","claimedAt":"2026-10-21T00:00:00Z"}' >"$T/root/state/firstmate.json"
# Paseo is the source of truth: an agent carrying an fm.task label is crew even when fleet.json never recorded it
echo '{"version":2,"tasks":[]}' >"$T/root/state/fleet.json"
echo '[{"id":"crew-labelled","task":"some-task","status":"running","archived":false,"createdAt":null,"lastActivityAt":null,"pending":0}]' >"$T/agents.json"
msg="$(STAGE_AGENTS_JSON="$T/agents.json" PASEO_AGENT_ID=crew-labelled "$P" claim 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "agent crew-labelled is crew on task some-task" <<<"$msg" && ok "claim refuses an agent labelled fm.task (no fleet.json record)" || bad "claim refuses a labelled agent" "$msg"
cat >"$T/root/state/fleet.json" <<'J'
{"version":2,"tasks":[{"id":"scout-1","intent":"x","shape":"scout","state":"active"}]}
J
rm -f "$T/root/state/firstmate.json"
PASEO_AGENT_ID=crew-9 go claimcrew >/dev/null 2>&1 && bad "start by a crew agent with no live claim is refused" || ok "start by a crew agent with no live claim is refused"
rm -f "$T/root/state/fleet-archive.jsonl"

# ---- per-project claims ----
# the checkout-wide claim (agent-fm-1) is the fallback for every page without a claim of its own
echo '{"agentId":"agent-fm-1","claimedAt":"2026-10-21T00:00:00Z"}' >"$T/root/state/firstmate.json"
CK="$T/root/state/firstmate.json"
sim_plugin stealdemo ok "$T/root" null
msg="$(PASEO_AGENT_ID=agent-fm-2 "$P" start stealdemo 2>&1 >"$T/vout")"; rc=$?; end_sim
eq "$rc" 0 "start by a second session on a NEW page works while another first mate holds the checkout claim"
eq "$(jq -r .agentId "$T/root/state/projects/stealdemo/claim.json")" agent-fm-2 "...the new page is claimed by the caller"
eq "$(jq -r .agentId "$CK")" agent-fm-1 "...and the other first mate's checkout-wide claim is untouched"
"$P" scaffold fallbackdemo >/dev/null
sim_plugin fallbackdemo ok "$T/root" null
msg="$(PASEO_AGENT_ID=agent-fm-2 "$P" start fallbackdemo 2>&1 >"$T/vout")"; rc=$?; end_sim
eq "$rc" 0 "start on an existing page held by the checkout-wide first mate still opens it"
[[ ! -e "$T/root/state/projects/fallbackdemo/claim.json" ]] && ok "...but does NOT steal the page from the live checkout-wide first mate" || bad "start stole the fallback page"
grep -q "warning: agent agent-fm-1 is the live first mate of fallbackdemo; start did NOT take over the claim" <<<"$msg" && ok "...and warns, naming the holder" || bad "start warns about the holder" "$msg"
: >"$FAKE_LOG"
PASEO_AGENT_ID=agent-fm-2 "$P" claim fallbackdemo >/dev/null 2>&1
eq "$(jq -r .agentId "$T/root/state/projects/fallbackdemo/claim.json")" agent-fm-2 "an explicit bin/page claim <project> does take over that page"
eq "$(jq -r .agentId "$CK")" agent-fm-1 "...and only that page: the checkout-wide claim stays"
grep -q "agent update" "$FAKE_LOG" && bad "a page claim labels and demotes nobody" || ok "a page claim labels and demotes nobody"
eq "$("$P" status | awk '$1=="fallbackdemo"{print $2}')" agent-fm-2 "status shows the page's own claimant"
PASEO_AGENT_ID=agent-fm-2 "$P" claim nosuchpage >/dev/null 2>&1 && bad "claim <unknown project> refused" || ok "claim <unknown project> refused"
PASEO_AGENT_ID=crew-9 "$P" claim fallbackdemo >/dev/null 2>&1 && bad "crew cannot claim a page" || ok "crew cannot claim a page (or the checkout)"
eq "$(jq -r .agentId "$T/root/state/projects/fallbackdemo/claim.json")" agent-fm-2 "...and the page claim is untouched"
FAKE_UNKNOWN_AGENTS=agent-fm-2 sim_plugin fallbackdemo ok "$T/root" null
FAKE_UNKNOWN_AGENTS=agent-fm-2 PASEO_AGENT_ID=agent-fm-3 "$P" start fallbackdemo >/dev/null 2>&1; end_sim
eq "$(jq -r .agentId "$T/root/state/projects/fallbackdemo/claim.json")" agent-fm-3 "start claims a page when its claimant is not a live agent any more"
sim_plugin fallbackdemo ok "$T/root" null
PASEO_AGENT_ID=agent-fm-3 "$P" start fallbackdemo >/dev/null 2>&1; end_sim
eq "$(jq -r .agentId "$T/root/state/projects/fallbackdemo/claim.json")" agent-fm-3 "start by the page's claimant keeps the claim"
rm -f "$T/root/state/projects/fallbackdemo/claim.json" "$T/root/state/projects/stealdemo/claim.json"
eq "$("$P" status | awk '$1=="stealdemo"{print $2" "$3}')" "agent-fm-1 (checkout)" "status marks a page that falls back to the checkout claim"
cp "$T/fleet.keep" "$T/root/state/fleet.json" 2>/dev/null || rm -f "$T/root/state/fleet.json"
PASEO_AGENT_ID=agent-fm-1 "$P" claim >/dev/null 2>&1

# ---- start verifies the plugin is polling this page ----
vstart() { # label rc-want message-grep  (plugin stand-in args follow)
  local label="$1" want="$2" pat="$3"; shift 3
  sim_plugin "$@"
  local err; err="$("$P" start "$1" 2>&1 >"$T/vout")"; local rc=$?
  end_sim
  if [[ $rc -eq $want ]] && { [[ $want -eq 0 ]] || grep -qE "$pat" <<<"$err"; } && { [[ $want -eq 0 ]] || [[ ! -s "$T/vout" ]]; }; then ok "$label"; else bad "$label" "(rc=$rc, stdout='$(cat "$T/vout")', stderr='$err')"; fi
}
export FAKE_PLUGIN_STATUS=running
vstart "start: plugin polling this root -> success" 0 "" vdemo ok "$T/root" null
eq "$(jq -r .url "$T/vout")" "http://fake.test:4390/session/abc123" "start prints the url only on success"
FAKE_PLUGIN_STATUS=missing vstart "start: plugin missing" 3 "not installed on this Paseo daemon: run bin/page install" vmiss2 pending "" null
FAKE_PLUGIN_STATUS=failed vstart "start: plugin failed -> exit 3, points at heal" 3 "'failed', not running: run bin/page heal" vfail pending "" null
vstart "start: plugin root is another checkout -> root mismatch" 3 "root mismatch: the plugin is configured for /other/checkout but this checkout is" vroot ok /other/checkout null
vstart "start: listener error -> reported with the detail" 3 "Lavish listener is 'error' \(sim detail\)" verr error "$T/root" null
vstart "start: listener held elsewhere -> reported" 3 "'active-elsewhere'" vact active-elsewhere "$T/root" null
vstart "start: plugin running but never answers -> says so" 3 "running but has not picked this page up" vsilent pending "" null
vstart "start: plugin polls another Lavish port -> mismatch, rerun hint" 3 "Lavish config mismatch: the plugin polls port '4555'" vport ok "$T/root" '"4555"'
unset FAKE_PLUGIN_STATUS; export FAKE_PLUGIN_STATUS=running

# ---- start on a session the captain ended ----
jq '.session="ended"' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
: >"$FAKE_LOG"
msg="$("$P" start demo 2>&1)"; rc=$?
eq "$rc" 2 "start on an ended session without --reopen exits 2"
grep -q "the captain ended this page's session; pass --reopen only if the captain asked" <<<"$msg" && ok "...with the explanation" || bad "ended-session message" "$msg"
grep -q "lavish-axi" "$FAKE_LOG" && bad "...and never touches Lavish" || ok "...and never touches Lavish"
go demo --reopen >/dev/null && ok "--reopen on an ended session proceeds" || bad "--reopen proceeds"
eq "$(jq -r .session "$PROJ/page.json")" open "...and reopens it"

# ---- reply --followup ----
mkdir -p "$T/root/state"
cat >"$T/root/state/fleet.json" <<'J'
{"version":2,"tasks":[{"id":"pick-db","intent":"x","shape":"scout","state":"active","project":"demo","asks":[{"text":"A or B?","since":"2026-10-21T09:00:00Z"},{"text":"Flag?","since":"2026-10-21T09:00:00Z"}]},
{"id":"other-t","intent":"y","shape":"scout","status":"queued","project":"demo","asks":[{"text":"Q?","since":"2026-10-21T09:00:00Z"}]}]}
J
echo '{"id":"c9","at":"2026-10-21T10:00:00Z","project":"demo","target":"t-pick-db#a1","text":"more detail please","prompt":{},"delivered":true,"answered":false}' >"$PROJ/inbox.jsonl"
out="$("$P" reply demo "Looking into it" --followup pick-db:1 --followup other-t:1 2>&1)"
eq "$(jq -r '[.tasks[0].asks[0] | has("pendingSince")] | .[0]' "$T/root/state/fleet.json")" true "reply --followup marks the ask pending"
eq "$(jq -c '[.tasks[0].asks[1] | has("pendingSince")][0], [.tasks[1].asks[0] | has("pendingSince")][0]' "$T/root/state/fleet.json" | paste -sd' ')" "false true" "...only the named asks, and it is repeatable"
grep -q "pending: pick-db:1 other-t:1" <<<"$out" && ok "reply reports the pending asks" || bad "reply reports the pending asks" "$out"
eq "$(jq -r .answered "$PROJ/inbox.jsonl")" true "...and still marks the comment answered"
cp "$T/root/state/fleet.json" "$T/fleet.before"
"$P" reply demo "x" --followup pick-db:9 >/dev/null 2>&1 && bad "followup to a missing ask refused" || ok "followup to a missing ask refused"
"$P" reply demo "x" --followup nonsense >/dev/null 2>&1 && bad "malformed --followup refused" || ok "malformed --followup refused"
"$P" reply demo "x" --followup nope:1 >/dev/null 2>&1 && bad "followup to an unknown task refused" || ok "followup to an unknown task refused"
cmp -s "$T/root/state/fleet.json" "$T/fleet.before" && ok "refused follow-ups change nothing" || bad "refused follow-ups changed fleet.json"
: >"$FAKE_LOG"
"$P" reply demo "bad" --followup 'x y' >/dev/null 2>&1
grep -q "lavish-axi reply" "$FAKE_LOG" && bad "a bad --followup is refused before anything is sent" || ok "a bad --followup is refused before anything is sent"
printf 'md body\n' | "$P" reply demo - --followup pick-db:2 >/dev/null
eq "$(jq -r '.tasks[0].asks[1] | has("pendingSince")' "$T/root/state/fleet.json")" true "reply - (stdin) takes --followup too"

# ---- reply applies option picks (stable ask ids) ----
cat >"$T/root/state/fleet.json" <<'J'
{"version":2,"tasks":[{"id":"pick","intent":"x","shape":"scout","state":"active","project":"demo","asks":[
 {"id":"a1","text":"DB?","since":"2026-10-21T09:00:00Z","options":["Postgres","SQLite"]},
 {"id":"a2","text":"CI?","since":"2026-10-21T09:00:00Z","options":["Buildkite","Actions"]},
 {"id":"a3","text":"Region?","since":"2026-10-21T09:00:00Z","options":["eu","us"]}]}]}
J
cat >"$PROJ/inbox.jsonl" <<'J'
{"id":"k1","at":"2026-10-21T10:00:00Z","project":"demo","target":"t-pick#a2","text":"Picked: Buildkite","prompt":{},"delivered":true,"answered":false,"choice":{"task":"pick","ask":"a2","option":"Buildkite"}}
{"id":"k2","at":"2026-10-21T10:00:01Z","project":"demo","target":"t-pick#a3","text":"Picked: eu","prompt":{},"delivered":true,"answered":false,"choice":{"task":"pick","ask":"a3","option":"eu"}}
{"id":"k3","at":"2026-10-21T10:00:02Z","project":"demo","target":"t-pick#a9","text":"Picked: x","prompt":{},"delivered":true,"answered":false,"stale":true,"choice":{"task":"pick","ask":"a9","option":"x"}}
{"id":"k4","at":"2026-10-21T10:00:03Z","project":"demo","target":"t-pick#a1","text":"Picked: SQLite","prompt":{},"delivered":false,"answered":false,"choice":{"task":"pick","ask":"a1","option":"SQLite"}}
J
out="$("$P" reply demo "Going with Buildkite and eu" --keep-open pick#a3 2>&1)"
eq "$(jq -c '[.tasks[0].asks[].id]' "$T/root/state/fleet.json")" '["a1","a3"]' "reply applies the delivered pick on a2 by its stable id (a1, a3 stay)"
grep -q "applied option picks: pick#a2" <<<"$out" && ok "...and reports what it applied" || bad "reply reports applied picks" "$out"
eq "$(jq -r 'select(.id=="k2") | .answered' "$PROJ/inbox.jsonl")" true "--keep-open keeps the ask a3 open but still answers its comment"
eq "$(jq -r 'select(.id=="k4") | .answered' "$PROJ/inbox.jsonl")" false "an undelivered pick is neither applied nor answered"
cat >"$T/root/state/fleet.json" <<'J'
{"version":2,"tasks":[{"id":"pick","intent":"x","shape":"scout","state":"active","project":"demo","asks":[
 {"id":"a1","text":"DB?","since":"2026-10-21T09:00:00Z","options":["Postgres","SQLite"]}]}]}
J
cp "$T/root/state/fleet.json" "$T/fleet.before"
echo '{"id":"k5","at":"2026-10-21T10:00:03Z","project":"demo","target":"t-pick#a7","text":"Picked: x","prompt":{},"delivered":true,"answered":false,"stale":true,"choice":{"task":"pick","ask":"a7","option":"x"}}' >"$PROJ/inbox.jsonl"
"$P" reply demo "ack" >/dev/null 2>&1
cmp -s "$T/root/state/fleet.json" "$T/fleet.before" && ok "a stale pick is never applied" || bad "stale pick applied"
printf '%s\n' '{"id":"k6","at":"2026-10-21T10:00:00Z","project":"demo","target":"t-pick#a1","text":"Picked: Postgres","prompt":{},"delivered":true,"answered":false,"choice":{"task":"pick","ask":"a1","option":"Postgres"}}' '{"id":"k7","at":"2026-10-21T10:00:01Z","project":"demo","target":"t-pick#a1","text":"Picked: SQLite","prompt":{},"delivered":true,"answered":false,"choice":{"task":"pick","ask":"a1","option":"SQLite"}}' >"$PROJ/inbox.jsonl"
"$P" reply demo "double click" >/dev/null 2>&1; rc=$?
eq "$rc" 0 "two picks on one ask: the second does not fail the reply"
eq "$(jq -c '.tasks[0].asks' "$T/root/state/fleet.json")" '[]' "...and the ask is answered once"
cat >"$T/root/state/fleet.json" <<'J'
{"version":2,"tasks":[{"id":"pick","intent":"x","shape":"scout","state":"active","project":"demo","asks":[{"id":"a1","text":"DB?","since":"2026-10-21T09:00:00Z"},{"id":"a2","text":"CI?","since":"2026-10-21T09:00:00Z"}]}]}
J
echo '{"id":"k8","at":"2026-10-21T10:00:00Z","project":"demo","target":"t-pick#a1","text":"Picked: A","prompt":{},"delivered":true,"answered":false,"choice":{"task":"pick","ask":"a1","option":"A"}}' >"$PROJ/inbox.jsonl"
"$P" reply demo "need detail" --followup pick:a1 >/dev/null 2>&1
eq "$(jq -c '[.tasks[0].asks[] | [.id, has("pendingSince")]]' "$T/root/state/fleet.json")" '[["a1",true],["a2",false]]' "--followup on a picked ask marks it pending instead of answering it"
"$P" reply demo "x" --keep-open nonsense >/dev/null 2>&1 && bad "malformed --keep-open refused" || ok "malformed --keep-open refused"
# a comment that arrives after the reply started stays unanswered
printf '%s\n' '{"id":"m1","at":"2026-10-21T10:00:00Z","project":"demo","target":"page","text":"early","prompt":{},"delivered":true,"answered":false}' >"$PROJ/inbox.jsonl"
cat >"$T/fakebin/lavish-axi" <<'F'
#!/usr/bin/env bash
echo "lavish-axi $* port=${LAVISH_AXI_PORT:-} sdir=${LAVISH_AXI_STATE_DIR:-}" >>"$FAKE_LOG"
case "$1" in
  reply) cat >>"$FAKE_LOG"; echo >>"$FAKE_LOG"
    if [[ -n "${FAKE_LATE_COMMENT:-}" ]]; then echo '{"id":"m2","at":"2026-10-21T10:00:05Z","project":"demo","target":"page","text":"late","prompt":{},"delivered":true,"answered":false}' >>"$FAKE_LATE_COMMENT"; fi
    echo "status: sent" ;;
  *) printf 'session:\n  file: %s\n  url: "http://fake.test:4390/session/abc123"\n  status: opened\nnext_step: "run poll"\n' "$1" ;;
esac
F
FAKE_LATE_COMMENT="$PROJ/inbox.jsonl" "$P" reply demo "ok" >/dev/null 2>&1
eq "$(jq -r '[.id,.answered]|join(":")' "$PROJ/inbox.jsonl" | paste -sd' ')" "m1:true m2:false" "a comment delivered while the reply goes out is not marked answered"

# ---- status shows a state-file problem; heal does not reload for it (C3) ----
jq '.loadError="fleet.json: file is empty"' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
"$P" status demo | grep -q "state file problem: fleet.json: file is empty" && ok "status shows the loadError" || bad "status shows loadError" "$("$P" status demo)"
jq '.session="open" | .lastRender=(now-600|todate)' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
: >"$FAKE_LOG"
out="$("$P" heal)"
grep -q "state file problem: demo: fleet.json: file is empty" <<<"$out" && ok "heal names the state file problem" || bad "heal names the problem" "$out"
grep -q "plugin reload" "$FAKE_LOG" && bad "heal must NOT reload for a load error" || ok "heal does not reload for a load error, even when the render looks old"
: >"$FAKE_LOG"
FAKE_PLUGIN_STATUS=failed "$P" heal >/dev/null
grep -q "plugin reload" "$FAKE_LOG" && ok "heal still reloads a failed plugin" || bad "heal reloads failed"
jq 'del(.loadError)' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
: >"$FAKE_LOG"; "$P" heal >/dev/null
grep -q "plugin reload" "$FAKE_LOG" && ok "heal reloads a genuinely stalled plugin (no load error)" || bad "heal stalled without loadError"
jq '.lastRender=(now-5|todate)' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"

# ---- status warns about live tasks with no project ----
cat >"$T/root/state/fleet.json" <<J
{"version":2,"tasks":[{"id":"loose-a","intent":"x","shape":"ship","state":"active"},
{"id":"loose-b","intent":"x","shape":"ship","state":"active"},
{"id":"loose-other","intent":"x","shape":"scout","state":"queued"},
{"id":"done-loose","intent":"x","shape":"scout","state":"done"},
{"id":"tagged","intent":"x","shape":"scout","state":"active","project":"demo"}]}
J
w="$("$P" status 2>&1 >/dev/null)"
grep -q "3 live tasks have no project while project pages exist (loose-a, loose-b, loose-other)" <<<"$w" && ok "status counts the project-less live tasks" || bad "status generic warning" "$w"
grep -q "done-loose\|tagged" <<<"$w" && bad "done and tagged tasks are not warned about" || ok "done and tagged tasks are not warned about"
rm -f "$T/root/state/fleet.json"

# ---- the plugin's Lavish config wins over env and state/page.env ----
echo 'export LAVISH_AXI_PORT=4999' >"$T/root/state/page.env"
jq 'del(.lavishPort) | del(.lavishStateDir)' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
for f in "$T"/root/state/projects/*/page.json; do jq 'del(.lavishPort) | del(.lavishStateDir)' "$f" >"$f.t" && mv "$f.t" "$f"; done
: >"$FAKE_LOG"; echo '{"id":"c10","at":"2026-10-21T10:00:00Z","project":"demo","target":"page","text":"z","prompt":{},"delivered":true,"answered":false}' >"$PROJ/inbox.jsonl"
"$P" reply demo "env only" >/dev/null
grep -q "lavish-axi reply .* port=4999 " "$FAKE_LOG" && ok "page.env supplies LAVISH_AXI_PORT while the plugin has not said anything" || bad "page.env port" "$(cat "$FAKE_LOG")"
jq '.lavishPort="4555" | .lavishStateDir="/plugin/lavish-state"' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
: >"$FAKE_LOG"; "$P" reply demo "plugin cfg" >/dev/null
grep -q "lavish-axi reply .* port=4555 sdir=/plugin/lavish-state" "$FAKE_LOG" && ok "reply uses the port and state dir the plugin wrote to page.json" || bad "reply uses plugin cfg" "$(cat "$FAKE_LOG")"
: >"$FAKE_LOG"; "$P" reply other "x" >/dev/null 2>&1; true
: >"$FAKE_LOG"; sim_plugin demo ok "$T/root" '"4555"'; jq '.session="open"' "$PROJ/page.json" >"$PROJ/p.tmp" && mv "$PROJ/p.tmp" "$PROJ/page.json"
PAGE_VERIFY_SECS=3 "$P" start demo --reopen >/dev/null 2>&1; end_sim
grep -q "lavish-axi $PROJ/page.html --reopen port=4555 sdir=/plugin/lavish-state" "$FAKE_LOG" && ok "start opens the page on the plugin's Lavish too" || bad "start uses plugin cfg" "$(cat "$FAKE_LOG")"
rm -f "$T/root/state/page.env"

# ---- lavishBin ----
mkdir -p "$T/lb-home/plugin-settings/firstmate-deck"
cat >"$T/stub-setting.mjs" <<'F'
import { appendFileSync } from "node:fs"; appendFileSync(process.env.FAKE_LOG, "stub-setting " + process.argv.slice(2).join(" ") + "\n"); console.log("status: sent");
F
sed 's/stub-setting/stub-env/' "$T/stub-setting.mjs" >"$T/stub-env.mjs"
lbrun() { : >"$FAKE_LOG"; PASEO_HOME="$T/lb-home" "$@" "$P" reply demo "lb" >/dev/null 2>&1; }
echo "{\"version\":1,\"values\":{\"lavishBin\":\"$T/stub-setting.mjs\"}}" >"$T/lb-home/plugin-settings/firstmate-deck/deck.json"
lbrun env LAVISH_AXI_BIN="$T/stub-env.mjs"
grep -q "^stub-setting reply" "$FAKE_LOG" && ok "lavishBin setting wins over LAVISH_AXI_BIN" || bad "lavishBin setting wins" "$(cat "$FAKE_LOG")"
grep -q "^lavish-axi" "$FAKE_LOG" && bad "...and PATH lavish-axi is not used" || ok "...and PATH lavish-axi is not used"
echo '{"version":1,"values":{}}' >"$T/lb-home/plugin-settings/firstmate-deck/deck.json"
lbrun env LAVISH_AXI_BIN="$T/stub-env.mjs"
grep -q "^stub-env reply" "$FAKE_LOG" && ok "LAVISH_AXI_BIN is used when the setting is empty" || bad "env fallback" "$(cat "$FAKE_LOG")"
lbrun env -u LAVISH_AXI_BIN
grep -q "^lavish-axi reply" "$FAKE_LOG" && ok "PATH lavish-axi is used when neither is set" || bad "PATH fallback" "$(cat "$FAKE_LOG")"
echo '{"version":1,"values":{"lavishBin":"/nonexistent/cli.mjs"}}' >"$T/lb-home/plugin-settings/firstmate-deck/deck.json"
lbrun env -u LAVISH_AXI_BIN
grep -q "^lavish-axi" "$FAKE_LOG" && bad "a missing lavishBin does not fall back to stock Lavish" || ok "a missing lavishBin does not fall back to stock Lavish"

# ---- install ----
export PASEO_HOME="$T/paseo-home"
SETTINGS="$PASEO_HOME/plugin-settings/firstmate-deck/deck.json"
mkdir -p "$(dirname "$SETTINGS")"
echo '{"version":1,"values":{"firstmateLabel":"fm=mine","lavishPort":4400}}' >"$SETTINGS"; chmod 644 "$SETTINGS"
rm -f "$FAKE_INSTALLED"; : >"$FAKE_LOG"
out="$(FAKE_PLUGIN_STATUS=installable "$P" install 2>&1)"; rc=$?
eq "$rc" 0 "install succeeds with fakes"
grep -q "npm ci --omit=dev --no-audit --no-fund (cwd .*plugin/firstmate-deck)" "$FAKE_LOG" && ok "install runs npm ci --omit=dev (runtime dependencies only) in the plugin dir" || bad "install runs npm ci --omit=dev" "$(cat "$FAKE_LOG")"
eq "$(jq -r '.values.firstmateRoot' "$SETTINGS")" "$(cd "$T/root" && pwd -P)" "install writes this checkout's realpath as firstmateRoot"
eq "$(jq -c '[.version, .values.firstmateLabel, .values.lavishPort]' "$SETTINGS")" '[1,"fm=mine",4400]' "...merging, not clobbering, other values"
eq "$(stat -c %a "$SETTINGS")" 600 "...and chmods the settings file 600"
grep -q "paseo plugin install .*plugin/firstmate-deck --home $PASEO_HOME" "$FAKE_LOG" && ok "install installs the plugin directory (pinned to PASEO_HOME)" || bad "install installs" "$(cat "$FAKE_LOG")"
grep -q "plugin reload" "$FAKE_LOG" && bad "no reload on a fresh install" || ok "no reload on a fresh install"
grep -q "firstmate-deck is running" <<<"$out" && grep -q "bin/page claim" <<<"$out" && grep -q "bin/page start" <<<"$out" && ok "install waits for running and prints the next steps" || bad "install next steps" "$out"
: >"$FAKE_LOG"
FAKE_PLUGIN_STATUS=running "$P" install >/dev/null 2>&1
grep -q "paseo plugin reload firstmate-deck --home $PASEO_HOME" "$FAKE_LOG" && ok "an installed plugin is reloaded, not reinstalled" || bad "install reloads" "$(cat "$FAKE_LOG")"
grep -q "plugin install" "$FAKE_LOG" && bad "...no second install" || ok "...no second install"
msg="$(FAKE_PLUGINS_DISABLED=1 "$P" install 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "enable plugins in Paseo Settings → Plugins" <<<"$msg" && ok "install refuses when plugins are disabled, saying how to enable them" || bad "install refuses when plugins are disabled" "$msg"
rm -f "$SETTINGS"
FAKE_PLUGIN_STATUS=running "$P" install >/dev/null 2>&1
eq "$(jq -c '[.version, (.values|keys)]' "$SETTINGS")" '[1,["firstmateRoot"]]' "install creates the settings file when there is none"
echo 'not json' >"$SETTINGS"
msg="$(FAKE_PLUGIN_STATUS=running "$P" install 2>&1)"; rc=$?
[[ $rc -ne 0 ]] && grep -q "not a JSON object" <<<"$msg" && ok "install refuses to overwrite a corrupt settings file" || bad "corrupt settings" "$msg"
eq "$(cat "$SETTINGS")" "not json" "...and leaves it alone"

# install: no lockfile -> npm install --omit=dev; --dev -> the full npm install
mkdir -p "$T/plugin-nolock"; cp "$HERE/plugin/firstmate-deck/paseo-plugin.json" "$HERE/plugin/firstmate-deck/package.json" "$T/plugin-nolock/"
: >"$FAKE_LOG"; PAGE_PLUGIN_DIR="$T/plugin-nolock" FAKE_PLUGIN_STATUS=running "$P" install >/dev/null 2>&1
grep -q "npm install --omit=dev --no-audit --no-fund (cwd $T/plugin-nolock)" "$FAKE_LOG" && ok "install without a lockfile uses npm install --omit=dev" || bad "install without lockfile" "$(cat "$FAKE_LOG")"
: >"$FAKE_LOG"; FAKE_PLUGIN_STATUS=running "$P" install --dev >/dev/null 2>&1
grep -q "npm install --no-audit --no-fund (cwd .*plugin/firstmate-deck)" "$FAKE_LOG" && ! grep -q -- "--omit=dev" "$FAKE_LOG" && ok "install --dev installs the dev dependencies too" || bad "install --dev" "$(cat "$FAKE_LOG")"
"$P" install --bogus >/dev/null 2>&1 && bad "install refuses unknown options" || ok "install refuses unknown options"
unset PASEO_HOME

# ---- section, configure, marks, stop ----
PJD="$T/root/state/projects/demo"
printf '<p>hand <b>written</b></p>\n' >"$T/sec.html"
out="$("$P" section demo notes --html-file "$T/sec.html" 2>&1)"; rc=$?
eq "$rc:$(cat "$PJD/sections/notes.html")" "0:<p>hand <b>written</b></p>" "section writes sections/<name>.html byte for byte"
grep -q unchanged <<<"$("$P" section demo notes --html-file "$T/sec.html" 2>&1)" && ok "...and says unchanged the second time" || bad "section unchanged"
"$P" section demo '../x' --html-file "$T/sec.html" >/dev/null 2>&1 && bad "section refuses a bad name" || ok "section refuses a bad name"
"$P" section nosuch notes --html-file "$T/sec.html" >/dev/null 2>&1 && bad "section refuses an unknown project" || ok "section refuses an unknown project"
"$P" configure demo --json '{"archiveLimit":5,"collapsedSections":["notes"]}' >/dev/null
eq "$(jq -c '[.archiveLimit,.collapsedSections,.title]' "$PJD/project.json")" '[5,["notes"],"Demo project"]' "configure merges keys and keeps the rest"
eq "$("$P" configure demo --json '{"archiveLimit":5}')" unchanged "configure with the same value says unchanged"
"$P" configure demo --json '[1]' >/dev/null 2>&1 && bad "configure refuses a non-object" || ok "configure refuses a non-object"
"$P" marks demo --json '{"r":{"t-a":"0123abcd"}}' >/dev/null
"$P" marks demo --json '{"r":{"t-b":"89abcdef"}}' >/dev/null
eq "$(jq -c '.r' "$PJD/ui-state.json")" '{"t-a":"0123abcd","t-b":"89abcdef"}' "marks merges read marks into ui-state.json"
"$P" marks demo --json 'nope' >/dev/null 2>&1 && bad "marks refuses bad JSON" || ok "marks refuses bad JSON"
"$P" stop demo >/dev/null
eq "$(jq -r '[.session,.listener]|join(" ")' "$PJD/page.json")" "stopped stopped" "stop marks the page stopped"
grep -q "already stopped" <<<"$("$P" stop demo 2>&1)" && ok "...and a second stop says so" || bad "second stop"
"$P" stop nosuch >/dev/null 2>&1 && bad "stop refuses an unknown project" || ok "stop refuses an unknown project"
go demo >/dev/null; grep -q "was stopped" "$T/go.err" && ok "start resumes a stopped page, saying so" || bad "start after stop" "$(tail -3 "$T/go.err")"
eq "$(jq -r .session "$PJD/page.json")" open "...and the page is open again"

# --- profiles ------------------------------------------------------------------------------------------------
mkdir -p "$T/ph" "$T/fakehome/.paseo"
"$P" profiles >/dev/null 2>&1 && bad "profiles refuses without PASEO_HOME" || ok "profiles refuses without PASEO_HOME"
HOME="$T/fakehome" PASEO_HOME="$T/fakehome/.paseo" "$P" profiles --apply >/dev/null 2>&1 && bad "profiles --apply refuses the live home" || ok "profiles --apply refuses the live home"
HOME="$T/fakehome" PASEO_HOME="$T/fakehome/.paseo" "$P" profiles >/dev/null 2>&1 && bad "profiles dry run refuses the live home" || ok "profiles dry run refuses the live home"
[[ ! -f "$T/profiles.json" ]] && ok "...and nothing was written" || bad "live refusal wrote"
out="$(PASEO_HOME="$T/ph" "$P" profiles)"
grep -q "+ fm-planning: add" <<<"$out" && grep -q "dry run" <<<"$out" && [[ ! -f "$T/profiles.json" ]] && ok "profiles dry run lists the adds and writes nothing" || bad "profiles dry run" "$out"
echo '[{"id":"mine","name":"Mine","provider":"claude"},{"id":"fm-fallback","name":"old","provider":"claude"}]' >"$T/profiles.json"
out="$(PASEO_HOME="$T/ph" "$P" profiles --apply --overwrite)"
eq "$(jq -r 'map(.id)|join(",")' "$T/profiles.json")" "mine,fm-planning,fm-contributor,fm-fallback" "profiles --apply merges by id and keeps the captain's own"
eq "$(jq -r '.[]|select(.id=="fm-fallback")|.model' "$T/profiles.json")" claude-sonnet-5-5 "...and replaces a repo profile of the same id"
grep -q "~ fm-fallback: update" <<<"$out" && ok "...and reports the update" || bad "update report" "$out"
grep -q "nothing to change" <<<"$(PASEO_HOME="$T/ph" "$P" profiles)" && ok "profiles is idempotent" || bad "profiles idempotent"

# --- profiles: day-one parity, live sync, restore, drift check -------------------------------------------------
PRO="$HERE/config/paseo-profiles.json"
eq "$(jq -r 'map(.id)|join(",")' "$PRO")" "fm-planning,fm-contributor,fm-fallback" "profile file has the three lanes"
eq "$(jq -r 'all(.[]; has("id") and has("name") and has("provider"))' "$PRO")" true "...each with id, name, provider"
tuple() { jq -r --arg i "$1" '.[]|select(.id==$i)|[.provider,.model,.modeId,(.thinkingOptionId//"-")]|join(" ")' "$PRO"; }
eq "$(tuple fm-planning)" "claude claude-opus-5-5 bypassPermissions medium" "day-one parity: planning = what live runs (Opus 5.5, medium)"
eq "$(tuple fm-contributor)" "claude claude-sonnet-5-5 bypassPermissions medium" "day-one parity: contributor = what live runs (Sonnet 5.5, medium)"
eq "$(tuple fm-fallback)" "claude claude-sonnet-5-5 bypassPermissions medium" "fallback = Sonnet 5.5, medium"
eq "$(jq -r '[.[]|select(.provider=="claude-work")]|length' "$PRO")" 0 "no profile uses the claude-work provider"

for f in .claude/skills/dispatch-routing/SKILL.md state/decisions.example.md; do
  grep -qiE "muse-spark|opencode|claude-work|claude-(opus|sonnet)-5" "$HERE/$f" && bad "no provider/model named in $f" || ok "no provider/model named in $f"
done
export PASEO_LIVE_HOME="$T/livehome"; mkdir -p "$PASEO_LIVE_HOME"; echo '{"version":1,"daemon":{}}' >"$PASEO_LIVE_HOME/config.json"
rm -f "$T/profiles.json"; rm -rf "$T/root/state/backup"
"$P" profiles --live --apply >/dev/null 2>&1 && bad "--live --apply refuses without --yes" || ok "--live --apply refuses without --yes"
[[ ! -f "$T/profiles.json" ]] && ok "...and wrote nothing" || bad "wrote without --yes"
PASEO_HOME="$PASEO_LIVE_HOME" "$P" profiles --apply >/dev/null 2>&1 && bad "plain --apply still refuses the live home (PASEO_LIVE_HOME)" || ok "plain --apply still refuses the live home (PASEO_LIVE_HOME)"
echo '[{"id":"mine","name":"Mine","provider":"claude"},{"id":"fm-planning","name":"old","provider":"claude","model":"claude-opus-5-5","modeId":"bypassPermissions","thinkingOptionId":"low"}]' >"$T/profiles.json"
cp "$T/profiles.json" "$T/before.json"
out="$("$P" profiles --live)"
grep -q "dry run" <<<"$out" && grep -q "state/backup" <<<"$out" && eq "$(jq -cS . "$T/profiles.json")" "$(jq -cS . "$T/before.json")" "--live dry run names the backup and writes nothing" || bad "live dry run" "$out"
[[ ! -d "$T/root/state/backup" ]] && ok "...and made no backup" || bad "dry run made a backup"
out="$("$P" profiles --live --apply --yes --overwrite)"
bk="$(ls "$T/root/state/backup"/agent-profiles-*.json 2>/dev/null | head -1)"
[[ -n "$bk" ]] && ok "--live --apply --yes saved a backup first" || bad "no backup" "$out"
eq "$(jq -cS . "$bk")" "$(jq -cS . "$T/before.json")" "...which holds the pre-change profiles"
ls "$T/root/state/backup"/paseo-config-*.json >/dev/null 2>&1 && ok "...and a copy of the whole config" || bad "no config copy"
eq "$(jq -r 'map(.id)|join(",")' "$T/profiles.json")" "mine,fm-planning,fm-contributor,fm-fallback" "...merged by id and kept the foreign profile"
eq "$(jq -r '.[]|select(.id=="fm-planning")|.thinkingOptionId' "$T/profiles.json")" medium "...and fixed the drifted field"
grep -q -- "--restore $bk" <<<"$out" && ok "...and printed the undo command" || bad "no undo hint" "$out"
"$P" profiles --live --restore "$bk" >/dev/null 2>&1 && bad "live --restore needs --yes" || ok "live --restore needs --yes"
"$P" profiles --live --restore "$bk" --yes >/dev/null && eq "$(jq -cS . "$T/profiles.json")" "$(jq -cS . "$T/before.json")" "--restore returns the daemon to the backup, byte for byte (jq -S)" || bad "restore"
"$P" profiles --restore /nonexistent --live --yes >/dev/null 2>&1 && bad "restore of a missing file fails" || ok "restore of a missing file fails"

# read-back failure: a daemon that drops the write keeps the backup and fails loudly
cp "$T/fakebin/paseo" "$T/paseo.real"
sed 's|set) printf .*|set) : ;;|' "$T/paseo.real" >"$T/fakebin/paseo"; chmod +x "$T/fakebin/paseo"
rm -rf "$T/root/state/backup"; cp "$T/before.json" "$T/profiles.json"
"$P" profiles --live --apply --yes --overwrite >/dev/null 2>&1 && bad "read-back mismatch fails" || ok "read-back mismatch exits non-zero"
ls "$T/root/state/backup"/agent-profiles-*.json >/dev/null 2>&1 && ok "...and the backup is kept" || bad "backup lost"
cp "$T/paseo.real" "$T/fakebin/paseo"; chmod +x "$T/fakebin/paseo"

# drift check
mkdir -p "$T/root/state"
cat >"$T/root/state/decisions.md" <<'D'
## Routing
- `planning`    — `profile:fm-planning` (resolved)
- `contributor` — `profile:fm-contributor`
- fallback      — `profile:fm-fallback`

**Lane assignment** (role → lane):
- first mate itself → `planning`
D
"$P" profiles --live --apply --yes --overwrite >/dev/null
out="$(PASEO_HOME="$PASEO_LIVE_HOME" "$P" profiles --check)"; rc=$?
[[ $rc -eq 0 ]] && grep -q "profiles: in sync" <<<"$out" && grep -q "ok    lane planning -> profile:fm-planning" <<<"$out" && ok "--check: in sync is exit 0, lanes resolve" || bad "check in sync" "rc=$rc $out"
jq '(.[]|select(.id=="fm-planning")|.thinkingOptionId)="low"' "$T/profiles.json" >"$T/p2" && mv "$T/p2" "$T/profiles.json"
out="$("$P" profiles --check)"; rc=$?
[[ $rc -eq 1 ]] && grep -q "STALE fm-planning: thinkingOptionId low (daemon) vs medium (repo file)" <<<"$out" && ok "--check: a changed field is exit 1 and names the field" || bad "check field drift" "rc=$rc $out"
jq 'map(select(.id!="fm-contributor"))' "$T/profiles.json" >"$T/p2" && mv "$T/p2" "$T/profiles.json"
out="$("$P" profiles --check)"; rc=$?
[[ $rc -eq 1 ]] && grep -q "DRIFT fm-contributor: missing in the daemon" <<<"$out" && grep -q "DRIFT lane contributor: profile:fm-contributor is not in the daemon" <<<"$out" && ok "--check: a profile missing in the daemon is exit 1 (and its lane)" || bad "check missing" "rc=$rc $out"
"$P" profiles --live --apply --yes --overwrite >/dev/null
sed -i 's|`profile:fm-contributor`|`profile:fm-nope`|; s|`profile:fm-fallback`|`claude/claude-sonnet-5-5` · bypassPermissions|' "$T/root/state/decisions.md"
out="$("$P" profiles --check)"; rc=$?
[[ $rc -eq 1 ]] && grep -q "lane contributor: profile:fm-nope is not in config/paseo-profiles.json" <<<"$out" && grep -q "DRIFT lane fallback: written as a raw spec" <<<"$out" && ok "--check: an unknown profile and a raw-spec lane are flagged" || bad "check lanes" "rc=$rc $out"
out="$(FAKE_DAEMON_DOWN=1 "$P" profiles --check)"; rc=$?
[[ $rc -eq 2 ]] && grep -q "unreadable" <<<"$out" && ! grep -q "in sync" <<<"$out" && ok "--check: an unreachable daemon is exit 2, never 'in sync'" || bad "check unreadable" "rc=$rc $out"
"$P" profiles --check --apply >/dev/null 2>&1 && bad "--check takes no other flag" || ok "--check takes no other flag"
rm -f "$T/root/state/decisions.md"
out="$("$P" profiles --check)"; rc=$?
[[ $rc -eq 0 ]] && ok "--check with no decisions.md just compares profiles" || bad "check without decisions" "$out"
eq "$("$P" status 2>/dev/null | tail -1)" "profiles: in sync" "status ends with the drift verdict"

# daemon is the source of truth: --pull, the "repo is stale" check, and no silent overwrite
export PASEO_PROFILES_FILE="$T/repo-profiles.json"; cp "$PRO" "$PASEO_PROFILES_FILE"
"$P" profiles --live --apply --yes --overwrite >/dev/null
jq '(.[]|select(.id=="fm-planning")|.model)="claude-edited" | . + [{"id":"fm-new","name":"New","provider":"claude"},{"id":"mine","name":"Mine","provider":"claude"}]' "$T/profiles.json" >"$T/p2" && mv "$T/p2" "$T/profiles.json"
out="$("$P" profiles --check)"; rc=$?
[[ $rc -eq 1 ]] && grep -q "STALE fm-planning: model claude-edited (daemon) vs claude-opus-5-5 (repo file)" <<<"$out" && grep -q "STALE fm-new: in the daemon, not in the repo file" <<<"$out" && grep -q "repo file is behind the daemon.*profiles --pull" <<<"$out" && ok "--check: a Paseo edit reads as a stale repo file and prints the fix" || bad "check stale" "rc=$rc $out"
"$P" profiles --live --apply --yes >/dev/null 2>&1 && bad "--apply refuses to drop a Paseo edit" || ok "--apply refuses to drop a Paseo edit without --overwrite"
eq "$(jq -r '.[]|select(.id=="fm-planning")|.model' "$T/profiles.json")" claude-edited "...and the daemon still holds the edit"
"$P" profiles --pull --apply >/dev/null 2>&1 && bad "--pull takes no other flag" || ok "--pull takes no other flag"
out="$("$P" profiles --pull)"
eq "$(jq -r '.[]|select(.id=="fm-planning")|.model' "$PASEO_PROFILES_FILE")" claude-edited "--pull copies the Paseo edit into the repo file"
eq "$(jq -r 'map(.id)|join(",")' "$PASEO_PROFILES_FILE")" "fm-planning,fm-contributor,fm-fallback,fm-new" "...adds a new fm-* profile and skips the hand-made one"
grep -q "~ fm-planning: updated (model)" <<<"$out" && grep -q "+ fm-new" <<<"$out" && ok "...and reports each change" || bad "pull report" "$out"
out="$("$P" profiles --check)"; rc=$?
[[ $rc -eq 0 ]] && ok "--check is in sync after --pull" || bad "check after pull" "rc=$rc $out"
grep -q "already matches" <<<"$("$P" profiles --pull)" && ok "--pull is idempotent" || bad "pull idempotent"
unset PASEO_PROFILES_FILE
unset PASEO_LIVE_HOME

echo; echo "page.test.sh: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
