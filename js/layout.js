/* DT_LAYOUT — the one place that decides where things sit on screen.
   Classic script (must also run from file://). Both the DOM (captions, gate, lite mode)
   and the WebGL film read the same rectangles, so text and pixels always line up.

   All numbers are CSS pixels, origin top-left.
     stage      3:4 portrait rectangle every photo is shown in
     square     the Act-1 square: full stage width, placed on her face inside the stage
     captionBox where lines of text go (under the stage, or beside it on short landscape screens)
*/
(function () {
  'use strict';

  var ASPECT = 0.75;            // stage width / height
  var listeners = [];
  var heroV0 = 0.125;           // top of the hero square inside the stage (fraction of stage height)
  var state = null;
  var queued = false;
  var probe = null;

  function safeInsets() {
    // env(safe-area-inset-*) can only be read through computed style.
    if (!probe) {
      probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
        'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);' +
        'padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px);';
      (document.body || document.documentElement).appendChild(probe);
    }
    var cs = getComputedStyle(probe);
    return {
      top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0,
      left: parseFloat(cs.paddingLeft) || 0, right: parseFloat(cs.paddingRight) || 0
    };
  }

  function viewport() {
    // A fixed, inset:0 element tracks the visible area through URL-bar show/hide on phones.
    var root = document.getElementById('dt-root');
    if (root) {
      var r = root.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { vw: r.width, vh: r.height };
    }
    return { vw: window.innerWidth || 1, vh: window.innerHeight || 1 };
  }

  function compute() {
    var v = viewport(), vw = v.vw, vh = v.vh, safe = safeInsets();
    var portrait = vw / vh < 0.8;
    var shortLandscape = !portrait && vh < 520;
    var sw, sh, sx, sy;

    if (portrait) {
      sw = Math.min(vw, ASPECT * 0.62 * vh);
      sh = sw / ASPECT;
      sx = (vw - sw) / 2;
      sy = Math.max(safe.top + 52, (vh - sh) * 0.40);
      // never push the caption band below ~150 px
      if (sy + sh > vh - safe.bottom - 150) sy = Math.max(safe.top + 44, vh - safe.bottom - 150 - sh);
    } else if (shortLandscape) {
      sh = Math.max(120, vh - safe.top - safe.bottom - 24);
      sw = sh * ASPECT;
      sx = Math.max(safe.left + 24, vw * 0.30 - sw / 2);
      sy = (vh - sh) / 2;
    } else {
      sh = Math.min(0.74 * vh, 0.9 * vw / ASPECT);
      sw = sh * ASPECT;
      sx = (vw - sw) / 2;
      sy = Math.max(safe.top + 40, (vh - sh) * 0.40);
    }

    var stage = { x: sx, y: sy, w: sw, h: sh };
    var square = { x: sx, y: sy + heroV0 * sh, w: sw, h: sw };

    var cap;
    if (shortLandscape) {
      var cx0 = sx + sw + 28;
      cap = { x: cx0, y: sy, w: Math.max(120, vw - cx0 - safe.right - 28), h: sh, side: true };
    } else {
      var cw = Math.min(vw - 40, 640);
      var cy0 = sy + sh + 14;
      cap = { x: (vw - cw) / 2, y: cy0, w: cw, h: Math.max(60, vh - cy0 - safe.bottom - 16), side: false };
    }

    return {
      vw: vw, vh: vh, portrait: portrait, shortLandscape: shortLandscape, safe: safe,
      stage: stage, square: square, captionBox: cap, heroV0: heroV0
    };
  }

  function publish(s) {
    var st = document.documentElement.style;
    var px = function (n) { return (Math.round(n * 100) / 100) + 'px'; };
    st.setProperty('--vw', px(s.vw));            st.setProperty('--vh', px(s.vh));
    st.setProperty('--stage-x', px(s.stage.x));  st.setProperty('--stage-y', px(s.stage.y));
    st.setProperty('--stage-w', px(s.stage.w));  st.setProperty('--stage-h', px(s.stage.h));
    st.setProperty('--sq-x', px(s.square.x));    st.setProperty('--sq-y', px(s.square.y));
    st.setProperty('--sq-s', px(s.square.w));
    st.setProperty('--cap-x', px(s.captionBox.x)); st.setProperty('--cap-y', px(s.captionBox.y));
    st.setProperty('--cap-w', px(s.captionBox.w)); st.setProperty('--cap-h', px(s.captionBox.h));
    document.documentElement.classList.toggle('dt-portrait', s.portrait);
    document.documentElement.classList.toggle('dt-short-landscape', s.shortLandscape);
  }

  function same(a, b) {
    return a && b && a.vw === b.vw && a.vh === b.vh && a.heroV0 === b.heroV0 &&
      a.safe.top === b.safe.top && a.safe.bottom === b.safe.bottom;
  }

  function refresh() {
    queued = false;
    var next = compute();
    if (same(state, next)) return state;
    state = next;
    publish(state);
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](state); } catch (e) { /* a listener must never break layout */ }
    }
    return state;
  }

  function schedule() {
    if (queued) return;
    queued = true;
    (window.requestAnimationFrame || setTimeout)(refresh);
  }

  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', schedule);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () {
    var root = document.getElementById('dt-root');
    if (root && 'ResizeObserver' in window) new ResizeObserver(schedule).observe(root);
    refresh();
  });

  window.DT_LAYOUT = {
    /** Current layout (computed on first call). */
    get: function () { return state || refresh(); },
    /** Subscribe to changes; returns an unsubscribe function. */
    on: function (fn) {
      listeners.push(fn);
      return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    },
    /** Force a re-measure now (returns the layout). */
    refresh: refresh,
    /** Where the Act-1 square sits inside the stage; comes from photos.json hero.square[1]. */
    setHeroV0: function (v) { if (typeof v === 'number' && v >= 0 && v <= 0.25) { heroV0 = v; state = null; refresh(); } }
  };
})();
