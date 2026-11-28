(() => {
  const statusEl = document.getElementById("status");
  const setStatus = (msg) => {
    if (statusEl) statusEl.textContent = msg;
  };

  async function start() {
    if (typeof window.magpie === "undefined") {
      setStatus("Magpie bridge not available.");
      return;
    }

    const theme = await window.magpie.ready;
    const opts = (await window.magpie.options?.get?.().catch(() => ({}))) || {};
    const rawPort = opts.diagnosticsPort;
    const parsedPort =
      rawPort !== undefined && rawPort !== null && String(rawPort).trim() !== ""
        ? Number(rawPort)
        : 3489;
    const port =
      Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 3489;

    if (port === 0) {
      setStatus("BlazeAPI diagnostics server is disabled (diagnosticsPort = 0).");
      return;
    }

    const serviceBase = window.magpie.service || "http://127.0.0.1:" + port + "/";
    const params = new URLSearchParams();
    params.set("dark", theme?.dark ? "1" : "0");
    if (theme?.tokens && typeof theme.tokens === "object") {
      const safeTokens = {};
      for (const k of ["bg", "fg", "muted", "card", "line", "accent", "accent-soft"]) {
        if (typeof theme.tokens[k] === "string") safeTokens[k] = theme.tokens[k];
      }
      if (Object.keys(safeTokens).length > 0) {
        params.set("tokens", JSON.stringify(safeTokens));
      }
    }

    const targetUrl = serviceBase.replace(/#.*$/, "") + "#" + params.toString();
    location.replace(targetUrl);
  }

  start().catch((err) => {
    setStatus("Could not open BlazeAPI diagnostics: " + (err?.message || err));
  });
})();
