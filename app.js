/* FabCheck UI. All photo processing happens locally in the browser. */
(function () {
  'use strict';
  var F = window.FabCalc;
  var $ = function (id) { return document.getElementById(id); };
  function num(id) { var v = parseFloat($(id).value); return isFinite(v) ? v : NaN; }
  function mm(x) { return x.toFixed(2) + ' mm'; }
  function ghz(x) { return x.toFixed(3) + ' GHz'; }
  function signed(x, dp) { return (x > 0 ? '+' : '') + x.toFixed(dp); }
  function showError(id, msg) {
    var el = $(id);
    if (msg) { el.textContent = msg; el.hidden = false; } else { el.hidden = true; el.textContent = ''; }
  }
  function saveSettings() {
    try {
      localStorage.setItem('fabcheck-settings', JSON.stringify({
        freq: $('in-freq').value, er: $('in-er').value, h: $('in-h').value,
        erTol: $('in-erTol').value, refSide: $('in-refSide').value, measErr: $('in-measErr').value
      }));
    } catch (e) {}
  }
  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem('fabcheck-settings') || '{}');
      if (s.freq) $('in-freq').value = s.freq;
      if (s.er) $('in-er').value = s.er;
      if (s.h) $('in-h').value = s.h;
      if (s.erTol) $('in-erTol').value = s.erTol;
      if (s.refSide) $('in-refSide').value = s.refSide;
      if (s.measErr) $('in-measErr').value = s.measErr;
    } catch (e) {}
  }

  /* ---------------- state ---------------- */
  var desDirty = false;
  var measured = null;            // {Lmm, Wmm, sidesMm}
  var imgReady = false;
  var swapped = false;
  var refCorners = null, patchCorners = null;
  var refCands = [], patchCands = [];
  var tapTarget = null, tapPoints = [];
  var drag = null;                // {which, idx}

  var base = $('base'), overlay = $('overlay');
  var bctx = base.getContext('2d'), octx = overlay.getContext('2d');

  function designArgs() { return { freqGHz: num('in-freq'), er: num('in-er'), hMm: num('in-h') }; }
  function designedDims() {
    var L = num('in-Ldes'), W = num('in-Wdes');
    return (isPos(L) && isPos(W)) ? { Lmm: L, Wmm: W } : null;
  }
  function isPos(x) { return typeof x === 'number' && isFinite(x) && x > 0; }

  /* ---------------- 1 · design calculator ---------------- */
  function updateDesign() {
    var a = designArgs(), d = null;
    try { d = F.designPatch(a); } catch (e) { /* handled below */ }
    if (!d) {
      $('calc-W').textContent = $('calc-L').textContent = $('calc-ee').textContent = '—';
      $('calc-dL').textContent = $('calc-fdes').textContent = '—';
      showError('design-error', 'Enter positive values: frequency, εr ≥ 1 and substrate height.');
      return null;
    }
    showError('design-error', null);
    $('calc-W').textContent = mm(d.Wmm);
    $('calc-L').textContent = mm(d.Lmm);
    $('calc-ee').textContent = d.epsEff.toFixed(3);
    $('calc-dL').textContent = mm(d.deltaLMm);
    if (!desDirty) {
      $('in-Ldes').value = d.Lmm.toFixed(2);
      $('in-Wdes').value = d.Wmm.toFixed(2);
    }
    var dd = designedDims();
    if (dd) {
      var est = F.estimateFreq({ Lmm: dd.Lmm, Wmm: dd.Wmm, er: a.er, hMm: a.hMm });
      $('calc-fdes').textContent = ghz(est.freqGHz);
    } else {
      $('calc-fdes').textContent = '—';
    }
    $('f-target').textContent = ghz(a.freqGHz);
    $('r-Ldes').textContent = dd ? mm(dd.Lmm) : '—';
    $('r-Wdes').textContent = dd ? mm(dd.Wmm) : '—';
    $('u-measErr').textContent = '(±' + (num('in-measErr') || 0) + ' mm)';
    $('u-erTol').textContent = '(±' + (num('in-erTol') || 0) + '%)';
    return d;
  }

  /* ---------------- 3 · results ---------------- */
  function clearMeasFields() {
    ['r-Lmeas', 'r-Wmeas', 'r-Lerr', 'r-Werr', 'r-Lpct', 'r-Wpct',
     'f-designed', 'f-measured', 'f-shift', 'u-meas', 'u-er', 'u-worst'].forEach(function (id) {
      $(id).textContent = '—';
    });
    $('correction').hidden = true;
  }

  function updateMeasurement() {
    measured = null;
    clearMeasFields();
    showError('photo-error', null);
    var a = designArgs();
    var dd = designedDims();

    if (refCorners && patchCorners) {
      var refSide = num('in-refSide');
      if (!isPos(refSide)) {
        showError('photo-error', 'Enter the known side of the reference square (mm) — without it there is no scale, so nothing is measured.');
      } else {
        var rec = F.rectifiedPatch(refCorners, refSide, patchCorners);
        if (!rec) {
          showError('photo-error', 'These corners are degenerate (almost collinear?) — move the dots apart and try again.');
        } else {
          // Average opposite sides (robust to slight corner placement error).
          var pairA = (rec.sidesMm[0] + rec.sidesMm[2]) / 2;
          var pairB = (rec.sidesMm[1] + rec.sidesMm[3]) / 2;
          var L, W;
          if (swapped) { L = pairB; W = pairA; }
          else if (dd) {
            // Assign sides to L/W by closeness to the design (log-ratio distance).
            var direct = Math.abs(Math.log(pairA / dd.Lmm)) + Math.abs(Math.log(pairB / dd.Wmm));
            var cross = Math.abs(Math.log(pairB / dd.Lmm)) + Math.abs(Math.log(pairA / dd.Wmm));
            if (direct <= cross) { L = pairA; W = pairB; } else { L = pairB; W = pairA; }
          } else if (pairA <= pairB) { L = pairA; W = pairB; } else { L = pairB; W = pairA; }
          measured = { Lmm: L, Wmm: W, sidesMm: rec.sidesMm };
          $('raw-sides').hidden = false;
          $('raw-sides').textContent = 'Rectified patch sides (cyclic, mm): ' +
            rec.sidesMm.map(function (s) { return s.toFixed(2); }).join(' · ') +
            ' — opposite sides averaged, then assigned to L/W' + (swapped ? ' (swapped by you)' :
            dd ? ' by closeness to design' : ' (shorter side = L)') + '.';
        }
      }
    }
    $('no-meas').hidden = !!measured;

    if (measured && dd && isPos(a.er) && isPos(a.hMm) && isPos(a.freqGHz)) {
      $('r-Lmeas').textContent = mm(measured.Lmm);
      $('r-Wmeas').textContent = mm(measured.Wmm);
      var eL = measured.Lmm - dd.Lmm, eW = measured.Wmm - dd.Wmm;
      $('r-Lerr').textContent = signed(eL, 2) + ' mm';
      $('r-Werr').textContent = signed(eW, 2) + ' mm';
      $('r-Lpct').textContent = signed(eL / dd.Lmm * 100, 1) + '%';
      $('r-Wpct').textContent = signed(eW / dd.Wmm * 100, 1) + '%';

      var estDes = F.estimateFreq({ Lmm: dd.Lmm, Wmm: dd.Wmm, er: a.er, hMm: a.hMm });
      var estMeas = F.estimateFreq({ Lmm: measured.Lmm, Wmm: measured.Wmm, er: a.er, hMm: a.hMm });
      $('f-designed').textContent = ghz(estDes.freqGHz) + ' (estimate)';
      $('f-measured').textContent = ghz(estMeas.freqGHz) + ' (estimate)';
      var shiftMHz = (estMeas.freqGHz - estDes.freqGHz) * 1000;
      var dErr = num('in-measErr'), tol = num('in-erTol');
      var uMeasRSS = null;
      if (isPos(dErr)) {
        var u = F.measUncertainty({ Lmm: measured.Lmm, Wmm: measured.Wmm, er: a.er, hMm: a.hMm, deltaMm: dErr });
        uMeasRSS = u.rssMHz;
        $('u-meas').textContent = '±' + u.rssMHz.toFixed(0) + ' MHz RSS (length ±' +
          u.fromLengthMHz.toFixed(0) + ', width ±' + u.fromWidthMHz.toFixed(0) + ')';
      }
      // A fabrication shift smaller than the measurement uncertainty is not
      // a detection — say so instead of reporting a spurious shift.
      if (uMeasRSS !== null && Math.abs(shiftMHz) <= uMeasRSS) {
        $('f-shift').textContent = 'Too small to detect';
      } else {
        $('f-shift').textContent = signed(shiftMHz, 0) + ' MHz';
      }
      var erLo = null, erHi = null;
      if (isFinite(tol) && tol >= 0) {
        var eu = F.erUncertainty({ Lmm: measured.Lmm, Wmm: measured.Wmm, er: a.er, hMm: a.hMm, tolPct: tol, _f0: estMeas.freqGHz });
        erLo = eu.lowGHz; erHi = eu.highGHz;
        $('u-er').textContent = ghz(eu.lowGHz) + ' … ' + ghz(eu.highGHz) + ' (span ' + eu.spanMHz.toFixed(0) + ' MHz)';
      }
      if (isPos(dErr) && erLo !== null) {
        var u2 = F.measUncertainty({ Lmm: measured.Lmm, Wmm: measured.Wmm, er: a.er, hMm: a.hMm, deltaMm: dErr });
        var lo = estMeas.freqGHz - u2.worstMHz / 1000 - (estMeas.freqGHz - erLo);
        var hi = estMeas.freqGHz + u2.worstMHz / 1000 + (erHi - estMeas.freqGHz);
        $('u-worst').textContent = ghz(lo) + ' … ' + ghz(hi) + ' (estimates)';
      }

      // Corrected length for the target frequency, keeping the measured width.
      var req = F.requiredLength({ freqGHz: a.freqGHz, er: a.er, hMm: a.hMm, Wmm: measured.Wmm });
      var delta = req.Lmm - measured.Lmm;
      $('correction').hidden = false;
      if (Math.abs(delta) < 0.005) {
        $('correction-text').textContent = 'The measured length (' + mm(measured.Lmm) +
          ') already matches the length required for ' + ghz(a.freqGHz) + ' at this width (within 0.01 mm).';
      } else if (delta > 0) {
        $('correction-text').innerHTML = 'For the next fabrication, make the patch <strong>' +
          delta.toFixed(2) + ' mm longer</strong>: L = ' + mm(req.Lmm) + ' (keeping the measured width ' +
          mm(measured.Wmm) + ', ε<sub>r</sub> = ' + a.er + ').';
      } else {
        $('correction-text').innerHTML = 'For the next fabrication, make the patch <strong>' +
          Math.abs(delta).toFixed(2) + ' mm shorter</strong>: L = ' + mm(req.Lmm) + ' (keeping the measured width ' +
          mm(measured.Wmm) + ', ε<sub>r</sub> = ' + a.er + ').';
      }
    }
    updateCaliper();
  }

  /* ---------------- caliper validation ---------------- */
  function updateCaliper() {
    var cL = num('in-calL'), cW = num('in-calW');
    var hasCal = isPos(cL) || isPos(cW);
    $('caliper-facts').hidden = !(measured && hasCal);
    $('caliper-hint').hidden = !!(measured && hasCal);
    if (measured && hasCal) {
      var dL = isPos(cL) ? measured.Lmm - cL : NaN;
      var dW = isPos(cW) ? measured.Wmm - cW : NaN;
      $('v-L').textContent = isFinite(dL) ? signed(dL, 2) + ' mm (' + signed(dL / cL * 100, 1) + '%)' : '—';
      $('v-W').textContent = isFinite(dW) ? signed(dW, 2) + ' mm (' + signed(dW / cW * 100, 1) + '%)' : '—';
      var parts = [dL, dW].filter(isFinite).map(Math.abs);
      $('v-mean').textContent = parts.length ? mm(parts.reduce(function (a, b) { return a + b; }, 0) / parts.length) : '—';
    }
  }

  /* ---------------- 2 · photo stage ---------------- */
  function stageMsg(msg, warn) {
    var el = $('stage-msg');
    el.textContent = msg;
    el.className = warn ? 'warn' : 'hint';
  }

  function sharpness(canvas) {
    var w = Math.min(360, canvas.width);
    var h = Math.max(1, Math.round(w * canvas.height / canvas.width));
    var t = document.createElement('canvas'); t.width = w; t.height = h;
    var c = t.getContext('2d');
    c.drawImage(canvas, 0, 0, w, h);
    var data = c.getImageData(0, 0, w, h).data;
    var gray = new Float32Array(w * h);
    for (var i = 0; i < w * h; i++) {
      gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    }
    return F.laplacianVariance(gray, w, h);
  }

  function acceptCanvas(srcCanvas) {
    var maxDim = 1800;
    var scale = Math.min(1, maxDim / Math.max(srcCanvas.width, srcCanvas.height));
    base.width = Math.round(srcCanvas.width * scale);
    base.height = Math.round(srcCanvas.height * scale);
    overlay.width = base.width; overlay.height = base.height;
    bctx.drawImage(srcCanvas, 0, 0, base.width, base.height);
    $('stage-wrap').hidden = false;
    imgReady = true;
    refCorners = patchCorners = null;
    refCands = []; patchCands = [];
    tapTarget = null; tapPoints = []; swapped = false;

    var v = sharpness(base);
    var sh = $('sharpness');
    if (v < 50) {
      sh.className = 'warn';
      sh.textContent = '⚠ This photo looks blurred (sharpness metric ' + v.toFixed(0) +
        '). Measurements from it may be inaccurate — retake with tap-to-focus, or drag corners very carefully.';
    } else if (v < 180) {
      sh.className = 'warn';
      sh.textContent = 'This photo looks a little soft (sharpness metric ' + v.toFixed(0) +
        '). Check focus before trusting sub-mm numbers.';
    } else {
      sh.className = 'fine';
      sh.textContent = 'Sharpness check: OK (metric ' + v.toFixed(0) + '; heuristic — it depends on image content).';
    }
    stageMsg('Step A: find or tap the 4 corners of the REFERENCE SQUARE.  Step B: find or tap the PATCH corners. Dots can be dragged afterwards.');
    drawOverlay();
    updateMeasurement();
    $('stage-wrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function loadFile(file) {
    if (!file) return;
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      acceptCanvas(c);
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      showError('photo-error', 'Could not read that image file. Try a JPG/PNG photo.');
    };
    img.src = url;
  }

  /* Synthetic demo board: known truth — patch 29.42 × 38.01 mm, reference 40 mm,
     drawn slightly rotated so perspective correction is exercised. */
  function makeDemoCanvas() {
    // Drawn 4x supersampled and downscaled, fills only (no centred strokes):
    // 1x canvas AA biases edge coverage by up to ~0.07px by angle, and a stroke
    // straddling an edge creates a second offset edge — both bias detection.
    var SS = 4;
    var c = document.createElement('canvas'); c.width = 1200 * SS; c.height = 880 * SS;
    var x = c.getContext('2d');
    x.scale(SS, SS);
    x.fillStyle = '#8a8378'; x.fillRect(0, 0, 1200, 880);
    x.save();
    x.translate(600, 440); x.rotate(-0.10);
    var P = 2; // drawing px per board mm
    function mmRect(mx, my, mw, mh) { x.fillRect((mx - 190) * P, (my - 125) * P, mw * P, mh * P); }
    x.fillStyle = '#14532d'; mmRect(0, 0, 380, 250);                 // substrate
    x.fillStyle = '#c9ced1'; mmRect(14, 14, 352, 222);               // ground plane
    // reference square 40×40 mm at (68,45) — large and right next to the patch,
    // as users are advised: a distant small square amplifies corner error via the homography.
    x.fillStyle = '#ffffff'; mmRect(68, 45, 40, 40);
    x.fillStyle = '#111'; x.font = 'bold 26px sans-serif'; x.textAlign = 'center';
    x.fillText('40', (88 - 190) * P, (65 - 125) * P + 9);
    // patch 38.01 (W) × 29.42 (L) mm at (120,45), copper
    x.fillStyle = '#b87333'; mmRect(120, 45, 38.01, 29.42);
    x.fillStyle = '#b87333'; mmRect(137, 74.42, 4, 46);              // feed line
    x.beginPath(); x.arc((139 - 190) * P, (138 - 125) * P, 16, 0, 7); x.fillStyle = '#8f5a24'; x.fill();
    x.fillStyle = '#e8e4d8'; x.font = '20px sans-serif'; x.textAlign = 'left';
    x.fillText('DEMO — synthetic board', (16 - 190) * P, (232 - 125) * P);
    x.fillStyle = '#222';
    [[24, 24], [356, 24], [24, 226], [356, 226]].forEach(function (p) {
      x.beginPath(); x.arc((p[0] - 190) * P, (p[1] - 125) * P, 7, 0, 7); x.fill();
    });
    x.restore();
    var out = document.createElement('canvas'); out.width = 1200; out.height = 880;
    var ox = out.getContext('2d');
    ox.imageSmoothingEnabled = true;
    ox.imageSmoothingQuality = 'high';
    ox.drawImage(c, 0, 0, 1200, 880);
    return out;
  }

  /* ---------------- overlay drawing ---------------- */
  function drawQuad(pts, color) {
    if (!pts || pts.length < 2) return;
    var s = Math.max(2, overlay.width * 0.004);
    octx.beginPath();
    octx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) octx.lineTo(pts[i].x, pts[i].y);
    if (pts.length === 4) octx.closePath();
    octx.strokeStyle = color; octx.lineWidth = s; octx.stroke();
    var r = Math.max(11, overlay.width * 0.016);
    pts.forEach(function (p) {
      octx.beginPath(); octx.arc(p.x, p.y, r, 0, 7);
      octx.fillStyle = '#ffffff'; octx.fill();
      octx.lineWidth = s; octx.strokeStyle = color; octx.stroke();
      octx.beginPath(); octx.arc(p.x, p.y, r * 0.38, 0, 7);
      octx.fillStyle = color; octx.fill();
    });
  }

  function drawCandidates(cands, label) {
    if (!cands.length) return;
    var w = overlay.width;
    var s = Math.max(2, w * 0.0035);
    var fs = Math.max(15, w * 0.021);
    cands.forEach(function (cand, i) {
      octx.beginPath();
      octx.moveTo(cand.points[0].x, cand.points[0].y);
      cand.points.forEach(function (p) { octx.lineTo(p.x, p.y); });
      octx.closePath();
      octx.setLineDash([w * 0.014, w * 0.009]);
      octx.fillStyle = 'rgba(255,255,255,0.10)'; octx.fill();
      octx.strokeStyle = '#ffffff'; octx.lineWidth = s + 2; octx.stroke();
      octx.strokeStyle = '#20241f'; octx.lineWidth = s; octx.stroke();
      octx.setLineDash([]);
      var c = cand.centroid;
      octx.beginPath(); octx.arc(c.x, c.y, fs * 0.85, 0, 7);
      octx.fillStyle = '#20241f'; octx.fill();
      octx.fillStyle = '#fff'; octx.font = 'bold ' + fs + 'px sans-serif';
      octx.textAlign = 'center'; octx.textBaseline = 'middle';
      octx.fillText(String(i + 1), c.x, c.y + 1);
    });
    octx.textAlign = 'left';
  }

  function drawOverlay() {
    if (!imgReady) return;
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (!refCorners) drawCandidates(refCands, 'ref');
    if (!patchCorners) drawCandidates(patchCands, 'patch');
    if (tapTarget && tapPoints.length) drawQuad(tapPoints, tapTarget === 'ref' ? '#b45309' : '#0f766e');
    drawQuad(refCorners, '#b45309');
    drawQuad(patchCorners, '#0f766e');
  }

  /* ---------------- pointer interaction ---------------- */
  function canvasPos(e) {
    var r = overlay.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * overlay.width / r.width,
      y: (e.clientY - r.top) * overlay.height / r.height,
      scale: overlay.width / r.width
    };
  }
  function hitHandle(pos, pts) {
    if (!pts) return -1;
    var thr = 36 * pos.scale, best = -1, bd = 1e18;
    pts.forEach(function (p, i) {
      var d = Math.hypot(p.x - pos.x, p.y - pos.y);
      if (d < thr && d < bd) { bd = d; best = i; }
    });
    return best;
  }
  function inPoly(p, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      if (((yi > p.y) !== (yj > p.y)) && (p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function pickCandidate(pos, cands) {
    var sorted = cands.slice().sort(function (a, b) { return a.area - b.area; }); // smallest containing outline first
    for (var i = 0; i < sorted.length; i++) {
      if (inPoly(pos, sorted[i].points)) return sorted[i];
    }
    return null;
  }

  function setCorners(which, pts) {
    var ordered = F.orderQuad(pts);
    if (which === 'ref') { refCorners = ordered; refCands = []; }
    else { patchCorners = ordered; patchCands = []; swapped = false; }
    drawOverlay();
    updateMeasurement();
    if (which === 'ref') {
      stageMsg(patchCorners ? 'Reference set. Both shapes ready — drag any dot to correct, results below.' :
        'Reference square set (scale ' + num('in-refSide') + ' mm). Now find or tap the PATCH corners.');
    } else {
      stageMsg('Patch corners set. Drag any dot to correct them — results update live below.');
    }
  }

  overlay.addEventListener('pointerdown', function (e) {
    if (!imgReady) return;
    var pos = canvasPos(e);
    var ip = hitHandle(pos, patchCorners);
    var ir = hitHandle(pos, refCorners);
    if (ip >= 0 || ir >= 0) {
      drag = ip >= 0 ? { which: 'patch', idx: ip } : { which: 'ref', idx: ir };
      try { overlay.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
      return;
    }
    if (tapTarget) {
      tapPoints.push({ x: pos.x, y: pos.y });
      if (tapPoints.length === 4) {
        var t = tapTarget; tapTarget = null;
        var pts = tapPoints; tapPoints = [];
        setCorners(t, pts);
      } else {
        stageMsg('Tap corner ' + (tapPoints.length + 1) + ' of 4' + (tapTarget === 'ref' ? ' (reference square)' : ' (patch)') + '…');
        drawOverlay();
      }
      e.preventDefault();
      return;
    }
    if (!patchCorners && patchCands.length) {
      var pc = pickCandidate(pos, patchCands);
      if (pc) { setCorners('patch', pc.points); e.preventDefault(); return; }
    }
    if (!refCorners && refCands.length) {
      var rc = pickCandidate(pos, refCands);
      if (rc) { setCorners('ref', rc.points); e.preventDefault(); return; }
    }
  });
  overlay.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var pos = canvasPos(e);
    var pts = drag.which === 'patch' ? patchCorners : refCorners;
    pts[drag.idx] = {
      x: Math.max(0, Math.min(overlay.width, pos.x)),
      y: Math.max(0, Math.min(overlay.height, pos.y))
    };
    drawOverlay();
    updateMeasurement();
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    overlay.addEventListener(ev, function () { drag = null; drawOverlay(); });
  });

  /* ---------------- detection buttons ---------------- */
  function ensureReadyForDetect() {
    if (!imgReady) { stageMsg('Upload a photo first (or try the demo board).', true); return false; }
    if (!window.FabDetect || !window.FabDetect.isReady()) {
      stageMsg('OpenCV.js has not finished loading (it downloads once, ~8 MB, and needs internet the first time). ' +
        'Wait a moment and retry — or tap corners manually, which works fully offline.', true);
      return false;
    }
    return true;
  }

  function bestSupport(quads) {
    var m = 0;
    (quads || []).forEach(function (q) { if ((q.support || 0) > m) m = q.support; });
    return m;
  }

  $('btn-find-ref').addEventListener('click', function () {
    if (!ensureReadyForDetect()) return;
    var quads = window.FabDetect.detectQuads(base);
    if (!quads || !quads.length) {
      refCands = []; drawOverlay();
      stageMsg('OpenCV found no quadrilateral outlines — I will not guess. Improve light/contrast, get closer, ' +
        'or tap the reference square\'s 4 corners manually.', true);
      return;
    }
    refCands = quads;
    if (bestSupport(quads) < 0.45) {
      stageMsg('Detection looks unreliable (weak edges — blurry or noisy photo?). ' +
        'Prefer tapping the reference square\'s 4 corners manually, then drag the dots onto the exact corners.', true);
    } else {
      stageMsg('Tap the numbered outline that is your REFERENCE SQUARE (others are the patch/board). ' +
        'Corners can be dragged after selecting.');
    }
    drawOverlay();
  });

  $('btn-find-patch').addEventListener('click', function () {
    if (!ensureReadyForDetect()) return;
    var quads = window.FabDetect.detectQuads(base);
    if (refCorners) {
      var rc = F.centroid(refCorners);
      quads = (quads || []).filter(function (q) { return F.dist(q.centroid, rc) > 0.02 * overlay.width; });
    }
    if (!quads || !quads.length) {
      patchCands = []; drawOverlay();
      stageMsg('OpenCV found no patch outline (the reference square was excluded if already set). ' +
        'Try tap-the-corners manually — patch corners just need to sit on the copper edges.', true);
      return;
    }
    patchCands = quads;
    if (bestSupport(quads) < 0.45) {
      stageMsg('Detection looks unreliable (weak edges — blurry or noisy photo?). ' +
        'Prefer tapping the patch\'s 4 corners manually, then drag the dots onto the copper edges.', true);
    } else {
      stageMsg('Tap the numbered outline that is the PATCH (copper rectangle). ' +
        'If the reference square also appears, ignore it. Drag dots to correct afterwards.');
    }
    drawOverlay();
  });

  $('btn-tap-ref').addEventListener('click', function () {
    if (!imgReady) { stageMsg('Upload a photo first (or try the demo board).', true); return; }
    tapTarget = 'ref'; tapPoints = [];
    stageMsg('Tap the 4 corners of the reference square, in order around it (any starting corner). Tap corner 1 of 4…');
    drawOverlay();
  });
  $('btn-tap-patch').addEventListener('click', function () {
    if (!imgReady) { stageMsg('Upload a photo first (or try the demo board).', true); return; }
    tapTarget = 'patch'; tapPoints = [];
    stageMsg('Tap the 4 corners of the patch, in order around it (any starting corner). Tap corner 1 of 4…');
    drawOverlay();
  });
  $('btn-clear').addEventListener('click', function () {
    refCorners = patchCorners = null;
    refCands = []; patchCands = [];
    tapTarget = null; tapPoints = [];
    stageMsg('Corners cleared. Find or tap the reference square first, then the patch.');
    drawOverlay(); updateMeasurement();
  });
  $('btn-swap').addEventListener('click', function () {
    swapped = !swapped;
    stageMsg(swapped ? 'L/W swapped by you.' : 'Auto L/W assignment restored.');
    updateMeasurement();
  });

  /* ---------------- file input / drop / demo ---------------- */
  $('in-file').addEventListener('change', function (e) {
    if (e.target.files && e.target.files[0]) loadFile(e.target.files[0]);
  });
  var dz = $('dropzone');
  ['dragenter', 'dragover'].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('dragging'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('dragging'); });
  });
  dz.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
  $('btn-demo').addEventListener('click', function () {
    $('in-refSide').value = 40;
    acceptCanvas(makeDemoCanvas());
    stageMsg('Synthetic demo board loaded. Its reference square is 40 mm and the true patch is 29.42 × 38.01 mm — ' +
      'find/tap both, then compare with step 3. (An internet connection is still needed once for OpenCV auto-detection.)');
  });

  /* ---------------- 4 · VNA calibration ---------------- */
  var CAL_KEY = 'fabcheck-calibration';
  function calibrationDims() {
    if (measured) return { Lmm: measured.Lmm, Wmm: measured.Wmm, src: 'photo-measured dims' };
    var cL = num('in-calL'), cW = num('in-calW');
    if (isPos(cL) && isPos(cW)) return { Lmm: cL, Wmm: cW, src: 'caliper dims' };
    return null;
  }
  function showSavedCal() {
    var cal = null;
    try { cal = JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch (e) {}
    if (!cal) { $('cal-saved').hidden = true; return; }
    $('cal-saved').hidden = false;
    $('cal-saved-text').textContent = 'Saved calibration: εr = ' + cal.er.toFixed(3) +
      ' (VNA ' + cal.freqGHz + ' GHz on ' + cal.Lmm.toFixed(2) + ' × ' + cal.Wmm.toFixed(2) +
      ' mm, h = ' + cal.hMm + ' mm, ' + new Date(cal.ts).toLocaleDateString() +
      '). Currently entered εr: ' + $('in-er').value + '.';
  }
  $('btn-calibrate').addEventListener('click', function () {
    showError('cal-error', null);
    var fVna = num('in-vna');
    var dims = calibrationDims();
    if (!isPos(fVna)) { showError('cal-error', 'Enter the resonant frequency measured on the VNA (GHz).'); return; }
    if (!dims) {
      showError('cal-error', 'Calibration needs patch dimensions: take the photo measurement (step 2) or enter caliper L/W below.');
      return;
    }
    var h = num('in-h');
    if (!isPos(h)) { showError('cal-error', 'Enter the substrate height h (step 1).'); return; }
    var er = F.solveEr({ freqGHz: fVna, Lmm: dims.Lmm, Wmm: dims.Wmm, hMm: h });
    if (er === null) {
      showError('cal-error', 'No εr between 1.01 and 20 makes the model predict ' + fVna +
        ' GHz for these dimensions. Double-check the VNA frequency (is it the patch resonance?), the dimensions and h. Nothing has been saved.');
      $('cal-result').textContent = '—';
      return;
    }
    var nominal = num('in-er');
    $('cal-result').textContent = 'Effective εr = ' + er.toFixed(3) + ' (entered εr ' + nominal +
      (isFinite(nominal) ? ', difference ' + signed((er / nominal - 1) * 100, 1) + '%)' : '') +
      ', from ' + dims.src + ' and VNA ' + fVna + ' GHz.';
    try {
      localStorage.setItem(CAL_KEY, JSON.stringify({
        er: er, freqGHz: fVna, Lmm: dims.Lmm, Wmm: dims.Wmm, hMm: h, ts: Date.now()
      }));
    } catch (e) {}
    showSavedCal();
  });
  $('btn-apply-cal').addEventListener('click', function () {
    var cal = null;
    try { cal = JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch (e) {}
    if (!cal) return;
    $('in-er').value = cal.er.toFixed(3);
    saveSettings();
    refreshAll();
    showSavedCal();
    $('cal-result').textContent = 'Applied εr = ' + cal.er.toFixed(3) + ' to the design in step 1.';
  });
  $('btn-clear-cal').addEventListener('click', function () {
    try { localStorage.removeItem(CAL_KEY); } catch (e) {}
    $('cal-saved').hidden = true;
    $('cal-result').textContent = 'Saved calibration cleared.';
  });

  /* ---------------- wiring ---------------- */
  function refreshAll() { updateDesign(); updateMeasurement(); }

  ['in-freq', 'in-er', 'in-h'].forEach(function (id) {
    $(id).addEventListener('input', function () { saveSettings(); refreshAll(); showSavedCal(); });
  });
  ['in-Ldes', 'in-Wdes'].forEach(function (id) {
    $(id).addEventListener('input', function () {
      desDirty = true;
      $('des-dirty').hidden = false;
      refreshAll();
    });
  });
  $('btn-recalc').addEventListener('click', function () {
    desDirty = false;
    $('des-dirty').hidden = true;
    refreshAll();
  });
  ['in-erTol', 'in-measErr', 'in-refSide'].forEach(function (id) {
    $(id).addEventListener('input', function () { saveSettings(); refreshAll(); });
  });
  ['in-calL', 'in-calW'].forEach(function (id) {
    $(id).addEventListener('input', updateCaliper);
  });

  loadSettings();
  refreshAll();
  showSavedCal();
})();
