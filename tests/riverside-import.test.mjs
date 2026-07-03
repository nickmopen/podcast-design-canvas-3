// tests/riverside-import.test.mjs — Riverside share-link manifest parsing:
// the declared sample link round-trips into three synced speaker tracks, and
// unsupported/garbled links fail with a recoverable, user-readable reason
// (track resolution/generation is DOM/MediaRecorder work covered by the
// headless verify-riverside-import.mjs check).
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPDC } from "./_load.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PDC = loadPDC(root);
const RV = PDC.riverside;

test("the declared sample link is a supported Riverside import link", () => {
  assert.ok(RV.SAMPLE_LINK.includes("#pdc-manifest="), "sample link carries an encoded manifest");
  assert.equal(RV.isSupportedLink(RV.SAMPLE_LINK), true);
  assert.equal(RV.isSupportedLink("https://riverside.fm/share/nope"), false);
  assert.equal(RV.isSupportedLink(""), false);
});

test("parseManifest resolves the sample link into Host/Guest1/Guest2 gen tracks", () => {
  const parsed = RV.parseManifest(RV.SAMPLE_LINK);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.manifest.tracks.map((t) => t.role), ["host", "guest1", "guest2"]);
  assert.ok(parsed.manifest.tracks.every((t) => t.gen && t.name.endsWith(".webm")), "each track is a local gen track");
  assert.equal(typeof parsed.manifest.episode, "string");
});

test("parseManifest reads a manifest from the fragment or the query", () => {
  const b64 = RV.SAMPLE_LINK.split("#pdc-manifest=")[1];
  assert.equal(RV.parseManifest("https://x.test/s#pdc-manifest=" + b64).ok, true, "fragment form");
  assert.equal(RV.parseManifest("https://x.test/s?pdc-manifest=" + b64).ok, true, "query form");
});

test("parseManifest rejects unsupported, garbled, and empty links with a reason", () => {
  assert.match(RV.parseManifest("").error, /not a supported/i);
  assert.match(RV.parseManifest("https://riverside.fm/share/abc").error, /not a supported/i);
  assert.match(RV.parseManifest("https://x.test/s#pdc-manifest=%%%notbase64%%%").error, /decoded/i);
});

test("parseManifest needs at least two valid speaker tracks", () => {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const oneTrack = { tracks: [{ role: "host", gen: { color: "#111" } }] };
  assert.match(RV.parseManifest("https://x.test/s#pdc-manifest=" + b64(oneTrack)).error, /at least two/i);
  const badRoles = { tracks: [{ role: "nope", gen: {} }, { role: "other", url: "data:video/webm;base64,AA" }] };
  assert.match(RV.parseManifest("https://x.test/s#pdc-manifest=" + b64(badRoles)).error, /local speaker tracks|at least two/i);
  const twoGood = { episode: "E", tracks: [{ role: "host", gen: {} }, { role: "guest1", url: "data:video/webm;base64,AA" }] };
  const ok = RV.parseManifest("https://x.test/s#pdc-manifest=" + b64(twoGood));
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(ok.manifest.tracks.map((t) => t.role), ["host", "guest1"]);
});

test("only local track sources are in scope: http(s) track URLs are rejected", () => {
  assert.equal(RV.isLocalTrackUrl("data:video/webm;base64,AA"), true);
  assert.equal(RV.isLocalTrackUrl("blob:https://x.test/abc"), true);
  assert.equal(RV.isLocalTrackUrl("https://cdn.riverside.fm/a.webm"), false);
  assert.equal(RV.isLocalTrackUrl("http://example.com/a.webm"), false);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // A manifest whose only non-gen track is a remote URL drops that track, so it
  // falls short of two usable local tracks and is rejected (network is deferred).
  const remote = { tracks: [{ role: "host", gen: {} }, { role: "guest1", url: "https://cdn.riverside.fm/g1.webm" }] };
  assert.match(RV.parseManifest("https://x.test/s#pdc-manifest=" + b64(remote)).error, /at least two local/i);
  // A remote URL is stripped even when the track is otherwise kept via gen.
  const mixed = { tracks: [
    { role: "host", gen: {} },
    { role: "guest1", gen: {}, url: "https://cdn.riverside.fm/g1.webm" },
  ] };
  const parsed = RV.parseManifest("https://x.test/s#pdc-manifest=" + b64(mixed));
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(parsed.manifest.tracks[1].url, null, "remote url is dropped, gen is kept");
});

test("parseManifest de-duplicates repeated roles, keeping the first", () => {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const dup = { tracks: [
    { role: "host", name: "a.webm", gen: {} },
    { role: "host", name: "b.webm", gen: {} },
    { role: "guest1", name: "c.webm", gen: {} },
  ] };
  const parsed = RV.parseManifest("https://x.test/s#pdc-manifest=" + b64(dup));
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.manifest.tracks.map((t) => t.name), ["a.webm", "c.webm"]);
});
