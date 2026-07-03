// app/riverside-import.js — import a Riverside-style share link into the normal
// speaker setup. A share link carries an encoded manifest of synced speaker
// tracks in its fragment (#pdc-manifest=<base64url JSON>); the importer decodes
// it, resolves each track into a real playable WebM File, and hands them to the
// same Host/Guest bucket → preview → export flow that manual uploads use.
//
// Track sources are LOCAL by design (this step defers real Riverside network
// access): a track may carry a `gen` spec that the importer renders into a real
// in-browser WebM (canvas.captureStream + MediaRecorder, with an audio tone), or
// a `url` that is a same-page data:/blob: source. The repo's DECLARED sample
// link (PDC.riverside.SAMPLE_LINK) uses `gen` tracks, so pasting it always
// produces three real synced speaker videos with no network — reproducible in
// the maintainer's headless sandbox. Classic script — exposed on window.PDC.riverside.
(function () {
  const PDC = (window.PDC = window.PDC || {});

  const ROLES = ["host", "guest1", "guest2"];
  const MANIFEST_KEY = "pdc-manifest";

  function base64UrlEncode(str) {
    const b64 = btoa(unescape(encodeURIComponent(str)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function base64UrlDecode(b64url) {
    let b64 = String(b64url).replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    return decodeURIComponent(escape(atob(b64)));
  }

  // The manifest a real Riverside-style share link would carry, encoded into the
  // repo's declared sample link. Its tracks are `gen` specs so the sample always
  // resolves to real local media in any environment (no network fetch).
  const SAMPLE_MANIFEST = {
    version: 1,
    provider: "riverside",
    episode: "Riverside demo episode",
    tracks: [
      { role: "host", name: "host-riverside.webm", gen: { color: "#b91c1c", tone: 300, label: "Host" } },
      { role: "guest1", name: "guest1-riverside.webm", gen: { color: "#10b981", tone: 440, label: "Guest 1" } },
      { role: "guest2", name: "guest2-riverside.webm", gen: { color: "#2563eb", tone: 540, label: "Guest 2" } },
    ],
  };
  const SAMPLE_LINK =
    "https://riverside.fm/share/pdc-demo-3?ep=demo#" +
    MANIFEST_KEY + "=" + base64UrlEncode(JSON.stringify(SAMPLE_MANIFEST));

  // Pull the encoded manifest out of a share link's fragment or query.
  function extractManifestParam(link) {
    const s = String(link == null ? "" : link).trim();
    if (!s) return null;
    const m = s.match(/[#&?]pdc-manifest=([^&\s]+)/);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch (e) {
      return m[1]; // malformed %-escape: hand back the raw value to fail cleanly at decode
    }
  }

  function isSupportedLink(link) {
    return !!extractManifestParam(link);
  }

  // This step is scoped to LOCAL fixture media only — real Riverside/network
  // fetching is explicitly deferred — so a track URL is usable only when it is a
  // same-page data: or blob: source. http(s) URLs are rejected on purpose.
  function isLocalTrackUrl(url) {
    return typeof url === "string" && /^(data:|blob:)/i.test(url.trim());
  }

  // "" for a valid, usable manifest, otherwise a creator-readable reason. On
  // success returns { ok:true, manifest:{ episode, tracks } }.
  function parseManifest(link) {
    const raw = extractManifestParam(link);
    if (!raw) return { ok: false, error: "That link is not a supported Riverside import link." };
    let json;
    try {
      json = JSON.parse(base64UrlDecode(raw));
    } catch (e) {
      return { ok: false, error: "That Riverside link could not be decoded." };
    }
    if (!json || !Array.isArray(json.tracks) || !json.tracks.length) {
      return { ok: false, error: "That Riverside link contains no speaker tracks." };
    }
    const seen = {};
    const tracks = [];
    json.tracks.forEach(function (t) {
      if (!t || ROLES.indexOf(t.role) === -1 || seen[t.role]) return;
      // Only local fixture sources are in scope: a `gen` spec or a data:/blob:
      // URL. Remote http(s) tracks are ignored (real Riverside fetch is deferred).
      const localUrl = isLocalTrackUrl(t.url) ? t.url : null;
      if (!t.gen && !localUrl) return;
      seen[t.role] = true;
      tracks.push({ role: t.role, name: t.name || t.role + ".webm", gen: t.gen || null, url: localUrl });
    });
    if (tracks.length < 2) {
      return { ok: false, error: "That Riverside link needs at least two local speaker tracks (Host and Guest 1)." };
    }
    return { ok: true, manifest: { episode: json.episode || "Imported episode", tracks: tracks } };
  }

  // Render a real WebM video track in-browser from a `gen` spec — no network.
  // Solid speaker color with a moving marker + label so it is unmistakably real
  // decoded video, plus an audio tone so exports carry audible speaker audio.
  function generateTrack(spec, name) {
    return new Promise(function (resolve) {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(15);
      const mediaTracks = stream.getVideoTracks().slice();
      let ac = null;
      let osc = null;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        ac = new AC();
        osc = ac.createOscillator();
        osc.frequency.value = (spec && spec.tone) || 400;
        const dest = ac.createMediaStreamDestination();
        osc.connect(dest);
        osc.start();
        dest.stream.getAudioTracks().forEach(function (t) { mediaTracks.push(t); });
      } catch (e) {
        /* audio is optional; a video-only track still imports */
      }
      const mixed = new MediaStream(mediaTracks);
      const mime = (window.MediaRecorder && MediaRecorder.isTypeSupported("video/webm;codecs=vp8,opus"))
        ? "video/webm;codecs=vp8,opus"
        : "video/webm";
      const rec = new MediaRecorder(mixed, { mimeType: mime });
      const chunks = [];
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = function () {
        try { if (osc) osc.stop(); } catch (e) {}
        try { if (ac) ac.close(); } catch (e) {}
        stream.getTracks().forEach(function (t) { t.stop(); });
        resolve(new File(chunks, name || "track.webm", { type: "video/webm" }));
      };
      const color = (spec && spec.color) || "#334155";
      const label = (spec && spec.label) || "";
      const started = (typeof performance !== "undefined" ? performance.now() : Date.now());
      rec.start(200);
      const timer = setInterval(function () {
        const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
        const t = (now - started) / 1000;
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        const x = 16 + ((t * 90) % (canvas.width - 40));
        ctx.fillRect(x, canvas.height - 26, 22, 12);
        if (label) {
          ctx.font = "bold 22px system-ui, sans-serif";
          ctx.fillText(label, 16, 34);
        }
        if (t >= 3) {
          clearInterval(timer);
          try { rec.stop(); } catch (e) { /* already stopping */ }
        }
      }, 66);
    });
  }

  function resolveTrack(track) {
    const name = track.name || track.role + ".webm";
    if (track.gen) {
      return generateTrack(track.gen, name).then(function (file) {
        return { role: track.role, name: name, file: file };
      });
    }
    // Only local, same-page sources (data:/blob:) are resolved — these need no
    // network. Remote http(s) media is out of scope for this step and never
    // reaches here (parseManifest drops it).
    if (!isLocalTrackUrl(track.url)) {
      return Promise.reject(new Error("Only local Riverside fixture tracks are supported in this step."));
    }
    return fetch(track.url)
      .then(function (r) { return r.blob(); })
      .then(function (blob) {
        return { role: track.role, name: name, file: new File([blob], name, { type: blob.type || "video/webm" }) };
      });
  }

  // Parse + resolve a share link into real speaker media. Returns
  // { ok, episode, tracks:[{role,name,file}] } or { ok:false, error }.
  function importFromLink(link) {
    const parsed = parseManifest(link);
    if (!parsed.ok) return Promise.resolve(parsed);
    return Promise.all(parsed.manifest.tracks.map(resolveTrack))
      .then(function (resolved) {
        const usable = resolved.filter(function (r) { return r && r.file && r.file.size > 0; });
        if (usable.length < 2) {
          return { ok: false, error: "The Riverside link did not resolve into enough playable speaker tracks." };
        }
        return { ok: true, episode: parsed.manifest.episode, tracks: usable };
      })
      .catch(function () {
        return { ok: false, error: "The Riverside speaker tracks could not be loaded (they must be reachable locally)." };
      });
  }

  PDC.riverside = {
    ROLES: ROLES,
    SAMPLE_LINK: SAMPLE_LINK,
    SAMPLE_MANIFEST: SAMPLE_MANIFEST,
    isSupportedLink: isSupportedLink,
    isLocalTrackUrl: isLocalTrackUrl,
    parseManifest: parseManifest,
    generateTrack: generateTrack,
    importFromLink: importFromLink,
  };
})();
