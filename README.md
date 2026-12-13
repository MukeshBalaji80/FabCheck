# FabCheck

Check a fabricated **rectangular microstrip patch antenna** against its design, using one top-down photo.

Enter the target frequency, substrate ε<sub>r</sub> and height, and the designed patch L/W. Photograph the board next to a
reference square of known size. FabCheck corrects perspective, measures the patch in millimetres, shows the fabrication
error, estimates the resonant-frequency shift with the standard transmission-line equations, gives an uncertainty,
suggests a corrected patch length — and can calibrate ε<sub>r</sub> from a VNA measurement and validate the photo
measurement against calipers.

**Privacy:** plain HTML/CSS/JavaScript + OpenCV.js (loaded from a CDN). No backend, no database, no upload —
photos are processed locally in the browser. Suitable for GitHub Pages.

> Every frequency is an **estimate**. The transmission-line model is not a replacement for EM simulation
> or a VNA measurement. If the photo is blurred, or the reference square can't be found, FabCheck says so
> and waits for manual corners — it never guesses a measurement.

## Run it

```sh
# any static server, e.g.
python -m http.server 8765
# then open http://localhost:8765
```

Or deploy the folder to GitHub Pages (repo → Settings → Pages → deploy from branch). An internet connection
is needed once to fetch OpenCV.js (~8 MB, cached afterwards); if it can't load, auto-detection is unavailable
but **manual corner tapping works fully offline**.

On a phone, use the file picker / camera in the photo section. There's also a built-in **synthetic demo board**
(known truth: 40 mm reference, 29.42 × 38.01 mm patch) to try the whole flow without hardware.

## How the photo measurement works

1. **Reference square first.** Its four image corners are mapped to a true square of the entered side length
   (a homography). This both sets the mm scale *and* undoes perspective tilt — a plain pixels-per-mm scale
   would mis-read a tilted photo by tens of percent.
2. **Patch corners** are mapped through the same homography; opposite sides are averaged and assigned to L/W
   (by closeness to the design, or swap manually).
3. Corners are found by OpenCV (Canny → contours → polygon approximation, with a convex-hull search for
   patch+feed outlines, sub-pixel refinement) or tapped manually — and are always **draggable** afterwards.

Photo tips: lens parallel to the board, reference square **large in frame and close to the patch** on the same
flat surface (a distant small square amplifies corner error through the homography), sharp focus, diffuse light.

## Equations (transmission-line model)

```
W        = c/(2f) · √(2/(εr+1))
εeff     = (εr+1)/2 + (εr−1)/2 · (1 + 12h/W)^(−1/2)
ΔL       = 0.412h · (εeff+0.3)(W/h+0.264) / ((εeff−0.258)(W/h+0.8))
L        = c/(2f·√εeff) − 2ΔL          (design)
fr       = c / (2(L+2ΔL)·√εeff)        (estimate from fabricated dims)
```

Uncertainties are propagated by re-running the exact equations at the extremes (dimension error ±, ε<sub>r</sub> ±%)
— RSS for the dimension part, worst-case for the combined range. VNA calibration bisects ε<sub>r</sub> until the model
reproduces the measured frequency for the patch's dimensions, and saves it (localStorage) for the next design.

### Worked example (verified by `tests/antenna.test.js`)

Design **2.40 GHz, ε<sub>r</sub> = 4.4, h = 1.6 mm** (loaded as the page defaults):

| Quantity | Value |
|---|---|
| Width W | **38.01 mm** |
| Length L | **29.42 mm** |
| ε<sub>eff</sub> | 4.086 |
| Fringing ΔL (each end) | 0.74 mm |
| Round-trip estimate from those dims | 2.400 GHz |

Hand-check: c/2f = 62.5 mm; W = 62.5·√(2/5.4) = 38.0 mm; ε<sub>eff</sub> = 2.7 + 1.7·(1+12·1.6/38.0)^(−½) = 4.086;
L<sub>eff</sub> = 62.5/√4.086 = 30.9 mm; L = 30.9 − 2·0.74 = 29.4 mm. ✓ (This is the classic FR-4 2.4 GHz patch.)

