# FabCheck

A browser tool that checks a fabricated **rectangular microstrip patch antenna** against its design, using one top-down photo.

**Live demo:** https://mukeshbalaji80.github.io/FabCheck/

## What it does
- Calculates patch length and width for a target frequency, substrate dielectric constant and height.
- Measures the fabricated patch from a photo, using a reference square of known size to correct perspective and set the scale.
- Shows the measured size against the design, and an estimate of the resonant frequency shift.
- Gives an uncertainty range, and suggests a corrected patch length.
- Can calibrate the substrate dielectric constant from a VNA reading, and compare photo measurements with caliper readings.

## How to use
1. Enter your design values.
2. Set the reference square side in mm (for example 40).
3. Upload a sharp, top-down photo with the reference square beside the patch.
4. Click the four corners of the square, then the four corners of the patch (or use the Find buttons), and read the results.

Photos stay in your browser. Nothing is uploaded.

## Accuracy
- Tested only on synthetic images. Not yet validated on real board photos.
- On clean synthetic images the worst error was 0.104 mm. With added blur and noise, errors reached up to 3.5 mm, so draggable corners are the more reliable method on blurry photos.
- Frequencies are estimates from standard transmission-line equations. They do not replace EM simulation or a VNA measurement.

## Limits
Rectangular patches only. No slots, feed or bandwidth modelling.

## Built with
HTML, CSS, JavaScript and OpenCV.js (loaded from a CDN, so the first load needs internet).

## Developer
Mukesh Balaji, ECE student
