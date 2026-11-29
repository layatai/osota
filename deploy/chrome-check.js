async (page) => {
  const origin = await page.evaluate(() => location.origin);
  const context = page.context();
  const probe = "osota_" + Date.now().toString(36);
  const startup = [];
  const cdp = await context.newCDPSession(page);

  const dock = (tab) => tab.getByRole("navigation", { name: "Applications" });
  const terminal = (tab) => tab.locator("#osota-terminal");
  const connected = (tab) => terminal(tab).getByText("Connected over QUIC", { exact: true });
  const p95 = (samples) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
  const startupTiming = () => page.evaluate(() => ({
    milliseconds: performance.getEntriesByName("osota-interactive")[0].startTime,
    protocol: performance.getEntriesByType("navigation")[0].nextHopProtocol,
  }));

  await dock(page).getByRole("button", { name: "Files", exact: true }).waitFor();
  startup.push(await startupTiming());
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  for (let run = 0; run < 4; run++) {
    await cdp.send("Network.clearBrowserCache");
    await page.reload();
    await dock(page).getByRole("button", { name: "Files", exact: true }).waitFor();
    startup.push(await startupTiming());
  }

  const files = await page.evaluate(async () => {
    for (let attempt = 0; attempt < 16; attempt++) {
      const url = new URL("/api/files?path=.", location.origin);
      const result = await fetch(url, { cache: "no-store" });
      if (result.ok) {
        const items = await result.json();
        const timing = performance.getEntriesByName(url.href).at(-1);
        return { status: result.status, protocol: timing?.nextHopProtocol, items: items.length };
      }
      if (result.status !== 421) throw new Error("Files returned " + result.status);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error("Chrome did not switch the Files API to HTTP/3");
  });
  if (files.protocol !== "h3") throw new Error("Files API used " + files.protocol);

  for (const name of ["Text Editor", "Notes", "Calculator", "Files"]) {
    await dock(page).getByRole("button", { name, exact: true }).click();
  }
  const visibleApps = await page.locator(".desktop-window:visible").count();
  if (visibleApps !== 5) throw new Error("Expected five visible apps, got " + visibleApps);

  const motion = {};
  for (const [key, label] of [["drag", "Move Files"], ["resize", "Resize Files"]]) {
    const handle = await page.getByRole("button", { name: label, exact: true }).boundingBox();
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.evaluate(() => {
      const probe = window.osotaFrameProbe = { values: [], done: false };
      let previous = 0;
      function sample(now) {
        if (probe.done) return;
        if (previous) probe.values.push(now - previous);
        previous = now;
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    for (let i = 0; i < 132; i++) {
      await page.mouse.move(x + (i % 33) * 3, y + (i % 33) * 2);
      await page.waitForTimeout(9);
    }
    const values = await page.evaluate(() => {
      window.osotaFrameProbe.done = true;
      return window.osotaFrameProbe.values;
    });
    if (values.length < 100) throw new Error("Too few frames to judge " + key);
    const median = [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    if (median < 15 || median > 18) throw new Error("Expected about 60 Hz, frame median was " + median);
    motion[key] = { samples: values.length, medianMs: median, p95Ms: p95(values) };
    await page.mouse.up();
  }

  async function shell(tab, command) {
    await connected(tab).waitFor({ timeout: 20000 });
    await dock(tab).getByRole("button", { name: "Terminal", exact: true }).click();
    await tab.keyboard.type(command);
    await tab.keyboard.press("Enter");
  }

  async function output(tab, pattern) {
    await tab.waitForFunction(({ source }) => new RegExp(source).test(document.querySelector(".xterm-rows")?.textContent ?? ""), { source: pattern.source }, { timeout: 10000 });
    return (await tab.locator(".xterm-rows").textContent()).match(pattern)[1];
  }

  await connected(page).waitFor({ timeout: 20000 });
  await dock(page).getByRole("button", { name: "Terminal", exact: true }).click();
  const echo = [];
  for (let i = 0; i < 50; i++) {
    await page.evaluate(() => {
      const rows = document.querySelector(".xterm-rows");
      const before = rows.textContent;
      window.osotaEcho = NaN;
      document.addEventListener("keydown", () => {
        const start = performance.now();
        function sample(now) {
          if (rows.textContent !== before) window.osotaEcho = performance.now() - start;
          else if (now - start < 1000) requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      }, { once: true, capture: true });
    });
    await page.keyboard.press(i % 2 ? "a" : "b");
    await page.waitForFunction(() => Number.isFinite(window.osotaEcho), { timeout: 2000 });
    echo.push(await page.evaluate(() => window.osotaEcho));
  }
  await page.keyboard.press("Control+u");
  await shell(page, `printf '${probe}_begin_%s\\n' "$$"; sleep 3; printf '${probe}_end_%s\\n' "$$"`);
  const begin = new RegExp(probe + "_begin_(\\d+)");
  const end = new RegExp(probe + "_end_(\\d+)");
  const pid = await output(page, begin);
  if ((await page.locator(".xterm-rows").textContent()).match(end)) {
    throw new Error("The command finished before the client could disconnect");
  }

  await page.goto("about:blank");
  let webTransportEstablished = false;
  cdp.on("Network.webTransportConnectionEstablished", () => { webTransportEstablished = true; });
  await page.waitForTimeout(3400);
  await page.goto(origin);
  await connected(page).waitFor({ timeout: 20000 });
  const retainedPid = await output(page, end);
  await shell(page, `printf '${probe}_reattach_%s\\n' "$$"`);
  const reattachedPid = await output(page, new RegExp(probe + "_reattach_(\\d+)"));
  if (pid !== retainedPid || pid !== reattachedPid || !webTransportEstablished) {
    throw new Error("The shell or the WebTransport attachment was not retained");
  }

  const terminalP95Ms = p95(echo);
  const result = { startup, files, visibleApps, motion, terminalEcho: { samples: echo.length, p95Ms: terminalP95Ms }, reconnect: { sessionRetained: true, gapOutputRetained: true, webTransportEstablished } };
  console.log(JSON.stringify(result));
  if (startup.some((run) => run.milliseconds > 2000) || motion.drag.p95Ms > 20 || motion.resize.p95Ms > 20 || terminalP95Ms > 150) {
    throw new Error("Osota missed at least one release target");
  }
  return result;
}
