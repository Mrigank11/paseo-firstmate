// The opt-in tab's script (served by the deck's web server, notify.ts notifyPageHtml). Its key arrives in FD_TAB_CFG.
export {};

(function () {
  var K = FD_TAB_CFG.key;
  var $ = function (i) {
      return document.getElementById(i);
    },
    allow = $("allow");
  var key = (/[#&]k=([^&]*)/.exec(location.hash) || [])[1] || "";
  function say(t) {
    $("msg").textContent = t;
  }
  var told: Promise<unknown> = Promise.resolve();
  function tell(e, d) {
    told = told.then(function () {
      return fetch("report", { method: "POST", keepalive: true, body: JSON.stringify({ k: key, e: e, d: d || "" }) }).catch(function () {});
    });
  }
  function bytes(s) {
    var b = atob(s.replace(/-/g, "+").replace(/_/g, "/")),
      a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return a;
  }
  function same(a, b) {
    a = new Uint8Array(a || []);
    return (
      a.length === b.length &&
      b.every(function (v, i) {
        return a[i] === v;
      })
    );
  }
  function subscribe() {
    say("Setting up…");
    var wanted = bytes(K),
      slow = setTimeout(function () {
        say("Still waiting for the browser's push service. Check this computer's internet connection.");
        tell("error", "no answer from the push service after 30 s");
      }, 30000);
    navigator.serviceWorker
      .register("sw.js")
      .then(function (reg) {
        return navigator.serviceWorker.ready
          .then(function () {
            return reg.pushManager.getSubscription();
          })
          .then(function (s) {
            // made for keys the deck no longer has
            if (s && !same(s.options.applicationServerKey, wanted))
              return s.unsubscribe().then(function () {
                return null;
              });
            return s;
          })
          .then(function (s) {
            return s || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
          });
      })
      .then(function (s) {
        clearTimeout(slow);
        return fetch("subscribe", { method: "POST", body: JSON.stringify({ k: key, sub: s.toJSON() }) }).then(function (r) {
          if (r.status === 403) {
            tell("error", "this tab's key is out of date");
            say("This tab is out of date. Close it and press Notify me on the project page again.");
            return;
          }
          if (!r.ok) throw new Error("the deck answered " + r.status);
          say("Notifications are on for every project. You can close this tab; they arrive while the browser is running.");
        });
      })
      .catch(function (e) {
        clearTimeout(slow);
        tell("error", e.message);
        say("Could not turn notifications on: " + e.message);
      });
  }
  function blocked() {
    say("Notifications are blocked for this address. Allow them from the icon left of the address, then reload this tab.");
  }
  allow.onclick = function () {
    return Notification.requestPermission().then(function (r) {
      tell("allow", r);
      if (r === "default") {
        say("Not allowed yet. Press the button again and choose Allow.");
        return;
      }
      allow.hidden = true;
      if (r === "granted") subscribe();
      else blocked();
    });
  };
  var N = window.Notification;
  tell(
    "open",
    "secure=" +
      (window.isSecureContext ? "yes" : "no") +
      " permission=" +
      (N ? N.permission : "none") +
      " push=" +
      (window.PushManager && navigator.serviceWorker ? "yes" : "no"),
  );
  if (!window.isSecureContext)
    say(
      "This address cannot send notifications: browsers only allow them over https. In Firefox on this computer you can instead open about:config, set dom.securecontext.allowlist to " +
        location.hostname +
        " and reload this tab.",
    );
  else if (!N || !window.PushManager || !navigator.serviceWorker) say("This browser cannot receive notifications from the deck (private windows cannot).");
  else if (N.permission === "granted") subscribe();
  else if (N.permission === "denied") blocked();
  else {
    say("Get a notification when a task needs you, with no window kept open.");
    allow.hidden = false;
  }
})();
