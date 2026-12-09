/* Bluetooth Finder — dev code "find". Lists nearby BLE devices with live signal strength
   (RSSI) so a lost device can be found hotter/colder. Highlights Combustion Inc probes
   (Bluetooth company ID 0x09C7). Standalone: touches nothing else in the app. */
(function () {
  "use strict";
  var COMBUSTION = 0x09c7;
  var PROBE_SVC = "00000100-caab-3792-3d44-97ae51c1407a"; // Combustion probe status service
  var NUS_SVC = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";   // Nordic UART (Combustion probe)
  var CODE = "find";
  var devs = {}; // id -> {name, rssi[], last, combustion, product, serial}
  var target = null, scan = null, audioCtx = null, beepTimer = null, ui = null, renderTimer = null;

  function el(tag, css, html) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function parseCombustion(md) {
    try {
      if (!md || !md.get) return null;
      var dv = md.get(COMBUSTION);
      if (!dv) return null;
      var p = dv.getUint8(0);
      var ser = dv.byteLength >= 5 ? dv.getUint32(1, true).toString(16).toUpperCase() : "?";
      var kind = p === 1 ? "Predictive probe" : p === 2 ? "Display / MeatNet node" : p === 3 ? "Booster" : "Combustion device (type " + p + ")";
      return { product: kind, serial: ser };
    } catch (e) { console.warn("[bt_finder] parse " + (e && e.name)); return null; }
  }

  function onAdv(ev) {
    var d = ev.device || {}, id = d.id || (ev.name || "?");
    var r = devs[id] || (devs[id] = { id: id, name: "", rssi: [], last: 0, combustion: false });
    r.name = ev.name || d.name || r.name || "(no name)";
    var c = parseCombustion(ev.manufacturerData);
    if (c) { r.combustion = true; r.product = c.product; r.serial = c.serial; }
    if (typeof ev.rssi === "number") { r.rssi.push(ev.rssi); if (r.rssi.length > 8) r.rssi.shift(); r.trail = r.trail || []; r.trail.push([Date.now(), ev.rssi]); if (r.trail.length > 300) r.trail.shift(); }
    r.last = Date.now();
    if (!target && r.combustion && r.product === "Predictive probe") target = id;
  }

  function avg(a) { if (!a.length) return null; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return Math.round(s / a.length); }
  function feel(rssi) {
    if (rssi == null) return ["no signal", "#666"];
    if (rssi >= -50) return ["RIGHT HERE (within ~1 ft)", "#2ecc71"];
    if (rssi >= -62) return ["VERY CLOSE (same spot)", "#7bd36a"];
    if (rssi >= -72) return ["CLOSE (same room)", "#d7c74a"];
    if (rssi >= -82) return ["NEARBY (next room)", "#e39a3b"];
    return ["FAR / through walls", "#d9534f"];
  }

  // Walk guide: compares the last 3 s to the 3 s before. Bluetooth gives distance, not direction,
  // so the guide says KEEP GOING (warmer) or TURN AROUND (colder), plus the strongest spot so far.
  function walkGuide(t) {
    var tr = t.trail || [], now = Date.now(), a = [], b = [], best = -999, i;
    for (i = 0; i < tr.length; i++) { var dt = now - tr[i][0]; if (dt < 3000) a.push(tr[i][1]); else if (dt < 6000) b.push(tr[i][1]); if (tr[i][1] > best) best = tr[i][1]; }
    var ra = avg(a), rb = avg(b), arrow = "•", word = "Hold still a second…", col = "#aaa";
    if (ra != null && rb != null) {
      var d = ra - rb;
      if (d >= 3) { arrow = "⬆"; word = "WARMER — keep going this way"; col = "#2ecc71"; }
      else if (d <= -3) { arrow = "⬇"; word = "COLDER — turn around"; col = "#d9534f"; }
      else { arrow = "↻"; word = "SAME — turn in place slowly, walk toward the strongest side"; col = "#d7c74a"; }
    }
    var pts = tr.slice(-120), w = 300, h = 70, path = "";
    for (i = 0; i < pts.length; i++) { var x = pts.length < 2 ? 0 : (i / (pts.length - 1)) * w, y = h - Math.max(0, Math.min(1, (pts[i][1] + 100) / 60)) * h; path += (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1); }
    return '<div style="display:flex;align-items:center;gap:12px;margin:8px 0"><div style="font-size:56px;line-height:1;color:' + col + '">' + arrow + '</div><div style="font-size:18px;font-weight:700;color:' + col + '">' + word + '</div></div>' +
      '<div style="font-size:12px;opacity:.7">Signal trail (last ~2 min, up = closer) · strongest so far: ' + (best > -999 ? best + " dBm" : "--") + '</div>' +
      '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:70px;background:#11131D;border-radius:8px;margin:4px 0 8px"><path d="' + path + '" fill="none" stroke="#e39a3b" stroke-width="2"/></svg>';
  }

  function beepLoop() {
    clearTimeout(beepTimer);
    if (!ui || !target || !devs[target]) { beepTimer = setTimeout(beepLoop, 500); return; }
    var r = devs[target], a = avg(r.rssi), stale = Date.now() - r.last > 4000;
    if (a != null && !stale && audioCtx) {
      try {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.frequency.value = 500 + Math.max(0, Math.min(60, a + 100)) * 15;
        g.gain.value = 0.15; o.connect(g); g.connect(audioCtx.destination);
        o.start(); o.stop(audioCtx.currentTime + 0.06);
      } catch (e) { console.warn("[bt_finder] beep " + (e && e.name)); }
    }
    // faster beeps when closer: -100 dBm -> 1.5 s, -45 dBm -> 0.12 s
    var ms = a == null || stale ? 800 : Math.max(120, Math.min(1500, 1500 - (a + 100) * 25));
    beepTimer = setTimeout(beepLoop, ms);
  }

  function render() {
    if (!ui) return;
    var now = Date.now(), list = Object.keys(devs).map(function (k) { return devs[k]; });
    list.sort(function (a, b) { if (a.combustion !== b.combustion) return a.combustion ? -1 : 1; return (avg(b.rssi) || -999) - (avg(a.rssi) || -999); });
    var t = target && devs[target];
    if (t) {
      var a = avg(t.rssi), f = feel(a), age = Math.round((now - t.last) / 1000);
      ui.big.innerHTML = '<div style="font-size:13px;opacity:.7">TRACKING</div><div style="font-size:18px;font-weight:600">' + esc(t.name) + (t.product ? " · " + esc(t.product) : "") + (t.serial ? " · SN " + esc(t.serial) : "") +
        '</div><div style="font-family:Anton,Inter,sans-serif;font-size:72px;line-height:1;color:' + f[1] + '">' + (a == null ? "--" : a) + '<span style="font-size:22px"> dBm</span></div>' +
        '<div style="font-size:20px;font-weight:700;color:' + f[1] + '">' + f[0] + '</div>' +
        '<div style="height:14px;background:#11131D;border-radius:7px;margin:10px 0;overflow:hidden"><div style="height:100%;width:' + (a == null ? 0 : Math.max(2, Math.min(100, (a + 100) * 1.8))) + '%;background:' + f[1] + '"></div></div>' +
        (t.link ? '<div style="font-size:14px;margin-top:6px">Link: <b>' + esc(t.link) + '</b></div>' : '') +
        walkGuide(t) +
        '<div style="font-size:12px;opacity:.7">' + (age > 4 ? "No packet for " + age + " s — keep walking / it may be asleep in its charger or dead" : "last packet " + age + " s ago") + '</div>';
    } else {
      ui.big.innerHTML = '<div style="opacity:.8">Scanning… no Combustion probe seen yet. Tap any device below to track it.</div>';
    }
    ui.list.innerHTML = list.slice(0, 60).map(function (r) {
      var a = avg(r.rssi), f = feel(a), age = Math.round((now - r.last) / 1000);
      return '<div data-id="' + esc(r.id) + '" style="display:flex;justify-content:space-between;gap:8px;padding:10px;margin:4px 0;border-radius:10px;background:' + (r.id === target ? "#2a3150" : "#1A1D2A") + ';border:1px solid ' + (r.combustion ? "#e39a3b" : "#2a2d3a") + '">' +
        '<div style="min-width:0"><div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + (r.combustion ? "🌡️ " : "") + esc(r.name) + '</div><div style="font-size:11px;opacity:.6">' + (r.product ? esc(r.product) + " · SN " + esc(r.serial) + " · " : "") + age + ' s ago</div></div>' +
        '<div style="font-weight:700;color:' + f[1] + ';white-space:nowrap">' + (a == null ? "--" : a + " dBm") + '</div></div>';
    }).join("") || '<div style="opacity:.6;padding:10px">Nothing heard yet.</div>';
  }

  async function startScan() {
    var bt = navigator.bluetooth;
    try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { console.warn("[bt_finder] audio " + (e && e.name)); }
    if (!bt) { ui.msg.textContent = "No Web Bluetooth here. On iPhone open Switch Studio in Bluefy."; return; }
    var mode = startScan.mode || "probe";
    // Full passive scan (all devices + RSSI) only when asked and supported.
    if (mode === "scan") {
      if (!bt.requestLEScan) { ui.msg.textContent = "This browser has no full scan. Use 'Find my thermometer' or 'Show ALL devices'."; return; }
      try {
        scan = await bt.requestLEScan({ acceptAllAdvertisements: true, keepRepeatedDevices: true });
        bt.addEventListener("advertisementreceived", onAdv);
        ui.msg.textContent = "Scanning every Bluetooth device nearby. The probe is outlined orange. Closer to 0 = closer.";
      } catch (e) { console.warn("[bt_finder] requestLEScan " + (e && e.name)); ui.msg.textContent = "Full scan refused: " + (e && e.name) + " " + (e && e.message || ""); }
      return;
    }
    // requestDevice is the FIRST await so the tap still counts as a user gesture (iOS/Bluefy).
    try {
      var dev;
      if (mode === "probe") {
        // Matches the probe by its own GATT services too, so a probe already connected to the
        // phone (Combustion app) can be returned by iOS even if the manufacturer filter is unsupported.
        var base = [{ services: [PROBE_SVC] }, { services: [NUS_SVC] }, { namePrefix: "CP" }, { namePrefix: "Combustion" }];
        try {
          dev = await bt.requestDevice({ filters: base.concat([{ manufacturerData: [{ companyIdentifier: COMBUSTION }] }]), optionalServices: [PROBE_SVC, NUS_SVC], optionalManufacturerData: [COMBUSTION] });
        } catch (e) {
          if (!e || e.name !== "TypeError") throw e; // browser rejects the manufacturer filter: retry without it
          dev = await bt.requestDevice({ filters: base, optionalServices: [PROBE_SVC, NUS_SVC] });
        }
      } else {
        dev = await bt.requestDevice({ acceptAllDevices: true, optionalServices: [PROBE_SVC, NUS_SVC], optionalManufacturerData: [COMBUSTION] });
      }
      target = dev.id;
      linkGatt(dev);
      devs[dev.id] = devs[dev.id] || { id: dev.id, name: dev.name || "(no name)", rssi: [], last: Date.now(), combustion: false };
      if (dev.watchAdvertisements) {
        dev.addEventListener("advertisementreceived", onAdv);
        await dev.watchAdvertisements();
        ui.msg.textContent = "Watching " + (dev.name || "device") + ". Walk around: beeps speed up and the number rises as you get closer.";
      } else {
        ui.msg.textContent = "This browser can't stream signal strength for a picked device. Use the picker list itself: re-open it in each room — the device shows up only when in range.";
      }
    } catch (e) { console.warn("[bt_finder] requestDevice " + (e && e.name)); ui.msg.textContent = "Picker closed or failed: " + (e && e.name) + " — " + (e && e.message || "") + ". Try 'Show ALL devices'."; }
  }

  // Also hold a GATT link: proves the probe is alive and reachable even if no advertisements arrive.
  async function linkGatt(dev) {
    var r = devs[dev.id];
    try {
      dev.addEventListener("gattserverdisconnected", function () { if (devs[dev.id]) devs[dev.id].link = "LOST — out of range or battery died"; });
      var srv = await dev.gatt.connect();
      if (r) r.link = "connected";
      try {
        var s = await srv.getPrimaryService(PROBE_SVC);
        var ch = (await s.getCharacteristics())[0];
        if (ch && ch.properties.notify) { ch.addEventListener("characteristicvaluechanged", function () { if (devs[dev.id]) { devs[dev.id].last = Date.now(); devs[dev.id].link = "connected · live data"; } }); await ch.startNotifications(); }
      } catch (e) { console.warn("[bt_finder] probe svc " + (e && e.name)); }
    } catch (e) { console.warn("[bt_finder] gatt " + (e && e.name)); if (r) r.link = "no GATT link (" + (e && e.name) + ")"; }
  }

  function stop() {
    try { if (scan && scan.stop) scan.stop(); } catch (e) { console.warn("[bt_finder] stop " + (e && e.name)); }
    try { if (navigator.bluetooth) navigator.bluetooth.removeEventListener("advertisementreceived", onAdv); } catch (e) { console.warn("[bt_finder] rm " + (e && e.name)); }
    scan = null; clearInterval(renderTimer); clearTimeout(beepTimer);
    if (ui) ui.root.remove(); ui = null;
  }

  function open() {
    if (ui) return;
    var root = el("div", "position:fixed;inset:0;z-index:99999;background:#11131D;color:#fff;font-family:Inter,system-ui,sans-serif;overflow:auto;padding:calc(env(safe-area-inset-top) + 12px) 16px 40px");
    root.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><div style="font-family:Anton,Inter,sans-serif;font-size:26px;letter-spacing:.5px">BLUETOOTH FINDER</div><button id="btfClose" style="background:#2a2d3a;color:#fff;border:0;border-radius:10px;padding:8px 14px;font-size:15px">Close</button></div>';
    var msg = el("div", "font-size:13px;opacity:.8;margin:8px 0", "Tap Start. Then walk room to room slowly; hold the phone flat and turn in place — signal jumps around, watch the trend over a few seconds.");
    var go = el("button", "width:100%;padding:16px;margin:6px 0 12px;border:0;border-radius:12px;background:#e39a3b;color:#11131D;font-size:18px;font-weight:700", "Find my thermometer");
    var big = el("div", "background:#1A1D2A;border-radius:14px;padding:14px;margin-bottom:10px");
    var list = el("div");
    root.appendChild(msg); root.appendChild(go); root.appendChild(big); root.appendChild(list);
    document.body.appendChild(root);
    ui = { root: root, msg: msg, big: big, list: list };
    root.querySelector("#btfClose").onclick = stop;
    go.onclick = function () { startScan.mode = "probe"; go.textContent = "Find my thermometer"; startScan(); };
    var all = el("button", "width:49%;padding:12px;margin:0 2% 12px 0;border:0;border-radius:12px;background:#2a2d3a;color:#fff;font-size:15px", "Show ALL devices");
    var full = el("button", "width:49%;padding:12px;margin:0 0 12px;border:0;border-radius:12px;background:#2a2d3a;color:#fff;font-size:15px", "Scan everything");
    all.onclick = function () { startScan.mode = "all"; startScan(); };
    full.onclick = function () { startScan.mode = "scan"; startScan(); };
    root.insertBefore(all, big); root.insertBefore(full, big);
    list.addEventListener("click", function (e) { var row = e.target.closest && e.target.closest("[data-id]"); if (row) { target = row.getAttribute("data-id"); render(); } });
    renderTimer = setInterval(render, 400); render(); beepLoop();
  }

  window.StudioBtFinder = { open: open, close: stop };
  // Dev code hook: capture-phase listener on the existing Dev code box, same pattern as the showcase code.
  document.addEventListener("click", function (t) {
    var btn = t.target && t.target.closest ? t.target.closest("#devCodeBtn") : null;
    if (!btn) return;
    var inp = document.getElementById("devCodeIn");
    var v = inp ? String(inp.value || "").trim().toLowerCase() : "";
    if (v !== CODE) return;
    t.stopPropagation(); t.preventDefault();
    if (inp) inp.value = "";
    open();
  }, true);
  if (/[#&?]btfind\b/.test(location.href)) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", open); else open(); }
})();
