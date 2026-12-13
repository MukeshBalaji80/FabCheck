/* FabCheck — pure calculation & geometry library.
 * No DOM, no OpenCV: runs identically in the browser and in Node (for tests).
 *
 * Rectangular patch, transmission-line model (Pozar):
 *   W       = c/(2f) * sqrt(2/(er+1))
 *   eps_eff = (er+1)/2 + (er-1)/2 * (1 + 12h/W)^(-1/2)
 *   dL      = 0.412h * ((eps_eff+0.3)(W/h+0.264)) / ((eps_eff-0.258)(W/h+0.8))
 *   L_eff   = c/(2 f sqrt(eps_eff)) ;  L = L_eff - 2 dL
 * Inverse (estimate from fabricated dims):
 *   L_eff = L + 2 dL ;  f_r = c / (2 L_eff sqrt(eps_eff))
 */
(function (global) {
  'use strict';

  var C0 = 299792458; // speed of light, m/s

  function isPos(x) { return typeof x === 'number' && isFinite(x) && x > 0; }

  function checkDielectric(er) {
    if (!isPos(er) || er < 1) throw new Error('Dielectric constant must be >= 1.');
  }

  /** Effective dielectric constant for patch width W (mm) on substrate height h (mm). */
  function epsEff(Wmm, hMm, er) {
    checkDielectric(er);
    if (!isPos(Wmm) || !isPos(hMm)) throw new Error('Width and substrate height must be positive.');
    var u = Wmm / hMm;
    return (er + 1) / 2 + ((er - 1) / 2) * Math.pow(1 + 12 / u, -0.5);
  }

  /** Fringing length extension dL (mm), one end. */
  function deltaL(Wmm, hMm, er) {
    var ee = epsEff(Wmm, hMm, er);
    var u = Wmm / hMm;
    return 0.412 * hMm * ((ee + 0.3) * (u + 0.264)) / ((ee - 0.258) * (u + 0.8));
  }

  /** Design a patch for freqGHz. Returns all intermediate quantities. */
  function designPatch(args) {
    var f = args.freqGHz, er = args.er, h = args.hMm;
    if (!isPos(f)) throw new Error('Target frequency must be positive.');
    checkDielectric(er);
    if (!isPos(h)) throw new Error('Substrate height must be positive.');
    var fHz = f * 1e9;
    var Wmm = (C0 / (2 * fHz)) * Math.sqrt(2 / (er + 1)) * 1000;
    var ee = epsEff(Wmm, h, er);
    var dL = deltaL(Wmm, h, er);
    var LeffMm = (C0 / (2 * fHz * Math.sqrt(ee))) * 1000;
    return {
      freqGHz: f, er: er, hMm: h,
      Wmm: Wmm, Lmm: LeffMm - 2 * dL,
      epsEff: ee, deltaLMm: dL, LeffMm: LeffMm
    };
  }

  /**
   * Patch length required for freqGHz given an existing patch WIDTH Wmm
   * (used for the "corrected length" suggestion: width stays as fabricated).
   */
  function requiredLength(args) {
    var f = args.freqGHz, er = args.er, h = args.hMm, W = args.Wmm;
    if (!isPos(f) || !isPos(W)) throw new Error('Frequency and width must be positive.');
    checkDielectric(er); if (!isPos(h)) throw new Error('Substrate height must be positive.');
    var fHz = f * 1e9;
    var ee = epsEff(W, h, er);
    var dL = deltaL(W, h, er);
    var LeffMm = (C0 / (2 * fHz * Math.sqrt(ee))) * 1000;
    return { Lmm: LeffMm - 2 * dL, epsEff: ee, deltaLMm: dL, LeffMm: LeffMm };
  }

  /** Estimate resonant frequency from (measured or designed) patch dimensions. */
  function estimateFreq(args) {
    var L = args.Lmm, W = args.Wmm, er = args.er, h = args.hMm;
    if (!isPos(L) || !isPos(W)) throw new Error('Patch length and width must be positive.');
    checkDielectric(er); if (!isPos(h)) throw new Error('Substrate height must be positive.');
    var ee = epsEff(W, h, er);
    var dL = deltaL(W, h, er);
    var LeffM = (L + 2 * dL) / 1000;
    var fHz = C0 / (2 * LeffM * Math.sqrt(ee));
    return { freqGHz: fHz / 1e9, epsEff: ee, deltaLMm: dL, LeffMm: L + 2 * dL };
  }

  /**
   * Solve for the substrate er that makes the model predict freqGHz for the
   * given dimensions (VNA calibration). f decreases monotonically with er,
   * so bisection is safe. Returns null if no er in [erMin, erMax] fits.
   */
  function solveEr(args) {
    var f = args.freqGHz, L = args.Lmm, W = args.Wmm, h = args.hMm;
    var lo = args.erMin || 1.01, hi = args.erMax || 20;
    function fAt(er) { return estimateFreq({ Lmm: L, Wmm: W, er: er, hMm: h }).freqGHz; }
    var fLo, fHi;
    try { fLo = fAt(lo); fHi = fAt(hi); } catch (e) { return null; }
    if (f < fHi || f > fLo) return null; // target outside reachable range
    for (var i = 0; i < 80; i++) {
      var mid = (lo + hi) / 2;
      if (fAt(mid) > f) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /**
   * Frequency uncertainty from a dimension measurement error of +/- deltaMm.
   * Exact finite differences of the model (not a linearised derivative),
   * combined root-sum-square and worst-case.
   */
  function measUncertainty(args) {
    var L = args.Lmm, W = args.Wmm, er = args.er, h = args.hMm, d = args.deltaMm;
    if (!isPos(d)) throw new Error('Measurement error must be positive.');
    var f0 = estimateFreq({ Lmm: L, Wmm: W, er: er, hMm: h }).freqGHz;
    function f(Lm, Wm, erm) { return estimateFreq({ Lmm: Lm, Wmm: Wm, er: erm, hMm: h }).freqGHz; }
    var dLen = Math.abs(f(L + d, W, er) - f(L - d, W, er)) / 2;       // GHz
    var dWid = Math.abs(f(L, W + d, er) - f(L, W - d, er)) / 2;       // GHz
    return {
      freqGHz: f0,
      fromLengthMHz: dLen * 1000,
      fromWidthMHz: dWid * 1000,
      rssMHz: Math.sqrt(dLen * dLen + dWid * dWid) * 1000,
      worstMHz: (dLen + dWid) * 1000
    };
  }

  /** Frequency range when er varies by +/- tolPct percent. */
  function erUncertainty(args) {
    var L = args.Lmm, W = args.Wmm, er = args.er, h = args.hMm, tol = args.tolPct;
    if (!(tol >= 0)) throw new Error('Tolerance must be >= 0.');
    var fHi = estimateFreq({ Lmm: L, Wmm: W, er: Math.max(1, er * (1 - tol / 100)), hMm: h }).freqGHz;
    var fLo = estimateFreq({ Lmm: L, Wmm: W, er: er * (1 + tol / 100), hMm: h }).freqGHz;
    return { lowGHz: fLo, highGHz: fHi, plusMHz: (fHi - args._f0) * 1000, spanMHz: (fHi - fLo) * 1000 };
  }

  /* ---------------- geometry: homography & quads ---------------- */

  function solveLinear(A, b) {
    var n = b.length, M = A.map(function (r, i) { return r.concat([b[i]]); });
    for (var col = 0; col < n; col++) {
      var piv = col, best = Math.abs(M[col][col]);
      for (var r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > best) { best = Math.abs(M[r][col]); piv = r; }
      }
      if (best < 1e-12) return null;
      var t = M[col]; M[col] = M[piv]; M[piv] = t;
      for (var r2 = 0; r2 < n; r2++) {
        if (r2 === col) continue;
        var f = M[r2][col] / M[col][col];
        for (var c = col; c <= n; c++) M[r2][c] -= f * M[col][c];
      }
    }
    return M.map(function (row, i) { return row[n] / row[i]; });
  }

  /** Homography H (3x3, h33=1) mapping src[4] -> dst[4] (points {x,y}). Null if degenerate. */
  function computeHomography(src, dst) {
    var A = [], b = [];
    for (var i = 0; i < 4; i++) {
      var x = src[i].x, y = src[i].y, u = dst[i].x, v = dst[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    var s = solveLinear(A, b);
    if (!s) return null;
    return [[s[0], s[1], s[2]], [s[3], s[4], s[5]], [s[6], s[7], 1]];
  }

  function applyHomography(H, p) {
    var d = H[2][0] * p.x + H[2][1] * p.y + H[2][2];
    if (Math.abs(d) < 1e-12) return null;
    return {
      x: (H[0][0] * p.x + H[0][1] * p.y + H[0][2]) / d,
      y: (H[1][0] * p.x + H[1][1] * p.y + H[1][2]) / d
    };
  }

  /** Cyclically order 4 points around their centroid (consistent winding). */
  function orderQuad(pts) {
    var cx = 0, cy = 0, i;
    for (i = 0; i < pts.length; i++) { cx += pts[i].x; cy += pts[i].y; }
    cx /= pts.length; cy /= pts.length;
    return pts.slice().sort(function (a, b) {
      return Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx);
    });
  }

  function dist(a, b) { var dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }

  function centroid(pts) {
    var x = 0, y = 0;
    for (var i = 0; i < pts.length; i++) { x += pts[i].x; y += pts[i].y; }
    return { x: x / pts.length, y: y / pts.length };
  }

  /**
   * Rectified patch size: the reference square (image corners, side refSideMm)
   * defines the image->board-millimetre homography; the patch corners are
   * mapped through it, so perspective tilt is corrected, not just scaled.
   * Returns { cornersMm, sidesMm:[s0,s1,s2,s3] } in cyclic order.
   */
  function rectifiedPatch(refImgPts, refSideMm, patchImgPts) {
    if (!isPos(refSideMm)) throw new Error('Reference side must be positive.');
    var ref = orderQuad(refImgPts);
    var s = refSideMm;
    var dst = [{ x: 0, y: 0 }, { x: s, y: 0 }, { x: s, y: s }, { x: 0, y: s }];
    var H = computeHomography(ref, dst);
    if (!H) return null;
    var patch = orderQuad(patchImgPts);
    var mm = patch.map(function (p) { return applyHomography(H, p); });
    if (mm.indexOf(null) >= 0) return null;
    var sides = [];
    for (var i = 0; i < 4; i++) sides.push(dist(mm[i], mm[(i + 1) % 4]));
    return { cornersMm: mm, sidesMm: sides, homography: H };
  }

  /**
   * Variance of the Laplacian of a grayscale image — standard blur metric.
   * gray: array-like of 0..255, row-major. Higher = sharper.
   * (Heuristic thresholds are applied by the caller; values depend on image content.)
   */
  function laplacianVariance(gray, w, h) {
    if (w < 3 || h < 3) return 0;
    var sum = 0, sum2 = 0, n = 0;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var lap = gray[i - w] + gray[i + w] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
        sum += lap; sum2 += lap * lap; n++;
      }
    }
    if (!n) return 0;
    var mean = sum / n;
    return sum2 / n - mean * mean;
  }

  var api = {
    C0: C0,
    epsEff: epsEff, deltaL: deltaL,
    designPatch: designPatch, requiredLength: requiredLength,
    estimateFreq: estimateFreq, solveEr: solveEr,
    measUncertainty: measUncertainty, erUncertainty: erUncertainty,
    computeHomography: computeHomography, applyHomography: applyHomography,
    orderQuad: orderQuad, centroid: centroid, dist: dist,
    rectifiedPatch: rectifiedPatch, laplacianVariance: laplacianVariance
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.FabCalc = api;
})(typeof window !== 'undefined' ? window : globalThis);
