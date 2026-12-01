// The "To: First mate | Crew" switch in Lavish's comment pop-up, and the stamp on what is sent.
//
// A comment on a card goes to the first mate unless it starts with @crew (direct.ts). Lavish draws its pop-up inside the deck
// page's own frame, in an open shadow root (`.lavish-annotation-root` > `.lavish-annotation-card`), so this script can add a
// switch to it: no Lavish change. The switch follows a typed leading @crew / @fm, greys Crew (with the reason) when the card's
// crew cannot take a message (the card says so in data-crew / data-crew-off), and on Queue puts "→ crew:" or "→ first mate:" in
// front of the text (replacing a typed @crew / @fm) so Lavish's chat bubble shows the target; the deck server strips it (parseRoutePrefix) and keeps the final
// say. It relies on Lavish internals: if the pop-up is not shaped as expected it does nothing and comments work as before.
// The default side is direct.ts's defaultSide (inlined below): on a crew's canvas question the pop-up opens on Crew, elsewhere on
// First mate, and a Shift held on the click that opened it flips that. Shift is read once, when the pop-up is built; pressing it
// later changes nothing.
// Source of `fdRouteSwitch(doc)` inlined in the page script; `doc` is the page's document.

import { defaultSide } from "./direct.ts";

export const ROUTE_JS = `${defaultSide.toString()}
function fdRouteSwitch(doc){
  var CSS=".fd-to{display:flex;align-items:center;gap:6px;margin:6px 0 8px;font:12px system-ui,sans-serif;color:#aeb6c6}"+
    ".fd-to button{font:600 12px system-ui,sans-serif;padding:4px 10px;border-radius:7px;border:1px solid #303745;background:#2a2f3a;color:#f7f3ea;cursor:pointer}"+
    ".fd-to button[aria-pressed=true]{background:#f4c95d;border-color:#f4c95d;color:#17130a}"+
    ".fd-to button:disabled{color:#8b93a5;cursor:not-allowed;opacity:.75}"+
    ".fd-to-note{font:11px system-ui,sans-serif;color:#aeb6c6;margin:-2px 0 6px}.fd-to-note.fd-off{color:#ff9d7a}";
  var SIDE={crew:"crew",fm:"first mate"},last=null;
  var shiftAt=null;
  // which click opened the pop-up, and whether Shift was down on it (read once in setup; Lavish may open on press, release or click)
  ["mousedown","mouseup","click"].forEach(function(n){doc.addEventListener(n,function(e){
    if(e.target&&e.target.classList&&e.target.classList.contains("lavish-annotation-root"))return;
    last=e.target;shiftAt={s:!!e.shiftKey,t:Date.now()}},true)});
  function elOf(){
    var el=null;try{el=doc.querySelector('[style*="--lavish-annotate-outline"]')}catch(e){}
    if(!el){try{var s=doc.getSelection&&doc.getSelection();if(s&&s.rangeCount&&!s.isCollapsed)el=s.anchorNode}catch(e){}}
    if(!el)el=last;
    if(el&&el.nodeType===3)el=el.parentElement;
    return el&&el.closest?el:null}
  function cardOf(el){return el?el.closest("article.task"):null}
  function whereOf(el){var b=el&&el.closest?el.closest(".askbox"):null;return b?(b.classList.contains("raw")?"canvas-question":"registry-ask"):"card"}
  function prefix(v){var m=/^\\s*(?:(?:→|->)\\s*(crew|first mate):(?=\\s|$)|@(crew|fm)(?=[\\s,:;.-]|$)|(crew|fm):(?=\\s|$))[\\s,:;.-]*/i.exec(v);
    if(!m)return{text:v};return{to:((m[1]||m[2]||m[3]).toLowerCase()==="crew")?"crew":"fm",text:v.slice(m[0].length),stamp:/^\\s*(?:→|->)/.test(m[0])}}
  function setup(card){
    if(card.__fdTo)return;card.__fdTo=1;
    var ta=card.querySelector("textarea"),head=card.querySelector(".lavish-heading"),send=card.querySelector(".lavish-send");
    if(!ta||!head||!send||!head.parentNode)return;
    var el=elOf(),art=cardOf(el),off=art?art.getAttribute("data-crew-off"):null,here=!!art;
    var shift=!!(shiftAt&&shiftAt.s&&Date.now()-shiftAt.t<2000);shiftAt=null;
    var mode=here?defaultSide(whereOf(el),off?{ok:false,why:off}:{ok:true},shift).to:"fm",seen=null,orig=ta.placeholder,sendWas=send.textContent,hint=card.querySelector(".lavish-hint");
    var row=doc.createElement("div"),note=doc.createElement("div"),st=doc.createElement("style");
    st.textContent=CSS;card.appendChild(st);
    row.className="fd-to";note.className="fd-to-note";
    if(here){
      row.innerHTML='<span>To</span><button type="button" data-to="fm">First mate</button><button type="button" data-to="crew">Crew</button>';
      row.setAttribute("role","group");row.setAttribute("aria-label","Send this comment to");
    }
    head.parentNode.insertBefore(row,head.nextSibling);row.parentNode.insertBefore(note,row.nextSibling);
    var bs={};[].slice.call(row.querySelectorAll("button")).forEach(function(b){bs[b.getAttribute("data-to")]=b;
      b.addEventListener("click",function(){if(b.disabled)return;mode=b.getAttribute("data-to");paint();ta.focus()})});
    if(off&&bs.crew){bs.crew.disabled=true;bs.crew.textContent="Crew ⊘";bs.crew.title=off}
    function paint(){
      if(off)mode="fm";
      if(bs.fm){bs.fm.setAttribute("aria-pressed",mode==="fm");bs.crew.setAttribute("aria-pressed",mode==="crew")}
      if(!here){note.textContent="→ first mate";if(hint)hint.style.display="";return}
      ta.placeholder=orig.replace(/the agent/,"the "+SIDE[mode]);
      send.textContent=(sendWas||"Queue")+" → "+SIDE[mode];
      note.textContent=off?"Crew unavailable ("+off+") · this goes to the first mate":(mode==="crew"?"Goes to the crew on this card":"Start with @crew to send to the crew");
      note.className="fd-to-note"+(off?" fd-off":"")}
    // a leading stamp or @ chooses the side as it is typed or restored; the switch can then be changed without touching the words
    function follow(){var p=prefix(ta.value);if(p.to!==seen){seen=p.to;if(p.to&&!(p.to==="crew"&&off)){mode=p.to;paint()}}}
    ta.addEventListener("input",follow);
    // restored text (editing a queued note) may carry its stamp: take it off the box and set the switch from it
    var p0=prefix(ta.value);if(p0.stamp){ta.value=p0.text;seen=p0.to;if(!(p0.to==="crew"&&off))mode=p0.to}else follow();
    paint();
    // on Queue (click or Enter) the text gets its stamp before Lavish reads it; if Lavish keeps the pop-up open, it is put back
    function stamp(){if(!here)return;var raw=ta.value,p=prefix(raw),body=p.to?p.text:raw,att=card.querySelector("[data-attachments]"),has=att&&!att.hidden;
      if(!body.trim()&&!has)return;
      ta.value=(mode==="crew"?"→ crew:":"→ first mate:")+(body?" "+body:"");
      setTimeout(function(){if(card.isConnected&&ta.value!==body){ta.value=body}},0)}
    card.addEventListener("click",function(e){if(e.target.closest&&e.target.closest(".lavish-send"))stamp()},true);
    card.addEventListener("keydown",function(e){if(e.target===ta&&e.key==="Enter"&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229)stamp()},true)}
  function look(host){var sh=host.shadowRoot;if(!sh)return;
    var c=sh.querySelector(".lavish-annotation-card");if(c)setup(c);
    new MutationObserver(function(){var c=sh.querySelector(".lavish-annotation-card");if(c)setup(c)}).observe(sh,{childList:true})}
  var seenHost=null;
  function scan(){var h=doc.querySelector(".lavish-annotation-root");if(h&&h!==seenHost){seenHost=h;try{look(h)}catch(e){}}}
  new MutationObserver(scan).observe(doc.documentElement,{childList:true});scan()}`;
