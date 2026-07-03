// scripts/verify-riverside-import.mjs
// Drives the shipped app in headless Chrome and proves issue #195 end to end:
// paste the repo's DECLARED sample Riverside-style manifest link into the real
// import control, click Import, and confirm Host, Guest 1, and Guest 2 populate
// with real synced video tracks that render in the composed preview (three
// distinct speaker colors) immediately — no manual upload. Then switch Split,
// Stack, and Spotlight and confirm the imported tracks keep rendering, click the
// real Export action and load the produced file back into a <video> with real
// dimensions / non-trivial bytes / a non-blank frame, and finally paste an
// unsupported link to confirm a visible error appears while the imported setup
// and export readiness stay intact. The sample link's tracks are generated in
// the browser (no network), so this is fully reproducible in the sandbox. No
// committed media, mock previews, verifier-only product paths, or seeded files.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    "google-chrome",
    "chromium",
    "chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);
  for (const c of candidates) if (spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0) return c;
  throw new Error("Chrome/Chromium was not found. Set CHROME_BIN to run Riverside-import verification.");
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      child.off("exit", onExit);
      resolve(ok);
    };
    const onExit = () => finish(true);
    const t = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
  });
}

async function stopChrome(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  if (await waitForExit(child, 2000)) return;
  child.kill("SIGKILL");
  await waitForExit(child, 2000);
}

async function removeDirEventually(dir) {
  for (let i = 0; i < 8; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      if (i === 7) return;
      await sleep(100 * (i + 1));
    }
  }
}

async function fetchJson(url, attempts = 60) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
      last = new Error("HTTP " + r.status);
    } catch (e) {
      last = e;
    }
    await sleep(250);
  }
  throw last;
}

