/* The shell around the film: gate, music clock, captions, gallery, note, and the calm fallback.
   QA switches: ?autostart=1  ?t=SECONDS  ?freeze=1  ?speed=2  ?lite=1 */
(function () {
  'use strict';
  var D = window.DT_DATA, C = window.DT_CONTENT, LAY = window.DT_LAYOUT, F = window.DT_FILM;
  var qs = new URLSearchParams(location.search);
  function $(id) { return document.getElementById(id); }

  var root = $('dt-root'), canvas = $('dt-canvas'), audio = $('dt-audio');
  var capEl = $('cap-line'), titleEl = $('dt-title'), hintEl = $('dt-hint'), navEl = $('dt-nav'), soundEl = $('dt-sound');
  var gate = $('dt-gate'), cta = $('gate-cta'), ctaText = $('gate-cta-text');
  var ids = D.photos.map(function (p) { return p.id; });

  /* ---------------- words ---------------- */
  document.title = C.pageTitle;
  $('gate-label').textContent = C.gate.label;
  $('gate-line').textContent = C.gate.line;
  $('gate-hint').textContent = C.gate.hint;
  ctaText.textContent = C.gate.loading;
  $('title-main').textContent = C.reveal.title;
  $('title-sub').textContent = C.reveal.sub;
  $('nav-replay').textContent = C.nav.replay;
  $('nav-gallery').textContent = C.nav.gallery;
  $('nav-note').textContent = C.nav.note + ' ✦';
  $('note-title').textContent = C.note.title;
  C.note.body.forEach(function (t) { var p = document.createElement('p'); p.textContent = t; $('note-body').appendChild(p); });
  $('note-sign').textContent = C.note.sign;
  $('note-poster').textContent = C.note.poster + ' ↓';
  $('note-close').textContent = C.note.close;
  $('gal-title').textContent = C.galleryTitle;
  $('gal-sub').textContent = C.gallerySub;

  if (D.hero && LAY.setHeroV0) LAY.setHeroV0(D.hero.v0);

  /* ---------------- film or the calm version ---------------- */
  var lite = qs.has('lite') || location.protocol === 'file:' || !F;
  var film = null;
  if (!lite) {
    try { film = F.create(canvas, D, C); } catch (e) { if (window.console) console.warn('film unavailable', e); film = null; }
    if (!film) lite = true;
  }
  var plan = (F || { makePlan: null }).makePlan ? F.makePlan(D, C, null) : null;
  if (film) film.setPlan(plan);
  var DUR = plan ? plan.DUR : (D.audio.duration || 30);

  var clock = { T: 0, running: false, audio: false, loops: 0, lastCt: 0, stall: 0, resume: false, pending: false };
  var started = false, frozen = qs.has('freeze'), speed = parseFloat(qs.get('speed')) || 1;
  var startAt = parseFloat(qs.get('t')) || 0;
  var sheetOpen = false, coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  var hintGone = { resolve: false, mosaic: false }, userSince = 0;

  function goLite() {
    lite = true; film = null;
    root.classList.add('is-lite');
    $('dt-lite').hidden = false;
  }
  if (lite) goLite();
  else {
    film.onInteract = function (what) { hintGone[what] = true; if (what === 'mosaic') userSince = clock.T; };
    film.onLost = function () { goLite(); };
  }

  /* ---------------- load the 27 photos ---------------- */
  var images = [], loaded = 0, total = D.photos.length + 1;
  var SONG = audio.getAttribute('src'), usingBlob = false;
  function tickLoad() {
    loaded++;
    ctaText.textContent = C.gate.loading + ' ' + Math.round(loaded / total * 100) + '%';
  }
  // Pull the whole song down before the gate opens, so it starts the instant she taps (phones do not preload audio).
  function loadSong() {
    if (!window.fetch || !window.URL || !window.Blob) { tickLoad(); return Promise.resolve(); }
    var got = fetch(SONG).then(function (r) { if (!r.ok) throw new Error('song'); return r.arrayBuffer(); })
      .then(function (buf) {
        if (started) return;
        audio.src = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
        usingBlob = true;
      }).catch(function () { /* the plain file URL stays in place */ });
    var giveUp = new Promise(function (res) { setTimeout(res, 12000); });
    return Promise.race([got, giveUp]).then(tickLoad);
  }
  audio.addEventListener('error', function () {
    if (!usingBlob) return;
    usingBlob = false; audio.src = SONG; audio.load();
    if (started) playAudio();
  });
  function loadTile(p, attempt) {            // a shaky mobile connection gets three more tries per photo
    return new Promise(function (res) {
      var im = new Image();
      im.decoding = 'async';
      im.onload = function () { res(im); };
      im.onerror = function () {
        if (attempt < 3) setTimeout(function () { loadTile(p, attempt + 1).then(res); }, 500 * (attempt + 1));
        else res(null);
      };
      im.src = 'assets/tiles/' + p.id + '.jpg' + (attempt ? '?retry=' + attempt : '');
    });
  }
  function loadAll() {
    return Promise.all(D.photos.map(function (p, i) {
      return loadTile(p, 0).then(function (im) { images[i] = im; tickLoad(); });
    }).concat([loadSong()]));
  }
  loadAll().then(function () {
    if (film) {
      var hero = images[D.hero.index], missing = images.filter(function (im) { return !im; }).length;
      if (!hero || missing > 3) goLite();
      else {
        for (var i = 0; i < images.length; i++) if (!images[i]) images[i] = hero;
        try { film.load(images); root.classList.add('gl-on'); }
        catch (e) { if (window.console) console.warn('film load failed', e); goLite(); }
      }
    }
    images = [];
    ctaText.textContent = C.gate.cta;
    cta.disabled = false;
    if (qs.has('autostart')) start(false);
  });

  /* ---------------- start ---------------- */
  function rebuildPlan() {
    if (!F) return;
    plan = F.makePlan(D, C, isFinite(audio.duration) ? audio.duration : null);
    DUR = plan.DUR;
    if (film) film.setPlan(plan);
  }
  function setSound() {
    soundEl.setAttribute('aria-pressed', String(clock.audio && !audio.paused && !audio.muted));
  }
  function playAudio() {
    var p;
    try { p = audio.play(); } catch (e) { p = null; }
    if (p && p.then) p.then(function () {
      // bring the song to where the film is — never yank the film back to the song
      var want = clock.T % DUR;
      if (Math.abs(audio.currentTime - want) > 0.25) { try { audio.currentTime = want; } catch (e) { /* not seekable */ } }
      clock.loops = Math.floor(clock.T / DUR); clock.lastCt = audio.currentTime;
      clock.audio = true; clock.stall = 0; clock.pending = false; setSound();
    }).catch(function () { clock.audio = false; clock.pending = false; setSound(); });
    else clock.pending = false;
  }
  // keep the phone from dimming or locking while the film plays
  var wake = null;
  function keepAwake() {
    try {
      if (navigator.wakeLock && !document.hidden) {
        navigator.wakeLock.request('screen').then(function (w) { wake = w; }).catch(function () { /* fine */ });
      }
    } catch (e) { /* fine */ }
  }
  function start(withSound) {
    if (started) return;
    started = true;
    keepAwake();
    rebuildPlan();
    clock.T = startAt; clock.loops = Math.floor(startAt / DUR); clock.running = true;
    gate.classList.add('gone'); root.classList.remove('is-gate');
    soundEl.hidden = false; setSound();
    if (film) film.live = true;
    if (withSound) {
      // hold the first frame until the song is actually sounding (or 2.5 s, whichever comes first)
      clock.pending = true;
      setTimeout(function () { clock.pending = false; }, 2500);
      playAudio();
    }
  }
  cta.addEventListener('click', function () { start(true); });
  audio.addEventListener('durationchange', function () {
    if (started && isFinite(audio.duration) && Math.abs(audio.duration - DUR) > 0.02) rebuildPlan();
  });
  soundEl.addEventListener('click', function () {
    if (clock.audio && !audio.paused) audio.muted = !audio.muted;
    else {
      audio.muted = false;
      try { audio.currentTime = clock.T % DUR; } catch (e) { /* ignore */ }
      clock.loops = Math.floor(clock.T / DUR);
      playAudio();
    }
    setSound();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { if (!audio.paused) { audio.pause(); clock.resume = true; } }
    else if (clock.resume) { clock.resume = false; playAudio(); }
    if (!document.hidden && started) keepAwake();
  });
  function seek(t) {
    clock.T = t; clock.loops = Math.floor(t / DUR);
    if (clock.audio) { try { audio.currentTime = t % DUR; } catch (e) { /* ignore */ } clock.lastCt = t % DUR; }
    if (film) film.reset();
    hintGone.resolve = hintGone.mosaic = false; userSince = 0;
  }

  /* ---------------- the beat ---------------- */
  function pulseAt(T) {
    var b = plan ? plan.beats : [], st = D.audio.strength || [];
    if (!b.length) return 0;
    var lt = T % DUR, lo = 0, hi = b.length - 1, i = -1;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (b[mid] <= lt) { i = mid; lo = mid + 1; } else hi = mid - 1; }
    var d = i < 0 ? lt + DUR - b[b.length - 1] : lt - b[i];
    var s = st[i < 0 ? b.length - 1 : i];
    return Math.exp(-d * 5.5) * (0.65 + 0.35 * (s == null ? 1 : s));
  }

  /* ---------------- captions ---------------- */
  var capTarget = '', capTimer = 0;
  function setCap(text) {
    if (text === capTarget) return;
    capTarget = text;
    capEl.classList.remove('on');
    clearTimeout(capTimer);
    capTimer = setTimeout(function () {
      capEl.textContent = capTarget;
      if (capTarget) { void capEl.offsetWidth; capEl.classList.add('on'); }
    }, capEl.textContent ? 320 : 30);
  }
  var hintText = '';
  function setHint(text) {
    if (text === hintText) return;
    hintText = text;
    if (text) { hintEl.textContent = text; hintEl.classList.add('on'); } else hintEl.classList.remove('on');
  }
  var actNow = 0;
  function setAct(n) {
    if (n === actNow) return;
    root.classList.remove('act' + actNow); actNow = n; root.classList.add('act' + n);
  }
  function setNav(on) {
    if (on === !navEl.hidden && navEl.classList.contains('on') === on) return;
    if (on) { navEl.hidden = false; void navEl.offsetWidth; navEl.classList.add('on'); }
    else { navEl.classList.remove('on'); navEl.hidden = true; }
  }
  function capOf(i) { return C.stardust[i] ? C.stardust[i].text : ''; }

  function ui(T) {
    if (!started) { setAct(1); return; }
    var cap = '', title = false, hint = '', nav = false;
    if (lite) return liteUi(T);
    var R = plan.res;
    if (T < plan.A2) {
      setAct(1);
      var L = C.resolve.lines, seg = (R.full - 0.4) / L.length, k = Math.floor((T - 0.9) / seg);
      if (T < R.full + 0.6) { if (T >= 0.9 && k < L.length && (T - 0.9 - k * seg) < seg - 0.75) cap = L[k]; }
      else if (T >= R.titleIn && T < R.titleOut) title = true;
      else if (T >= R.capHero) cap = capOf(0);
      if (T > 3.4 && T < R.full - 3 && !hintGone.resolve) hint = coarse ? C.resolve.hintTouch : C.resolve.hintMouse;
    } else if (T < plan.A3) {
      setAct(2);
      var c = -1;
      for (var i = 0; i < plan.cuts.length; i++) if (T >= plan.cuts[i]) c = i;
      if (c < 0) cap = capOf(0);
      else { var since = T - plan.cuts[c]; cap = since > plan.morph * 0.6 ? capOf(c + 1) : since < 0.12 ? capOf(c) : ''; }
    } else {
      setAct(3);
      var tau = T - plan.A3, M = plan.mos, ML = C.mosaic.lines, user = film && film.userCam;
      if (!user) {
        if (tau > 0.9 && tau < 6.0) cap = ML[0];
        else if (tau > 8.2 && tau < M.holdEnd + 1.4) cap = ML[1];
        else if (tau > M.holdEnd + 3.6 && tau < M.freeAt - 1.2) cap = ML[2];
      }
      if ((tau >= M.freeAt - 0.4 && !hintGone.mosaic) || (user && T - userSince < 5)) hint = C.mosaic.hint;
      nav = tau >= M.freeAt + 0.6 || (user && T - userSince > 5);
    }
    setCap(cap); setHint(hint); setNav(nav);
    titleEl.classList.toggle('on', title);
    root.classList.toggle('scrim', actNow === 3 && !!(cap || nav));
  }

  /* ---------------- calm version: a slideshow in time with the song ---------------- */
  var liteOrder = C.stardust.map(function (s) { return s.id; });
  ids.forEach(function (id) { if (liteOrder.indexOf(id) < 0) liteOrder.push(id); });
  var liteIdx = -1, liteFlip = false;
  function liteUi(T) {
    setAct(2);
    var step = DUR / 7, idx = Math.floor(Math.max(0, T - 3.2) / step) % liteOrder.length;
    if (idx !== liteIdx) {
      liteIdx = idx;
      var a = $('lite-a'), b = $('lite-b'), show = liteFlip ? a : b, hide = liteFlip ? b : a;
      liteFlip = !liteFlip;
      show.src = 'assets/tiles/' + liteOrder[idx] + '.jpg';
      show.alt = C.alt[liteOrder[idx]] || '';
      show.classList.add('on'); hide.classList.remove('on');
    }
    var titleOn = T < 3.2;
    titleEl.classList.toggle('on', titleOn);
    var id = liteOrder[liteIdx], sd = C.stardust.filter(function (s) { return s.id === id; })[0];
    setCap(titleOn ? '' : (sd ? sd.text : C.gallery[id] || ''));
    setNav(T > 9);
  }

  /* ---------------- sheets ---------------- */
  function openSheet(el) { el.hidden = false; el.scrollTop = 0; sheetOpen = true; var x = el.querySelector('.sheet-x'); if (x) x.focus({ preventScroll: true }); }
  function closeSheets() { $('dt-note').hidden = true; $('dt-gallery').hidden = true; $('dt-light').hidden = true; sheetOpen = false; }
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) { b.addEventListener('click', closeSheets); });
  $('nav-note').addEventListener('click', function () { openSheet($('dt-note')); });
  $('nav-gallery').addEventListener('click', function () { buildGallery(); openSheet($('dt-gallery')); });
  $('nav-replay').addEventListener('click', function () { closeSheets(); setNav(false); setCap(''); seek(0); });

  var galBuilt = false, lightIdx = 0;
  function buildGallery() {
    if (galBuilt) return;
    galBuilt = true;
    var grid = $('gal-grid');
    ids.forEach(function (id, i) {
      var b = document.createElement('button'), im = document.createElement('img');
      b.type = 'button';
      im.loading = 'lazy'; im.decoding = 'async'; im.src = 'assets/tiles/' + id + '.jpg'; im.alt = C.alt[id] || '';
      b.appendChild(im);
      b.addEventListener('click', function () { showLight(i); });
      grid.appendChild(b);
    });
  }
  function showLight(i) {
    lightIdx = (i + ids.length) % ids.length;
    var id = ids[lightIdx];
    $('light-img').src = 'assets/full/' + id + '.jpg';
    $('light-img').alt = C.alt[id] || '';
    $('light-cap').textContent = C.gallery[id] || '';
    $('dt-light').hidden = false;
  }
  $('light-x').addEventListener('click', function () { $('dt-light').hidden = true; });
  $('light-prev').addEventListener('click', function () { showLight(lightIdx - 1); });
  $('light-next').addEventListener('click', function () { showLight(lightIdx + 1); });
  (function () {
    var x0 = null, el = $('dt-light');
    el.addEventListener('pointerdown', function (e) { x0 = e.clientX; });
    el.addEventListener('pointerup', function (e) {
      if (x0 == null) return;
      var dx = e.clientX - x0; x0 = null;
      if (Math.abs(dx) > 48) showLight(lightIdx + (dx < 0 ? 1 : -1));
    });
  })();
  document.addEventListener('keydown', function (e) {
    if (!$('dt-light').hidden) {
      if (e.key === 'Escape') $('dt-light').hidden = true;
      else if (e.key === 'ArrowLeft') showLight(lightIdx - 1);
      else if (e.key === 'ArrowRight') showLight(lightIdx + 1);
    } else if (e.key === 'Escape' && sheetOpen) closeSheets();
  });

  /* ---------------- the loop ---------------- */
  var lastNow = 0;
  function frame(ms) {
    requestAnimationFrame(frame);
    var now = ms / 1000, dt = Math.min(0.1, Math.max(0, now - lastNow));
    lastNow = now;
    if (clock.running && !frozen && !clock.pending) {
      if (clock.audio && !audio.paused) {
        var ct = audio.currentTime;
        if (ct < clock.lastCt - 1) clock.loops++;
        clock.lastCt = ct;
        var raw = clock.loops * DUR + ct, est = clock.T + dt, err = raw - est;
        clock.T = Math.abs(err) > 0.2 ? raw : est + err * 0.06;
        clock.stall = 0;
      } else if (clock.audio) {                 // the system paused the music: carry on silently
        clock.stall += dt;
        if (clock.stall > 0.7) { clock.audio = false; setSound(); }
      } else clock.T += dt * speed;
    }
    var T = clock.T;
    var pulse = started ? pulseAt(T) : 0.5 + 0.5 * Math.sin(now * 2.1);
    if (film && film.ok && !sheetOpen) film.render(T, now, pulse);
    ui(T);
  }
  requestAnimationFrame(frame);

  window.DT = { clock: clock, film: function () { return film; }, seek: seek, start: start, plan: function () { return plan; } };
})();