Also verified end-to-end in a real browser: the synthetic demo board (true patch 29.42 × 38.01 mm,
40 mm reference, slightly rotated, with feed line) auto-detected and measured **29.46 × 38.01 mm**
(errors +0.04 / +0.00 mm), estimating 2.397 GHz — a shift far below the ±16 MHz measurement
uncertainty, so the page reports it as "Too small to detect".

## Tests

```sh
node tests/antenna.test.js   # equations, calibration, homography (25 checks)
```

Photo accuracy is tested against the **actual shipped `detect.js`** (not a reimplementation):
serve the folder (`python -m http.server 8765`) and open `tests/accuracy_test.html`. It generates
clean synthetic boards in-browser (rotations, tilts, sizes, feed positions; rendered 6× supersampled
and area-downscaled, like camera pixels), runs the real detection + homography, and prints
true vs measured for every case. Latest run (true patch 29.42 × 38.01 mm in all cases):

| Case | Measured (short × long) | Max err |
|---|---|---|
| flat, feed right | 29.430 × 38.019 | 0.010 mm |
| rot +18° | 29.429 × 38.029 | 0.019 mm |
| rot −38°, feed bottom | 29.449 × 38.073 | 0.063 mm |
| rot 45°, 1050² | 29.524 × 38.103 | 0.104 mm |
| tiltX 22° | 29.450 × 38.064 | 0.054 mm |
| tiltX 32° strong perspective, feed top | 29.438 × 38.037 | 0.027 mm |
| tiltY 25° | 29.437 × 38.049 | 0.039 mm |
| tiltX 18° + tiltY −16°, feed bottom | 29.421 × 37.991 | 0.019 mm |
| small (800×600, 1.1 px/mm) | 29.448 × 38.113 | 0.103 mm |
| large (2000×1400, 3.4 px/mm), feed left | 29.425 × 38.017 | 0.007 mm |
| feed top | 29.466 × 38.108 | 0.098 mm |
| feed bottom, tiltY −18° | 29.421 × 37.989 | 0.021 mm |

10 of 12 cases are within 0.1 mm; the worst is 0.104 mm. The residual error is dominated by
reference-corner localisation (~0.02–0.04 px) amplified by homography extrapolation to the patch —
i.e. keep the reference square large and close to the patch, as the page advises.

The same 12 geometries are also run with phone-photo degradation applied (canvas blur + uniform
grey noise, seeded): **blur 1px / ±6 grey levels** and **blur 2px / ±10**. Detection (reference +
patch found by the real `detect.js`) succeeds in all 36 runs; localisation necessarily degrades
with blur — worst-case errors are 1.56 mm (blur1±6) and 3.47 mm (blur2±10), most cases well under
1 mm. When edge evidence is weak the page says detection looks unreliable and asks for manual
corners rather than presenting a guess as a measurement.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure (4 steps: Design · Photo · Results · Calibrate/validate) |
| `styles.css` | Phone-first styling |
| `antenna.js` | Pure calculator + geometry (homography, blur metric) — runs in browser and Node |
| `detect.js` | OpenCV.js quad detection (optional; manual mode needs no library) |
| `app.js` | UI wiring, canvas overlay with draggable corners, demo board |
| `tests/` | Equation tests (`antenna.test.js`) and browser accuracy battery (`accuracy_test.html`, runs the real `detect.js`) |

## Limitations (v1 scope)

- Rectangular patches only — no slots/shapes, no feed/gain/bandwidth modelling, no EM simulation.
- Model accuracy degrades for thick substrates; ε<sub>r</sub> error usually dominates everything — hence the VNA calibration.
- Photo measurement is only as good as the corners: drag them onto the copper edges, and check against calipers (step 4).
- **Accuracy has not yet been validated on real board photos.** All accuracy figures above come from
  clean or synthetically degraded (blurred/noisy) rendered images. Real photos add lighting gradients,
  shadows, reflections, lens distortion and substrate texture that these tests do not model — treat
  photo measurements as estimates and validate against calipers.
