(() => {
  const button = document.getElementById("installApp");
  const help = document.getElementById("installHelp");
  const standalone = window.matchMedia("(display-mode: standalone)");
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const mobile = ios || /Android/.test(navigator.userAgent);
  let promptEvent = null;
  function refresh() {
    button.hidden = standalone.matches || navigator.standalone || !(mobile || promptEvent);
    if (button.hidden) help.hidden = true;
  }
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    promptEvent = event;
    refresh();
  });
  window.addEventListener("appinstalled", () => {
    promptEvent = null;
    button.hidden = help.hidden = true;
  });
  standalone.addEventListener("change", refresh);
  button.addEventListener("click", async () => {
    if (promptEvent) {
      const event = promptEvent;
      promptEvent = null;
      try {
        await event.prompt();
        await event.userChoice;
        return;
      } catch {
        // The browser may have withdrawn its installation prompt.
      }
    }
    help.textContent = ios
      ? "У Safari натисніть «Поширити» → «На Початковий екран» → «Додати»."
      : "У Chrome натисніть ⋮ → «Установити й створити ярлик» або «Додати на головний екран» і підтвердьте.";
    help.hidden = false;
    help.scrollIntoView({ block: "nearest" });
  });
  refresh();
})();