function connectWebSocket(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  let id = 0;
  ws.addEventListener("message", (event) => {
    const m = JSON.parse(event.data);
    if (!m.id || !pending.has(m.id)) return;
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(JSON.stringify(m.error)));
    else resolve(m.result);
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const send = (method, params = {}) => {
    const callId = ++id;
    ws.send(JSON.stringify({ id: callId, method, params }));
    return new Promise((resolve, reject) => pending.set(callId, { resolve, reject }));
  };
  return { ws, ready, send };
}

const browserExpression = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const assert = (c, m) => { if (!c) throw new Error(m); };
  const waitFor = async (fn, label, tries) => {
    for (let i = 0; i < (tries || 200); i++) { if (fn()) return; await sleep(50); }
    throw new Error(label);
  };
  const typeInto = (input, v) => { input.value = v; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true })); };

  const stage = () => document.querySelector("#stage-canvas");
  // Whole-stage pixel stats: the three imported speakers render as distinct
  // solid colors (host red, guest1 green, guest2 blue) over the near-black
  // placeholder, so their simultaneous presence proves all three tracks import.
  function stageStats() {
    const c = stage();
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let bright = 0, red = 0, green = 0, blue = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (r > 60 || g > 60 || b > 60) bright++;
      if (r > 120 && g < 90 && b < 90) red++;
      if (g > 110 && r < 90 && b < 170) green++;
      if (b > 140 && r < 90 && g < 150) blue++;
    }
    return { bright: bright / n, red: red / n, green: green / n, blue: blue / n };
  }
  const bucketStatus = (b) => (document.querySelector('[data-status="' + b + '"]').textContent || "").trim();
  const bucketFilled = (b) => document.querySelector('.bucket[data-bucket="' + b + '"]').classList.contains("filled");

  await waitFor(() => window.PDC && window.PDC.riverside && document.querySelector("#import-link")
    && document.querySelector("#import-run") && document.querySelector("#import-sample")
    && document.querySelector("#export") && stage()
    && document.querySelector('[data-status="host"]'),
    "shipped Riverside import + bucket + export controls should exist");

  const SAMPLE_LINK = window.PDC.riverside.SAMPLE_LINK;
  assert(typeof SAMPLE_LINK === "string" && SAMPLE_LINK.indexOf("#pdc-manifest=") !== -1, "repo should declare a sample Riverside link");

  // Baseline: buckets empty, preview in placeholder (near-black) before import.
  assert(bucketStatus("host") === "No file" && bucketStatus("guest1") === "No file", "buckets should start empty");
  assert(stageStats().bright < 0.15, "preview should start in its empty placeholder state");

  // PASTE the declared sample link and click the real Import button (mirrors the
  // maintainer pasting the repo's declared sample manifest link).
  typeInto(document.querySelector("#import-link"), SAMPLE_LINK);
  document.querySelector("#import-run").click();

  // Buckets populate with real playable tracks and the preview composes all
  // three speakers — asserted right after Import, no scrub/play choreography.
  await waitFor(() => document.querySelectorAll("video[data-speaker]").length === 3, "three speaker decoder videos should exist after import", 400);
  await waitFor(() => bucketStatus("host") !== "No file" && bucketStatus("guest1") !== "No file" && bucketStatus("guest2") !== "No file",
    "Host, Guest 1, and Guest 2 buckets should populate from the imported link", 400);
  assert(bucketFilled("host") && bucketFilled("guest1") && bucketFilled("guest2"), "all three speaker rows should be marked filled");
  await waitFor(() => {
    const s = stageStats();
    return s.bright > 0.5 && s.red > 0.02 && s.green > 0.02 && s.blue > 0.02;
  }, "composed preview should render all three imported speaker tracks (red host + green guest1 + blue guest2)", 400);
  const importedStats = stageStats();
  const status = (document.querySelector("#import-status").textContent || "");
  assert(/import/i.test(status), "a success status should confirm the import: " + status);
  assert(document.querySelector("#import-error").hidden, "no error should be shown on a successful import");

  // PRESET SWITCHES: imported tracks keep rendering across recomposed layouts.
  const presetStats = {};
  for (const presetId of ["stack", "spotlight", "split"]) {
    document.querySelector('[data-preset="' + presetId + '"]').click();
    await waitFor(() => stage().dataset.preset === presetId, presetId + " preset should apply");
    await waitFor(() => stageStats().bright > 0.4, presetId + " preview should keep rendering the imported tracks", 120);
    presetStats[presetId] = stageStats();
  }

  // EXPORT: the imported tracks flow into the real export action.
  await waitFor(() => !document.querySelector("#export").disabled, "Export should be enabled after import");
  document.querySelector("#export").click();
  await waitFor(
    () => document.querySelector("#export-download") && document.querySelector("#export-playback"),
    "export should produce a downloadable result", 800,
  );
  const resultText = document.querySelector("#export-result").textContent || "";
  assert(!/failed/i.test(resultText), "export must not report failure: " + resultText);
  const href = document.querySelector("#export-download").getAttribute("href");
  assert(href && href.indexOf("blob:") === 0, "download link should be a real blob URL");
  const blob = await (await fetch(href)).blob();
  assert(blob.size > 4096, "exported file should carry real bytes, got " + blob.size);
  const v = document.createElement("video");
  v.muted = true; v.src = URL.createObjectURL(blob);
  await new Promise((r) => { v.onloadedmetadata = r; v.onerror = r; setTimeout(r, 5000); });
  assert(v.videoWidth > 0 && v.videoHeight > 0, "exported file should be a playable video with real dimensions");
  if (!isFinite(v.duration)) { v.currentTime = 1e7; await waitFor(() => isFinite(v.duration), "exported duration should resolve", 200); }
  await new Promise((resolve) => {
    let done = false; const fin = () => { if (done) return; done = true; resolve(); };
    v.addEventListener("seeked", fin); setTimeout(fin, 4000);
    try { v.currentTime = Math.min(1, (v.duration || 2) / 2); } catch (e) { fin(); }
  });
  const probe = document.createElement("canvas");
  probe.width = v.videoWidth; probe.height = v.videoHeight;
  probe.getContext("2d").drawImage(v, 0, 0, probe.width, probe.height);
  const pd = probe.getContext("2d").getImageData(0, 0, probe.width, probe.height).data;
  let exBright = 0; for (let i = 0; i < pd.length; i += 4) { if (pd[i] > 60 || pd[i + 1] > 60 || pd[i + 2] > 60) exBright++; }
  assert(exBright / (pd.length / 4) > 0.3, "exported frame should be non-blank composed video");

  // INVALID LINK: a visible error appears and the imported setup + export
  // readiness stay intact (nothing wiped).
  typeInto(document.querySelector("#import-link"), "https://riverside.fm/share/not-a-real-import");
  document.querySelector("#import-run").click();
  await waitFor(() => !document.querySelector("#import-error").hidden && document.querySelector("#import-error").textContent.trim(),
    "an unsupported link should show a visible user-facing error");
  assert(bucketStatus("host") !== "No file" && bucketStatus("guest1") !== "No file" && bucketStatus("guest2") !== "No file",
    "the previously imported speaker setup must remain intact after a bad link");
  assert(document.querySelectorAll("video[data-speaker]").length === 3, "imported decoder videos should still be present after a bad link");
  assert(!document.querySelector("#export").disabled, "export readiness should remain intact after a bad link");

  return {
    importedStats,
    buckets: { host: bucketStatus("host"), guest1: bucketStatus("guest1"), guest2: bucketStatus("guest2") },
    presetStats,
    exportBytes: blob.size,
    exportBright: Number((exBright / (pd.length / 4)).toFixed(3)),
    badLinkError: document.querySelector("#import-error").textContent.trim(),
  };
})()
`;

async function main() {
  const chrome = findChrome();
  const port = await getFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdc-riverside-"));
  const entryUrl = pathToFileURL(path.join(root, "index.html")).href;
  const child = spawn(chrome, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--autoplay-policy=no-user-gesture-required",
    "--allow-file-access-from-files",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    entryUrl,
  ]);
  try {
    const targets = await fetchJson(`http://127.0.0.1:${port}/json`);
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("Chrome did not expose a page target");
    const { ws, ready, send } = connectWebSocket(page.webSocketDebuggerUrl);
    await ready;
    await send("Runtime.enable");
    const result = await send("Runtime.evaluate", {
      expression: browserExpression,
      awaitPromise: true,
      returnByValue: true,
      timeout: 120000,
    });
    ws.close();
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    console.log("verify-riverside-import: OK - sample Riverside link imports three synced speaker tracks into preview and export");
    console.log(JSON.stringify(result.result.value, null, 2));
  } finally {
    await stopChrome(child);
    await removeDirEventually(profileDir);
  }
}

main().catch((e) => {
  console.error(`verify-riverside-import: ${e.message}`);
  process.exit(1);
});
