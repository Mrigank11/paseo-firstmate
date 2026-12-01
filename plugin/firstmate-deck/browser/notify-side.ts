// The project page's side of "Notify me": the button opens the opt-in tab. The address arrives in FD_NOTIFY_CFG.
export {};

(function () {
  var b = document.getElementById("fd-notify");
  if (b)
    b.addEventListener("click", function () {
      window.open(FD_NOTIFY_CFG.url, "_blank");
    });
})();
