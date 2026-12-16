/*
 * The logic of the live location page, with no DOM in it: reading the link, deciding which screen to show, formatting times and battery, and the controller that loads
 * and refreshes the data. live-app.js draws the result. scripts/test-live-page.mjs runs this file in Node with fake network, storage-free fakes and a fake clock.
 *
 * Rules this file keeps (docs/live-page-spec.md):
 *  - The token comes from the part of the address after "#", is removed from the address bar at once, and lives only in a variable inside createController.
 *  - A request is made only for a token that looks valid, to the one configured address, with the token in a request header and never in the address.
 *  - Demo mode (#demo-...) reads local sample files and never contacts a server (and never loads Google Maps).
 *  - Google Maps is loaded only after the page holds valid trip data AND a key is configured, once per visit, with an address that holds the key and nothing else (never the token).
 *  - Nothing is written to cookies, localStorage or sessionStorage.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CoastMateLive = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEMO_NAMES = ['demo-active', 'demo-stale', 'demo-overdue', 'demo-ended', 'demo-invalid'];
  var STATUSES = ['active', 'overdue', 'ended'];
  /* The server answers these with "this link is not valid, or the trip has ended". */
  var INVALID_HTTP = [401, 403, 404, 410];

  // ------------------------------------------------------------------------------------------------------------------------------
  // The link
  // ------------------------------------------------------------------------------------------------------------------------------

  /**
   * What the part after "#" is: a sample ("demo-active"...), a token that looks valid, or nothing usable.
   * Returns { kind: 'demo', name } | { kind: 'token', token } | { kind: 'invalid' }.
   */
  function parseFragment(hash, cfg) {
    var raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
    if (DEMO_NAMES.indexOf(raw) >= 0) return { kind: 'demo', name: raw.slice(5) };
    if (raw && new RegExp(cfg.TOKEN_PATTERN).test(raw)) return { kind: 'token', token: raw };
    return { kind: 'invalid' };
  }

  /** The request for the trip data. The address is the configured one, unchanged; the token goes in the Authorization header. */
  function buildRequest(dataUrl, token) {
    return {
      url: dataUrl,
      init: {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
        mode: 'cors',
        referrerPolicy: 'no-referrer',
      },
    };
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // The data
  // ------------------------------------------------------------------------------------------------------------------------------

  function validTime(value) {
    if (typeof value !== 'string') return null;
    var ms = Date.parse(value);
    return isFinite(ms) ? ms : null;
  }

  /**
   * Checks and cleans what the server sent. Returns null for anything that is not the agreed shape (the page then treats it as "can't reach the server").
   * Positions are sorted by time; a position with a bad coordinate or time is dropped; an ended trip has no positions and no battery whatever the server sent.
   */
  function normalizeData(json) {
    if (!json || typeof json !== 'object' || STATUSES.indexOf(json.status) < 0) return null;
    var boatName = typeof json.boatName === 'string' ? json.boatName.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    var ended = json.status === 'ended';
    var battery = null;
    if (!ended && json.battery && typeof json.battery === 'object' && typeof json.battery.percent === 'number' && isFinite(json.battery.percent)) {
      battery = { percent: Math.max(0, Math.min(100, Math.round(json.battery.percent))), charging: json.battery.charging === true };
    }
    var positions = [];
    if (!ended && Array.isArray(json.positions)) {
      for (var i = 0; i < json.positions.length; i++) {
        var p = json.positions[i];
        if (!p || typeof p.lat !== 'number' || typeof p.lon !== 'number' || !isFinite(p.lat) || !isFinite(p.lon)) continue;
        if (p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon > 180) continue;
        var t = validTime(p.time);
        if (t === null) continue;
        positions.push({ lat: p.lat, lon: p.lon, timeMs: t });
      }
      positions.sort(function (a, b) { return a.timeMs - b.timeMs; });
      if (positions.length > 5000) positions = positions.slice(positions.length - 5000);
    }
    // The trip times (departure, expected return, and the original return time when the trip was extended), in the boat's time zone. Anything missing or not a valid time is null.
    var returnMs = ended ? null : validTime(json.returnTime);
    var originalMs = ended ? null : validTime(json.originalReturnTime);
    return {
      boatName: boatName,
      status: json.status,
      lastUpdatedMs: validTime(json.lastUpdated),
      battery: battery,
      positions: positions,
      departureMs: ended ? null : validTime(json.departureTime),
      returnMs: returnMs,
      /* Only kept when there is a current return time and the original differs from it: that is what "extended" means. */
      originalReturnMs: returnMs !== null && originalMs !== null && originalMs !== returnMs ? originalMs : null,
      timeZone: ended ? null : validTimeZone(json.timeZone),
    };
  }

  /** The time zone name if the browser knows it ("America/New_York"), otherwise null. */
  function validTimeZone(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try { new Intl.DateTimeFormat('en-US', { timeZone: value.trim() }); return value.trim(); } catch (e) { return null; }
  }

  /**
   * Sample files hold fixed times; this moves every time in the file so the last update is "minutesAgo" minutes before now (the sample then looks the same whenever it is opened).
   * `demoMinutesAgo` is a field of the sample files only.
   */
  function shiftDemoTimes(json, nowMs) {
    var copy = JSON.parse(JSON.stringify(json));
    var ago = typeof copy.demoMinutesAgo === 'number' ? copy.demoMinutesAgo : 0;
    delete copy.demoMinutesAgo;
    var anchor = validTime(copy.lastUpdated);
    if (anchor === null) return copy;
    var delta = nowMs - ago * 60000 - anchor;
    function shift(iso) { var ms = validTime(iso); return ms === null ? iso : new Date(ms + delta).toISOString(); }
    copy.lastUpdated = shift(copy.lastUpdated);
    ['departureTime', 'returnTime', 'originalReturnTime'].forEach(function (k) { if (copy[k] !== undefined) copy[k] = shift(copy[k]); });
    if (Array.isArray(copy.positions)) copy.positions.forEach(function (p) { if (p) p.time = shift(p.time); });
    return copy;
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Facts and wording
  // ------------------------------------------------------------------------------------------------------------------------------

  /** True when the latest position is older than the limit. With no position, the last update is used; with neither, nothing is stale (there is nothing to be late). */
  function isStale(latestMs, nowMs, staleAfterMinutes) {
    if (typeof latestMs !== 'number') return false;
    return nowMs - latestMs > staleAfterMinutes * 60000;
  }

  /** "3:42 PM EDT", or "Mon, Oct 19, 3:42 PM EDT" when it is not the same day as now. In the viewer's own time zone unless one is given. */
  function formatTime(ms, nowMs, locale, timeZone) {
    if (typeof ms !== 'number') return 'unknown';
    var base = { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
    var dayOpts = { year: 'numeric', month: 'numeric', day: 'numeric' };
    if (timeZone) { base.timeZone = timeZone; dayOpts.timeZone = timeZone; }
    var sameDay = new Intl.DateTimeFormat(locale, dayOpts).format(new Date(ms)) === new Intl.DateTimeFormat(locale, dayOpts).format(new Date(nowMs));
    var opts = sameDay ? base : Object.assign({ weekday: 'short', month: 'short', day: 'numeric' }, base);
    return new Intl.DateTimeFormat(locale, opts).format(new Date(ms));
  }

  /** "just now", "5 minutes ago", "2 hours 5 minutes ago", "3 days ago". */
  function formatAge(ms, nowMs) {
    if (typeof ms !== 'number') return '';
    var minutes = Math.max(0, Math.floor((nowMs - ms) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return minutes + (minutes === 1 ? ' minute ago' : ' minutes ago');
    var hours = Math.floor(minutes / 60);
    if (hours < 24) {
      var rest = minutes % 60;
      return hours + (hours === 1 ? ' hour' : ' hours') + (rest ? ' ' + rest + (rest === 1 ? ' minute' : ' minutes') : '') + ' ago';
    }
    var days = Math.floor(hours / 24);
    return days + (days === 1 ? ' day ago' : ' days ago');
  }

  /** "82%" or "82% (charging)"; "Not reported" when there is no battery reading. */
  function formatBattery(battery) {
    if (!battery) return 'Not reported';
    return battery.percent + '%' + (battery.charging ? ' (charging)' : '');
  }

  /** "41.50123° N, 70.61234° W" */
  function formatCoords(lat, lon) {
    function part(v, pos, neg) { return Math.abs(v).toFixed(5) + '° ' + (v >= 0 ? pos : neg); }
    return part(lat, 'N', 'S') + ', ' + part(lon, 'E', 'W');
  }

  /** Marc's out-of-coverage note. `reported` is when the phone last reported; `position` is the time of the last known position. */
  function outOfCoverageNote(boatName, reportedText, positionText) {
    var name = boatName || 'The boat';
    return name + "'s phone has not reported since " + reportedText + '. It may be out of cell coverage area, so the position below is of ' + positionText + ' and may be out of date.';
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // The map: the link to Google Maps, the Google script address, and the drawing used when Google is not available
  // ------------------------------------------------------------------------------------------------------------------------------

  function validCoords(lat, lon) {
    return typeof lat === 'number' && typeof lon === 'number' && isFinite(lat) && isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  /** "https://www.google.com/maps?q=<lat>,<lon>", only from two numbers that pass the coordinate check; null otherwise. Nothing else goes in the address. */
  function buildMapsLink(lat, lon) {
    if (!validCoords(lat, lon)) return null;
    return 'https://www.google.com/maps?q=' + Number(lat.toFixed(6)) + ',' + Number(lon.toFixed(6));
  }

  var GOOGLE_CALLBACK = 'coastmateGoogleMapsReady';

  /** The Google Maps script address: the key and the API settings, nothing else. The trip token is never part of it. */
  function buildGoogleScriptUrl(cfg) {
    return 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(cfg.GOOGLE_MAPS_API_KEY) + '&v=weekly&loading=async&callback=' + GOOGLE_CALLBACK;
  }

  /** The map ID for Advanced Markers (a config value). There is no test ID: with none the page does not ask Google (see googleConfigured). */
  function googleMapId(cfg) {
    return cfg.GOOGLE_MAP_ID ? cfg.GOOGLE_MAP_ID : '';
  }

  /** True when the page may ask Google for the map: enabled, with a key and a map ID. Anything missing means the simple picture, with no request to Google. */
  function googleConfigured(cfg) {
    return cfg.GOOGLE_MAPS_ENABLED === true && !!cfg.GOOGLE_MAPS_API_KEY && !!cfg.GOOGLE_MAP_ID;
  }

  /**
   * Places the positions on a width x height drawing for the no-Google picture: north up, east right, the same scale in both directions, the whole track inside the padding, centered.
   * Returns { points: [[x, y], ...] in time order, start, latest } with coordinates rounded to 0.1.
   */
  function projectTrack(positions, width, height, pad) {
    if (!positions || !positions.length) return { points: [], start: null, latest: null };
    var lats = positions.map(function (p) { return p.lat; });
    var lons = positions.map(function (p) { return p.lon; });
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
    var minLon = Math.min.apply(null, lons), maxLon = Math.max.apply(null, lons);
    var kx = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    var w = (maxLon - minLon) * kx;
    var h = maxLat - minLat;
    var availW = width - 2 * pad, availH = height - 2 * pad;
    var scale = w === 0 && h === 0 ? 0 : Math.min(w === 0 ? Infinity : availW / w, h === 0 ? Infinity : availH / h);
    var offX = (width - w * scale) / 2, offY = (height - h * scale) / 2;
    function r(v) { return Math.round(v * 10) / 10; }
    var points = positions.map(function (p) {
      return [r(offX + (p.lon - minLon) * kx * scale), r(offY + (maxLat - p.lat) * scale)];
    });
    return { points: points, start: points[0], latest: points[points.length - 1] };
  }

  var TEXT = {
    invalid: 'This link is not valid, or the trip has ended.',
    ended: 'This trip has ended. Location is no longer shared.',
    unreachable: "Can't reach the server. Trying again.",
    noPosition: 'No position has been reported yet.',
    sample: 'SAMPLE DATA',
    footer: 'Shared from the CoastMate\u2122 app.',
    openInGoogleMaps: 'Open in Google Maps',
    departed: 'Departed',
    expectedBack: 'Expected back',
    extendedFrom: 'extended from',
    fallbackNote: 'A simple drawing of the track: north is up. It has no map behind it.',
  };

  /**
   * The two lines under the boat name: "Departed: [time]" and "Expected back: [time]", with " (extended from [original time])" when the trip was extended. Times are in the boat's time zone with
   * its short name ("5:00 PM EDT"), with the date added when it is not today there. A line whose time is missing or not valid is left out; null when both are. Never a broken value.
   */
  function buildTripTimes(d, nowMs, locale) {
    var tz = d.timeZone || undefined;
    function part(ms) { return { text: formatTime(ms, nowMs, locale, tz), iso: new Date(ms).toISOString() }; }
    var departed = d.departureMs === null || d.departureMs === undefined ? null : part(d.departureMs);
    var expected = d.returnMs === null || d.returnMs === undefined ? null : part(d.returnMs);
    if (expected && d.originalReturnMs !== null && d.originalReturnMs !== undefined) expected.original = part(d.originalReturnMs);
    if (!departed && !expected) return null;
    var lines = [];
    if (departed) lines.push(TEXT.departed + ': ' + departed.text);
    if (expected) lines.push(TEXT.expectedBack + ': ' + expected.text + (expected.original ? ' (' + TEXT.extendedFrom + ' ' + expected.original.text + ')' : ''));
    return { departed: departed, expected: expected, lines: lines };
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Which screen
  // ------------------------------------------------------------------------------------------------------------------------------

  /**
   * Everything the page draws, from the state of the controller.
   * model: { demo, invalid, data (normalized or null), serverError }
   * screen: 'invalid' (one message for a bad link and an ended link the server no longer knows), 'ended', 'live', or 'loading' (no data yet).
   */
  function buildViewModel(model, nowMs, cfg, locale, timeZone) {
    var vm = {
      screen: 'loading',
      demo: !!model.demo,
      boatName: '',
      note: null,
      serverError: model.serverError ? TEXT.unreachable : null,
      updated: null,
      battery: null,
      position: null,
      trackSummary: null,
      positions: [],
      message: null,
      map: null,
      times: null,
    };
    if (model.invalid) { vm.screen = 'invalid'; vm.serverError = null; vm.message = TEXT.invalid; return vm; }
    var d = model.data;
    if (!d) return vm;
    vm.boatName = d.boatName;
    if (d.status === 'ended') { vm.screen = 'ended'; vm.serverError = null; vm.message = TEXT.ended; return vm; }
    vm.screen = 'live';
    vm.times = buildTripTimes(d, nowMs, locale);
    vm.positions = d.positions;
    var latest = d.positions.length ? d.positions[d.positions.length - 1] : null;
    /* The map: Google when its script has loaded, otherwise the drawing. The link uses only the checked numbers of the latest position. */
    vm.map = { engine: model.map === 'ready' ? 'google' : 'fallback', link: latest ? buildMapsLink(latest.lat, latest.lon) : null, mapId: googleMapId(cfg) };
    var latestMs = latest ? latest.timeMs : d.lastUpdatedMs;
    vm.updated = d.lastUpdatedMs === null ? 'Not reported' : formatTime(d.lastUpdatedMs, nowMs, locale, timeZone) + ' (' + formatAge(d.lastUpdatedMs, nowMs) + ')';
    vm.battery = formatBattery(d.battery);
    if (latest) {
      vm.position = formatCoords(latest.lat, latest.lon) + ', at ' + formatTime(latest.timeMs, nowMs, locale, timeZone);
      vm.trackSummary = d.positions.length === 1 ? 'The track has 1 position.' : 'The track has ' + d.positions.length + ' positions, from ' + formatTime(d.positions[0].timeMs, nowMs, locale, timeZone) + ' to ' + formatTime(latest.timeMs, nowMs, locale, timeZone) + '.';
    } else {
      vm.position = TEXT.noPosition;
    }
    if (isStale(latestMs, nowMs, cfg.STALE_AFTER_MINUTES)) {
      vm.note = outOfCoverageNote(d.boatName, formatTime(d.lastUpdatedMs !== null ? d.lastUpdatedMs : latestMs, nowMs, locale, timeZone), formatTime(latestMs, nowMs, locale, timeZone));
    }
    return vm;
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // The controller: loading and refreshing
  // ------------------------------------------------------------------------------------------------------------------------------

  /**
   * env: { location: {hash, pathname, search}, history: {replaceState}, fetchData(url, init) -> Promise<{status, json()}>, fetchDemo(path) -> Promise<object>,
   *        now() -> ms, setTimer(fn, ms) -> id, clearTimer(id), isVisible() -> bool, onVisibilityChange(fn), render(viewModel), locale, timeZone,
 *        loadGoogleMaps(url) -> Promise (loads the Google script; the page supplies it) }
   * start() reads and removes the token, then loads. Nothing here touches the DOM, cookies or any storage.
   */
  function createController(env, cfg) {
    var token = null; // in memory only
    var model = { demo: false, invalid: false, data: null, serverError: false, map: 'none' }; // map: 'none' | 'loading' | 'ready' | 'failed'
    var timer = null;
    var busy = false;
    var stopped = false;
    var demoName = null;

    function draw() { env.render(buildViewModel(model, env.now(), cfg, env.locale, env.timeZone)); }

    function stop() { stopped = true; if (timer !== null) { env.clearTimer(timer); timer = null; } }

    function schedule() {
      if (timer !== null) { env.clearTimer(timer); timer = null; }
      if (stopped || model.demo || !env.isVisible()) return;
      timer = env.setTimer(function () { timer = null; refresh(); }, cfg.REFRESH_SECONDS * 1000);
    }

    /**
     * Google Maps is asked for once per visit, and only when the page holds valid live data with a position, Google is configured (enabled, with a key and a map ID), and this is not demo mode. Never in the invalid, ended or
     * no-data states. A failed or refused load leaves the drawing in place and is not tried again.
     */
    function maybeLoadGoogle() {
      if (model.map !== 'none' || model.demo || stopped) return;
      var d = model.data;
      if (!d || d.status === 'ended' || !d.positions.length || !googleConfigured(cfg)) return;
      if (typeof env.loadGoogleMaps !== 'function') { model.map = 'failed'; return; }
      model.map = 'loading';
      Promise.resolve()
        .then(function () { return env.loadGoogleMaps(buildGoogleScriptUrl(cfg)); })
        .then(function () { model.map = 'ready'; }, function () { model.map = 'failed'; })
        .then(function () { draw(); });
    }

    /** Called by the page when Google reports a problem after the script loaded (for example a refused key): the drawing takes over. */
    function googleFailed() { if (model.map !== 'failed') { model.map = 'failed'; draw(); } }

    function applyData(raw) {
      var data = normalizeData(raw);
      if (!data) { model.serverError = true; return; }
      model.data = data;
      model.serverError = false;
      if (data.status === 'ended') stop();
    }

    function refresh() {
      if (stopped || busy) { draw(); return Promise.resolve(); }
      if (model.demo) return loadDemo();
      if (!cfg.DATA_URL) { model.serverError = true; draw(); schedule(); return Promise.resolve(); } // no server address yet: no request
      busy = true;
      var req = buildRequest(cfg.DATA_URL, token);
      return Promise.resolve()
        .then(function () { return env.fetchData(req.url, req.init); })
        .then(function (res) {
          if (INVALID_HTTP.indexOf(res.status) >= 0) { model.invalid = true; model.data = null; stop(); return null; }
          if (res.status !== 200) { model.serverError = true; return null; }
          return res.json().then(applyData, function () { model.serverError = true; });
        })
        .catch(function () { model.serverError = true; })
        .then(function () { busy = false; draw(); schedule(); maybeLoadGoogle(); });
    }

    function loadDemo() {
      busy = true;
      return Promise.resolve()
        .then(function () { return env.fetchDemo('demo/' + demoName + '.json'); })
        .then(function (json) {
          if (typeof json.demoHttpStatus === 'number') { if (INVALID_HTTP.indexOf(json.demoHttpStatus) >= 0) model.invalid = true; else model.serverError = true; return; }
          applyData(shiftDemoTimes(json, env.now()));
        })
        .catch(function () { model.serverError = true; })
        .then(function () { busy = false; draw(); });
    }

    function start() {
      var parsed = parseFragment(env.location.hash, cfg);
      if (parsed.kind === 'demo') {
        model.demo = true; demoName = parsed.name; // a sample name is not a secret: it stays in the address so a reload shows the same sample
      } else {
        // The token is read once and the address bar is cleared before anything else happens.
        env.history.replaceState(null, '', env.location.pathname + env.location.search);
        if (parsed.kind === 'token') token = parsed.token; else model.invalid = true;
      }
      env.onVisibilityChange(function () {
        if (stopped) return;
        if (env.isVisible()) { if (!model.demo && !model.invalid) refresh(); else draw(); } else if (timer !== null) { env.clearTimer(timer); timer = null; }
      });
      if (model.invalid) { draw(); stop(); return Promise.resolve(); }
      draw();
      return refresh();
    }

    return { start: start, refresh: refresh, stop: stop, googleFailed: googleFailed, _model: model };
  }

  return {
    DEMO_NAMES: DEMO_NAMES,
    TEXT: TEXT,
    parseFragment: parseFragment,
    buildRequest: buildRequest,
    normalizeData: normalizeData,
    shiftDemoTimes: shiftDemoTimes,
    isStale: isStale,
    formatTime: formatTime,
    formatAge: formatAge,
    formatBattery: formatBattery,
    formatCoords: formatCoords,
    validCoords: validCoords,
    buildMapsLink: buildMapsLink,
    buildGoogleScriptUrl: buildGoogleScriptUrl,
    googleMapId: googleMapId,
    googleConfigured: googleConfigured,
    projectTrack: projectTrack,
    GOOGLE_CALLBACK: GOOGLE_CALLBACK,
    outOfCoverageNote: outOfCoverageNote,
    buildViewModel: buildViewModel,
    createController: createController,
  };
});
