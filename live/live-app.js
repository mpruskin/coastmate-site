/*
 * Draws the live location page. The logic is in live-logic.js (read it first); this file only connects it to the page: the network, the clock, the visibility of the tab, the DOM, the picture
 * used when Google Maps is not available, and Google Maps itself.
 *
 * The page starts at once, before it has loaded. That is on purpose: the controller reads the part of the address after "#" and removes it from the address bar before anything else runs.
 * The page is drawn when it is ready; the facts come first, then the map.
 *
 * Google Maps (decided Oct 19 2026): the Google script is loaded by the controller (live-logic.js: maybeLoadGoogle), only after the page holds valid trip data and a key is configured, once
 * per visit. The map object is made once and updated on every refresh. With no key, or if Google is blocked, refused or slow, the page shows the simple SVG picture below.
 *
 * No cookies, no localStorage, no sessionStorage, no third-party script except Google Maps when a key is set. The only outside requests are the data address (live-config.js: DATA_URL) and
 * Google Maps (key set only). The trip token is sent only to the data address, in a header.
 */
(function () {
  'use strict';
  var defaultCfg = window.COASTMATE_LIVE_CONFIG;
  var Live = window.CoastMateLive;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  /**
   * options (all optional; the preview file passes its own): { cfg, history, fetchData(url, init), fetchDemo(path) }.
   * start(hash) begins with the address bar's own "#" part, or with the one given (the preview's buttons).
   */
  function createApp(options) {
    options = options || {};
    var cfg = options.cfg || defaultCfg;
    var latestView = null;
    var domReady = document.readyState !== 'loading';
    var google = null; // { maps, marker, core } once Google's libraries are in
    var gmap = null; // the one Google map object: { map, polyline, marker, start, userMoved, moving }
    var googleBroken = false; // Google reported a problem after loading (a refused key): the picture takes over
    var controller = null;
    var els = {};

    function $(id) { return document.getElementById(id); }
    function show(el, on) { if (el) el.hidden = !on; }
    function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }

    // ---- Google Maps ----

    /** Loads Google's script from the address the controller built (the key and settings only) and its two libraries. Rejects on an error, a refused key or no answer in time. */
    function loadGoogleMaps(url) {
      return new Promise(function (resolve, reject) {
        var done = false;
        function fail(err) { if (!done) { done = true; reject(err); } }
        var timer = window.setTimeout(function () { fail(new Error('timeout')); }, cfg.GOOGLE_LOAD_TIMEOUT_MS);
        window[Live.GOOGLE_CALLBACK] = function () {
          Promise.all([window.google.maps.importLibrary('maps'), window.google.maps.importLibrary('marker'), window.google.maps.importLibrary('core')]).then(function (libs) {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            google = { maps: libs[0], marker: libs[1], core: libs[2] };
            resolve();
          }, fail);
        };
        // Google calls this when it refuses the key (for example a page address the key is not allowed on): the picture takes over.
        window.gm_authFailure = function () { googleBroken = true; if (controller) controller.googleFailed(); draw(); };
        var script = document.createElement('script');
        script.src = url;
        script.async = true;
        script.referrerPolicy = 'origin'; // the key is restricted to this site's own address: Google needs to see that much
        script.onerror = function () { fail(new Error('script')); };
        document.head.appendChild(script);
      });
    }

    function drawGoogle(vm) {
      var positions = vm.positions;
      var points = positions.map(function (p) { return { lat: p.lat, lng: p.lon }; });
      var latest = points[points.length - 1];
      if (!gmap) {
        var map = new google.maps.Map(els.map, { mapId: vm.map.mapId, center: latest, zoom: 12, streetViewControl: false, mapTypeControl: false, fullscreenControl: false });
        gmap = { map: map, polyline: null, marker: null, start: null, userMoved: false, moving: false };
        map.addListener('dragstart', function () { gmap.userMoved = true; });
        map.addListener('zoom_changed', function () { if (!gmap.moving) gmap.userMoved = true; });
      }
      if (gmap.polyline) gmap.polyline.setPath(points);
      else gmap.polyline = new google.maps.Polyline({ path: points, map: gmap.map, strokeColor: '#0b4fa8', strokeOpacity: 0.9, strokeWeight: 5 });
      var Advanced = google.marker.AdvancedMarkerElement;
      if (points.length > 1) {
        if (gmap.start) gmap.start.position = points[0];
        else { var dot = document.createElement('div'); dot.className = 'start-marker'; gmap.start = new Advanced({ map: gmap.map, position: points[0], content: dot, title: 'Start of the track' }); }
      }
      if (gmap.marker) gmap.marker.position = latest;
      else { var ring = document.createElement('div'); ring.className = 'boat-marker'; gmap.marker = new Advanced({ map: gmap.map, position: latest, content: ring, title: 'Latest position' }); }
      if (!gmap.userMoved) {
        gmap.moving = true;
        if (points.length > 1) {
          var bounds = new google.core.LatLngBounds();
          points.forEach(function (p) { bounds.extend(p); });
          gmap.map.fitBounds(bounds, 48);
        } else {
          gmap.map.setCenter(latest);
          gmap.map.setZoom(14);
        }
        google.core.event.addListenerOnce(gmap.map, 'idle', function () { gmap.moving = false; });
      }
    }

    // ---- the picture used when Google Maps is not available ----

    function svgEl(name, attrs) {
      var el = document.createElementNS(SVG_NS, name);
      Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
      return el;
    }

    function drawFallback(vm) {
      var svg = els.fallbackSvg;
      if (!svg) return;
      var proj = Live.projectTrack(vm.positions, 600, 400, 48);
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var title = svgEl('title', { id: 'fallback-title' });
      title.textContent = vm.positions.length === 1 ? 'The latest position. ' + vm.position : 'The track of ' + vm.positions.length + ' positions, ending at the latest position. ' + vm.position;
      svg.appendChild(title);
      if (proj.points.length > 1) svg.appendChild(svgEl('polyline', { class: 'fb-track', points: proj.points.map(function (p) { return p[0] + ',' + p[1]; }).join(' ') }));
      if (proj.points.length > 1) svg.appendChild(svgEl('circle', { class: 'fb-start', cx: proj.start[0], cy: proj.start[1], r: 7 }));
      svg.appendChild(svgEl('circle', { class: 'fb-ring', cx: proj.latest[0], cy: proj.latest[1], r: 20 }));
      svg.appendChild(svgEl('circle', { class: 'fb-latest', cx: proj.latest[0], cy: proj.latest[1], r: 11 }));
      svg.appendChild(svgEl('line', { class: 'fb-north-line', x1: 32, y1: 64, x2: 32, y2: 40 }));
      var n = svgEl('text', { class: 'fb-north', x: 32, y: 32, 'text-anchor': 'middle' });
      n.textContent = 'N';
      svg.appendChild(n);
      setText(els.fallbackNote, Live.TEXT.fallbackNote);
    }

    function drawMap(vm) {
      var has = vm.positions.length > 0;
      show(els.mapSection, has);
      if (!has) return;
      var useGoogle = vm.map.engine === 'google' && google && !googleBroken;
      show(els.map, useGoogle);
      show(els.fallback, !useGoogle);
      if (useGoogle) drawGoogle(vm); else drawFallback(vm);
      // "Open in Google Maps": only from the checked numbers of the latest position
      show(els.mapLink, !!vm.map.link);
      if (vm.map.link) els.openMaps.setAttribute('href', vm.map.link);
    }

    // ---- the page ----

    /** One of the two time lines: "Label: <time>" and, for an extended return, " (extended from <time>)". Rebuilt only when it changes. */
    function setTimeLine(el, label, part) {
      if (!el) return;
      show(el, !!part);
      if (!part) return;
      var sig = label + '|' + part.iso + '|' + part.text + '|' + (part.original ? part.original.iso + '|' + part.original.text : '');
      if (el.getAttribute('data-sig') === sig) return;
      el.setAttribute('data-sig', sig);
      while (el.firstChild) el.removeChild(el.firstChild);
      function timeEl(p) { var t = document.createElement('time'); t.setAttribute('datetime', p.iso); t.textContent = p.text; return t; }
      el.appendChild(document.createTextNode(label + ': '));
      el.appendChild(timeEl(part));
      if (part.original) {
        el.appendChild(document.createTextNode(' (' + Live.TEXT.extendedFrom + ' '));
        el.appendChild(timeEl(part.original));
        el.appendChild(document.createTextNode(')'));
      }
    }

    function paint(vm) {
      show(els.sample, vm.demo);
      setText(els.note, vm.note || '');
      show(els.note, !!vm.note);
      setText(els.serverError, vm.serverError || '');
      show(els.serverError, !!vm.serverError);
      show(els.loading, vm.screen === 'loading' && !vm.serverError);

      show(els.times, false);
      if (vm.screen === 'invalid') {
        setText(els.boat, 'Live location');
        setText(els.message, vm.message);
        show(els.message, true);
        show(els.live, false);
        return;
      }
      if (vm.screen === 'ended') {
        setText(els.boat, vm.boatName || 'Live location');
        setText(els.message, vm.message);
        show(els.message, true);
        show(els.live, false);
        return;
      }
      if (vm.screen === 'loading') {
        show(els.message, false);
        show(els.live, false);
        return;
      }
      // live: the facts first
      setText(els.boat, vm.boatName || 'Live location');
      show(els.message, false);
      show(els.live, true);
      show(els.times, !!vm.times);
      setTimeLine(els.departed, Live.TEXT.departed, vm.times && vm.times.departed);
      setTimeLine(els.expected, Live.TEXT.expectedBack, vm.times && vm.times.expected);
      setText(els.updated, vm.updated);
      setText(els.battery, vm.battery);
      setText(els.position, vm.position);
      setText(els.trackSummary, vm.trackSummary || '');
      show(els.trackSummary, !!vm.trackSummary);
      drawMap(vm);
    }

    function draw() { if (latestView && domReady) paint(latestView); }

    function render(vm) { latestView = vm; if (domReady) paint(vm); }

    function bind() {
      ['sample', 'note', 'serverError:server-error', 'boat', 'message', 'loading', 'live', 'updated', 'battery', 'position', 'trackSummary:track-summary', 'times', 'departed', 'expected', 'mapSection:map-section', 'map', 'fallback', 'fallbackSvg:fallback-svg', 'fallbackNote:fallback-note', 'mapLink:map-link', 'openMaps:open-maps', 'privacy'].forEach(function (spec) {
        var parts = spec.split(':');
        els[parts[0]] = $(parts[1] || parts[0]);
      });
      if (els.privacy && cfg.PRIVACY_URL) els.privacy.setAttribute('href', cfg.PRIVACY_URL);
      domReady = true;
      draw();
    }
    if (domReady) bind(); else document.addEventListener('DOMContentLoaded', bind);

    // ---- the world the controller talks to ----

    function start(hashOverride) {
      var env = {
        location: hashOverride === undefined ? window.location : { hash: hashOverride, pathname: '/live/', search: '' },
        history: options.history || window.history,
        locale: undefined,
        timeZone: undefined,
        now: function () { return Date.now(); },
        setTimer: function (fn, ms) { return window.setTimeout(fn, ms); },
        clearTimer: function (id) { window.clearTimeout(id); },
        isVisible: function () { return document.visibilityState !== 'hidden'; },
        onVisibilityChange: function (fn) { document.addEventListener('visibilitychange', fn); },
        fetchData: options.fetchData || function (url, init) { return window.fetch(url, init); },
        fetchDemo: options.fetchDemo || function (path) {
          // A sample file of this site, never the data server.
          return window.fetch(path, { cache: 'no-store', credentials: 'omit' }).then(function (res) { if (!res.ok) throw new Error('sample'); return res.json(); });
        },
        loadGoogleMaps: loadGoogleMaps,
        render: render,
      };
      controller = Live.createController(env, cfg);
      controller.start();
      return controller;
    }

    return { start: start, stop: function () { if (controller) controller.stop(); } };
  }

  window.CoastMateLiveApp = { createApp: createApp };
  if (!window.COASTMATE_LIVE_PREVIEW) createApp().start();
})();
