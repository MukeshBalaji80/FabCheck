/* FabCheck — optional OpenCV.js quadrilateral detection.
 * If OpenCV never loads (offline, blocked CDN) every feature here simply
 * reports "not ready" and the app falls back to manual corner tapping,
 * which needs no library at all. Nothing is ever guessed.
 */
(function (global) {
  'use strict';

  var ready = false;

  function probe() {
    if (ready) return true;
    try {
      if (typeof cv === 'undefined' || !cv.Mat) return false;
      var m = new cv.Mat(1, 1, cv.CV_8UC1);
      m.delete();
      ready = true;
      return true;
    } catch (e) { return false; }
  }
  // Poll until the async OpenCV script initialises (or give up polling; the
  // button handler re-probes, so a late load still gets picked up).
  var tries = 0;
  var timer = setInterval(function () {
    if (probe() || ++tries > 120) clearInterval(timer);
  }, 500);

  function dedupe(quads, imgW, imgH) {
    var keep = [];
    var diag = Math.sqrt(imgW * imgW + imgH * imgH);
    quads.forEach(function (q) {
      var dup = keep.some(function (k) {
        return global.FabCalc.dist(k.centroid, q.centroid) < 0.03 * diag;
      });
      if (!dup) keep.push(q);
    });
    return keep;
  }

  /**
   * Find quadrilateral outlines in a canvas (the displayed photo).
   * Returns [{ points:[{x,y}...], centroid, aspect, area }] largest first,
   * in canvas pixel coordinates. Candidates only — the user picks which is
   * the reference square / the patch, and can drag corners afterwards.
   */
  function detectQuads(canvas) {
    if (!probe()) return null;
    var src = null, gray = null, grayS = null, blur = null, edges = null, contours = null, kernel = null;
    var gx = null, gy = null;
    try {
      src = cv.imread(canvas);
      var imgArea = src.rows * src.cols;
      gray = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);
      // Two edge-finding regimes, chosen by measured noise (median Sobel
      // gradient after a light blur: ~0 on clean images, >4 on noisy ones).
      // Clean images keep the original pipeline (Gaussian 5x5, fixed Canny
      // 50/150, refinement on raw gray) whose accuracy is verified. Noisy or
      // blurred photos need robust handling: fixed thresholds miss
      // low-contrast edges entirely (e.g. a white reference square on silver
      // ground, gradient ~50-90 after blur, has no strong seed edge), so we
      // median-blur, smooth more, and adapt thresholds to the gradient
      // distribution; refinement then samples a Gaussian-denoised gray
      // (symmetric, preserves straight-edge midpoints; median is avoided
      // there — its staircase artifacts bias profile crossings).
      function gradientMags(mat) {
        var mgx = new cv.Mat(), mgy = new cv.Mat();
        cv.Sobel(mat, mgx, cv.CV_32F, 1, 0, 3);
        cv.Sobel(mat, mgy, cv.CV_32F, 0, 1, 3);
        var dxd = mgx.data32F, dyd = mgy.data32F, W = mat.cols, H = mat.rows;
        var arr = new Float32Array(Math.ceil(W / 2) * Math.ceil(H / 2));
        var n = 0;
        for (var yy = 1; yy < H - 1; yy += 2) {
          for (var xx = 1; xx < W - 1; xx += 2) {
            var idx = yy * W + xx;
            arr[n++] = Math.hypot(dxd[idx], dyd[idx]);
          }
        }
        mgx.delete(); mgy.delete();
        return arr.subarray(0, n).slice().sort();
      }
      var blurTmp = new cv.Mat();
      cv.GaussianBlur(gray, blurTmp, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      var mags0 = gradientMags(blurTmp);
      var p50 = mags0.length ? mags0[Math.floor(0.5 * (mags0.length - 1))] : 0;
      var cannyLo, cannyHi;
      if (p50 <= 1.5) {
        blur = blurTmp;
        grayS = gray.clone();
        cannyLo = 50; cannyHi = 150;
      } else {
        blurTmp.delete();
        var med = new cv.Mat();
        cv.medianBlur(gray, med, 5);
        blur = new cv.Mat();
        cv.GaussianBlur(med, blur, new cv.Size(9, 9), 0, 0, cv.BORDER_DEFAULT);
        grayS = new cv.Mat();
        cv.GaussianBlur(gray, grayS, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
        med.delete();
        var mags = gradientMags(blur);
        var p99 = mags.length ? mags[Math.floor(0.99 * (mags.length - 1))] : 0;
        cannyHi = Math.min(90, Math.max(18, 0.45 * p99));
        cannyLo = Math.max(5, 0.45 * cannyHi);
      }
      edges = new cv.Mat();
      cv.Canny(blur, edges, cannyLo, cannyHi, 3, false);
      kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
      cv.dilate(edges, edges, kernel);

      // Refine quad corners by fitting each edge's true line to sub-pixel
      // edge positions sampled from grayscale profiles across the segment
      // (midpoint-threshold crossing along the edge normal), with robust
      // trimming, then intersecting adjacent lines. A dilated-contour polygon
      // corner can be off by ~2 px, and binary Canny pixels by ~0.2 px after
      // averaging; profile crossings locate a clean step edge to ~0.05 px.
      function refineByLines(pts) {
        var gdata = grayS.data, Gw = grayS.cols, Gh = grayS.rows;
        function sampleGray(x, y) {
          var x0 = Math.floor(x), y0 = Math.floor(y);
          if (x0 < 0 || y0 < 0 || x0 >= Gw - 1 || y0 >= Gh - 1) return NaN;
          var fx = x - x0, fy = y - y0;
          var i00 = gdata[y0 * Gw + x0], i10 = gdata[y0 * Gw + x0 + 1];
          var i01 = gdata[(y0 + 1) * Gw + x0], i11 = gdata[(y0 + 1) * Gw + x0 + 1];
          return (i00 * (1 - fx) + i10 * fx) * (1 - fy) + (i01 * (1 - fx) + i11 * fx) * fy;
        }
        function fitLine(arr) {
          var n = arr.length, cx = 0, cy = 0, i, p;
          for (i = 0; i < n; i++) { cx += arr[i].x; cy += arr[i].y; }
          cx /= n; cy /= n;
          var sxx = 0, syy = 0, sxy = 0;
          for (i = 0; i < n; i++) {
            var dx = arr[i].x - cx, dy = arr[i].y - cy;
            sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
          }
          var theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
          return { cx: cx, cy: cy, dx: Math.cos(theta), dy: Math.sin(theta) };
        }
        function robustFit(arr) {
          if (arr.length < 10) return null;
          var thresholds = [1.2, 0.7, 0.4];
          for (var it = 0; it < thresholds.length; it++) {
            var line = fitLine(arr);
            var thr = thresholds[it], kept = [];
            arr.forEach(function (p) {
              var res = Math.abs((p.x - line.cx) * -line.dy + (p.y - line.cy) * line.dx);
              if (res <= thr) kept.push(p);
            });
            if (kept.length < 10) break;
            if (kept.length === arr.length) break;
            arr = kept;
          }
          return fitLine(arr);
        }
        // Sub-pixel edge points along segment A→B: at each station, walk the
        // intensity profile across ±halfWin and take the midpoint crossing
        // nearest the segment centre among strong crossings.
        function sampleEdgePoints(pA, pB, halfWin) {
          var dx = pB.x - pA.x, dy = pB.y - pA.y;
          var len = Math.hypot(dx, dy);
          if (len < 12) return [];
          var ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
          var stations = Math.floor(len * 1.52); // ~0.5 px spacing along the edge
          if (stations < 10) return [];
          var arr = [];
          for (var s = 0; s <= stations; s++) {
            var t = 0.12 + 0.76 * (s / stations);
            var sx = pA.x + dx * t, sy = pA.y + dy * t;
            var prof = [], offs = [], ok = true;
            for (var o = -halfWin; o <= halfWin + 0.001; o += 0.25) {
              var v = sampleGray(sx + nx * o, sy + ny * o);
              if (!isFinite(v)) { ok = false; break; }
              prof.push(v); offs.push(o);
            }
            if (!ok) continue;
            var lo = Math.min.apply(null, prof), hi = Math.max.apply(null, prof);
            if (hi - lo < 20) continue; // no real step here
            var thr = (lo + hi) / 2, crossings = [], maxGrad = 0;
            for (var i4 = 0; i4 < prof.length - 1; i4++) {
              var v0 = prof[i4] - thr, v1 = prof[i4 + 1] - thr;
              if ((v0 <= 0 && v1 > 0) || (v0 > 0 && v1 <= 0)) {
                var grad = Math.abs(prof[i4 + 1] - prof[i4]);
                crossings.push({ off: offs[i4] + (offs[i4 + 1] - offs[i4]) * (v0 / (v0 - v1)), grad: grad });
                if (grad > maxGrad) maxGrad = grad;
              }
            }
            var bestOff = null;
            crossings.forEach(function (cr) {
              if (cr.grad >= 0.6 * maxGrad && (bestOff === null || Math.abs(cr.off) < Math.abs(bestOff))) bestOff = cr.off;
            });
            if (bestOff === null) continue;
            arr.push({ x: sx + nx * bestOff, y: sy + ny * bestOff });
          }
          return arr;
        }
        function edgeLine(pA, pB) {
          // Wide search (halfWin 7) around the possibly-drifted segment, then
          // robust line fit. (An erf-model LSQ polish was tried and removed:
          // it performed worse on downscaled-rendered images.)
          return robustFit(sampleEdgePoints(pA, pB, 7));
        }
        function intersect(l1, l2) {
          var det = l1.dx * -l2.dy + l2.dx * l1.dy;
          if (Math.abs(det) < 1e-9) return null;
          var rx = l2.cx - l1.cx, ry = l2.cy - l1.cy;
          var a = (rx * -l2.dy + l2.dx * ry) / det;
          return { x: l1.cx + a * l1.dx, y: l1.cy + a * l1.dy };
        }
        var lines = [];
        for (var i2 = 0; i2 < 4; i2++) lines.push(edgeLine(pts[i2], pts[(i2 + 1) % 4]));
        var out = pts.slice();
        for (var i3 = 0; i3 < 4; i3++) {
          var lPrev = lines[(i3 + 3) % 4], lNext = lines[i3];
          if (!lPrev || !lNext) continue;
          var p = intersect(lPrev, lNext);
          if (p && global.FabCalc.dist(p, pts[i3]) < 18) out[i3] = p;
        }
        return out;
      }

      contours = new cv.MatVector();
      var hierarchy = new cv.Mat();
      cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      hierarchy.delete();

      var quads = [];
      for (var i = 0; i < contours.size(); i++) {
        var cnt = contours.get(i);
        var area = cv.contourArea(cnt);
        if (area > 0.0015 * imgArea && area < 0.75 * imgArea) {
          var peri = cv.arcLength(cnt, true);
          var approx = new cv.Mat();
          cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
          var quadPts = null, fromHull = false;
          if (approx.rows === 4) {
            quadPts = [];
            for (var j0 = 0; j0 < 4; j0++) {
              quadPts.push({ x: approx.intAt(j0, 0), y: approx.intAt(j0, 1) });
            }
          } else {
            // A feed line attached to the patch makes its outer contour
            // non-quadrilateral, but the patch corners are hull vertices.
            // Search hull-vertex quadruples for a rectangle-like quad:
            // opposite sides near-equal, sane aspect, large area.
            var hull = new cv.Mat();
            try {
              cv.convexHull(cnt, hull, false, true); // returnPoints=true: hull points, not indices
              var hullArea = cv.contourArea(hull);
              var hullApprox = new cv.Mat();
              cv.approxPolyDP(hull, hullApprox, 0.01 * cv.arcLength(hull, true), true);
              var hp = [];
              for (var hI = 0; hI < hullApprox.rows; hI++) {
                hp.push({ x: hullApprox.intAt(hI, 0), y: hullApprox.intAt(hI, 1) });
              }
              hullApprox.delete();
              if (hp.length >= 4 && hp.length <= 18) {
                // Score by rectangle quality, NOT area: a feed-including
                // trapezoid can be larger than the patch itself.
                var bestMetric = Infinity, bestQuad = null;
                var FC = global.FabCalc;
                for (var a = 0; a < hp.length; a++) for (var b = a + 1; b < hp.length; b++)
                for (var cI = b + 1; cI < hp.length; cI++) for (var d = cI + 1; d < hp.length; d++) {
                  var q = [hp[a], hp[b], hp[cI], hp[d]];
                  var s0 = FC.dist(q[0], q[1]), s1 = FC.dist(q[1], q[2]);
                  var s2 = FC.dist(q[2], q[3]), s3 = FC.dist(q[3], q[0]);
                  var smin = Math.min(s0, s1, s2, s3), smax = Math.max(s0, s1, s2, s3);
                  if (smin <= 12 || smax / smin > 3.0) continue;
                  var oppErr = Math.abs(s0 - s2) / Math.max(s0, s2) + Math.abs(s1 - s3) / Math.max(s1, s3);
                  if (oppErr > 0.70) continue;
                  var qArea = 0;
                  for (var k2 = 0; k2 < 4; k2++) {
                    var p1 = q[k2], p2 = q[(k2 + 1) % 4];
                    qArea += p1.x * p2.y - p2.x * p1.y;
                  }
                  qArea = Math.abs(qArea) / 2;
                  if (qArea < 0.35 * hullArea) continue;
                  var diagA = FC.dist(q[0], q[2]), diagB = FC.dist(q[1], q[3]);
                  var diagErr = Math.abs(diagA - diagB) / Math.max(diagA, diagB);
                  var metric = oppErr + 0.5 * diagErr - 0.05 * (qArea / hullArea);
                  if (metric < bestMetric) { bestMetric = metric; bestQuad = q; }
                }
                if (bestQuad) { quadPts = bestQuad; fromHull = true; }
              }
            } catch (e) { /* no quad from this contour */ }
            hull.delete();
          }
          if (quadPts) {
            var pts = quadPts;
            var sides = [];
            for (var k = 0; k < 4; k++) {
              sides.push(global.FabCalc.dist(pts[k], pts[(k + 1) % 4]));
            }
            var mn = Math.min.apply(null, sides), mx = Math.max.apply(null, sides);
            // Opposite sides must match EACH OTHER (perspective allows ~40%);
            // this is not an aspect-ratio limit — a tilted patch's apparent
            // aspect can exceed 1.6 while its opposite sides still match.
            var opp = Math.max(
              Math.abs(sides[0] - sides[2]) / Math.max(sides[0], sides[2]),
              Math.abs(sides[1] - sides[3]) / Math.max(sides[1], sides[3]));
            if (mn > 12 && mx / mn < 4.5 && opp < 0.45) {
              // Dilated-edge polygons are biased outwards by a few px; refine
              // corners to sub-pixel on the un-dilated grayscale (best effort).
              try {
                var cm = new cv.Mat(4, 1, cv.CV_32FC2);
                pts.forEach(function (p, idx) {
                  cm.data32F[idx * 2] = p.x; cm.data32F[idx * 2 + 1] = p.y;
                });
                var crit = new cv.TermCriteria(cv.TERM_CRITERIA_EPS + cv.TERM_CRITERIA_MAX_ITER, 40, 0.001);
                cv.cornerSubPix(grayS, cm, new cv.Size(6, 6), new cv.Size(-1, -1), crit);
                pts = pts.map(function (p, idx) {
                  return { x: cm.data32F[idx * 2], y: cm.data32F[idx * 2 + 1] };
                });
                crit.delete(); cm.delete();
              } catch (e) { /* keep approx corners */ }
              try { pts = refineByLines(pts); } catch (e) { /* keep cornerSubPix corners */ }
              // Edge-support score: fraction of the quad perimeter with a
              // Canny edge pixel within 2px. Low support = unreliable outline.
              var support = 0;
              try {
                var ed = edges.data, EW = edges.cols, EH = edges.rows;
                var totS = 0, hitS = 0;
                for (var ei = 0; ei < 4; ei++) {
                  var pa2 = pts[ei], pb2 = pts[(ei + 1) % 4];
                  var steps = Math.max(2, Math.floor(global.FabCalc.dist(pa2, pb2) / 3));
                  for (var si2 = 0; si2 <= steps; si2++) {
                    var tt2 = si2 / steps;
                    var px2 = Math.round(pa2.x + (pb2.x - pa2.x) * tt2);
                    var py2 = Math.round(pa2.y + (pb2.y - pa2.y) * tt2);
                    totS++;
                    var foundS = false;
                    for (var oy2 = -2; oy2 <= 2 && !foundS; oy2++) {
                      for (var ox3 = -2; ox3 <= 2; ox3++) {
                        var qx2 = px2 + ox3, qy2 = py2 + oy2;
                        if (qx2 >= 0 && qy2 >= 0 && qx2 < EW && qy2 < EH && ed[qy2 * EW + qx2] > 0) { foundS = true; break; }
                      }
                    }
                    if (foundS) hitS++;
                  }
                }
                support = totS ? hitS / totS : 0;
              } catch (e) { support = 0; }
              var ordered = global.FabCalc.orderQuad(pts);
              quads.push({
                points: ordered,
                centroid: global.FabCalc.centroid(ordered),
                aspect: mx / mn,
                area: area,
                support: support,
                fromHull: fromHull
              });
            }
          }
          approx.delete();
        }
        cnt.delete();
      }
      // Prefer direct contour quads over hull-derived ones at the same
      // location: hull corners can be displaced along edges (feed junction),
      // which degrades the subsequent line fits.
      quads.sort(function (a, b) {
        if (!!a.fromHull !== !!b.fromHull) return a.fromHull ? 1 : -1;
        return b.area - a.area;
      });
      return dedupe(quads.slice(0, 14), src.cols, src.rows).slice(0, 10);
    } catch (e) {
      return null;
    } finally {
      [src, gray, grayS, blur, edges, kernel, gx, gy].forEach(function (m) { if (m) { try { m.delete(); } catch (e) {} } });
      if (contours) { try { contours.delete(); } catch (e) {} }
    }
  }

  global.FabDetect = { isReady: probe, detectQuads: detectQuads };
})(typeof window !== 'undefined' ? window : globalThis);
