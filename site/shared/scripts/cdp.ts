/** A small headless-Chromium driver over the DevTools protocol, for the page checks. */
export interface Page {
  send(method: string, params?: object): Promise<any>;
  ev<T = any>(expr: string): Promise<T>;
  logs: string[];
  requests: string[];
  failures: string[];
  goto(url: string, readyExpr?: string, timeoutMs?: number): Promise<void>;
  waitFor(expr: string, timeoutMs?: number): Promise<void>;
  viewport(width: number, fontPx: number, height?: number): Promise<void>;
  shot(path: string, opts?: { selector?: string; full?: boolean; scale?: number; viewport?: boolean }): Promise<void>;
  close(): void;
}

/** `extraArgs`: more Chromium switches, e.g. --blink-settings=textAutosizingEnabled=true,accessibilityFontScaleFactor=1.3 to behave like Chrome on Android with a larger system text size. */
export async function launch(profileDir: string, extraArgs: string[] = []): Promise<Page> {
  const port = 9300 + Math.floor(Math.random() * 500);
  const chrome = Bun.spawn(["/usr/bin/chromium", "--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}/p${port}`, ...extraArgs, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  let t: any;
  for (let i = 0; i < 75 && !t; i++) { await Bun.sleep(200); try { t = (await (await fetch(`http://localhost:${port}/json`)).json()).find((x: any) => x.type === "page"); } catch {} }
  if (!t) { chrome.kill(); throw new Error("chromium did not start"); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map<number, (d: any) => void>();
  const logs: string[] = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data as string);
    if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); return; }
    if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text));
    else if (d.method === "Runtime.consoleAPICalled" && (d.params.type === "error" || d.params.type === "warning")) logs.push(`CONSOLE ${d.params.type} ` + d.params.args.map((a: any) => a.value ?? a.description).join(" "));
    else if (d.method === "Log.entryAdded" && d.params.entry.level === "error") logs.push("LOG " + d.params.entry.text + " " + (d.params.entry.url ?? ""));
    else if (d.method === "Network.requestWillBeSent") requests.push(d.params.request.url);
    else if (d.method === "Network.responseReceived" && d.params.response.status >= 400) failures.push(`${d.params.response.status} ${d.params.response.url}`);
    else if (d.method === "Network.loadingFailed" && !d.params.canceled) failures.push(`failed ${d.params.errorText} (request ${d.params.requestId})`);
  };
  const requests: string[] = [];
  const failures: string[] = [];
  const send = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
    const my = ++id;
    const timer = setTimeout(() => reject(new Error(`CDP ${method} timed out`)), 30000);
    pending.set(my, (d) => { clearTimeout(timer); d.error ? reject(new Error(`${method}: ${d.error.message}`)) : resolve(d.result); });
    ws.send(JSON.stringify({ id: my, method, params }));
  });
  const ev = async (expr: string) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${expr.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const waitFor = async (expr: string, timeoutMs = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { if (await ev(`!!(${expr})`)) return; await Bun.sleep(50); }
    throw new Error(`timed out waiting for ${expr}`);
  };
  await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable"); await send("Network.enable");
  let vp = { width: 390, height: 900 };
  const page: Page & { requests: string[]; failures: string[] } = {
    send, ev, logs, requests, failures, waitFor,
    async goto(url, readyExpr, timeoutMs) { await send("Page.navigate", { url }); await Bun.sleep(150); if (readyExpr) await waitFor(readyExpr, timeoutMs); },
    async viewport(width, fontPx, height = 900) {
      vp = { width, height };
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await send("Page.setFontSizes", { fontSizes: { standard: fontPx, fixed: Math.round(fontPx * 0.8125) } });
    },
    async shot(path, opts = {}) {
      let clip: any;
      if (opts.selector) {
        const box = await ev(`(r => r && ({x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height}))(document.querySelector(${JSON.stringify(opts.selector)})?.getBoundingClientRect())`);
        if (!box) throw new Error(`no element ${opts.selector}`);
        clip = { ...box, scale: opts.scale ?? 1 };
      } else if (opts.full) {
        // Grow the viewport to the page instead of captureBeyondViewport, which re-lays the page out
        // without the emulated default font size.
        const m = await send("Page.getLayoutMetrics");
        const h = Math.min(Math.ceil(m.cssContentSize.height), 16000);
        await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: h, deviceScaleFactor: 1, mobile: false });
        await Bun.sleep(300);
        const r = await send("Page.captureScreenshot", { format: "png" });
        await Bun.write(path, Buffer.from(r.data, "base64"));
        await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: false });
        return;
      }
      // opts.viewport: capture exactly what is on screen, leaving layout and scroll untouched
      const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !opts.viewport, ...(clip ? { clip } : {}) });
      await Bun.write(path, Buffer.from(r.data, "base64"));
    },
    close() { ws.close(); chrome.kill(); },
  };
  return page;
}
