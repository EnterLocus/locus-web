"""Stereo gravel wash, open ocean and reef ambience made from numerical noise.

No samples or trained generation models. The phase of each breaker varies
alongshore. Booming, whitewater, sheet and drain have different time spectra.
The source loops exactly, including noise and modulation.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import wave

import numpy as np
from scipy import signal
from scipy.interpolate import CubicSpline

SR = 44100
TAU = 2 * np.pi
# Five repetitions of the primary train in ShoreRenderer, plus alongshore drift.
SHORE_PERIOD = TAU * 1.02 / .86


def splash(name: str) -> np.ndarray:
    seed, rolls, seconds, gain = {
        'swash': (1123, 5, 5 * SHORE_PERIOD, .062),
        'soundings': (2792, 6, 39.2, .066),
        'reef': (6242, 6, 33.8, .059),
    }[name]
    gen = np.random.default_rng(seed)
    # Keep AAC frames whole to minimise padding at the loop.
    n = int(round(seconds * SR / 1024)) * 1024
    seconds = n / SR
    tick = np.arange(n, dtype=np.float32) / SR
    pair = np.zeros((n, 2), np.float32)

    def turbulence(lo, hi):
        # A periodic input extended symmetrically much farther than the filter tail.
        base = gen.standard_normal(n, dtype=np.float32)
        pads = SR // 2
        coeff = signal.butter(2, (lo, hi), btype="bandpass", fs=SR, output="sos")
        noise = signal.sosfilt(coeff, np.pad(base, pads, mode='wrap'))[pads:-pads]
        return (noise / np.std(noise)).astype('f4')

    def drift(hz):
        count = int(round(hz * seconds))
        knots = gen.standard_normal(count)
        return CubicSpline(np.linspace(0., seconds, count + 1),
                           np.append(knots, knots[0]), bc_type='periodic')(tick).astype('f4')

    def send(snd, pan):
        pair[:, 0] += np.sqrt(.5 - .5 * pan) * snd
        pair[:, 1] += np.sqrt(.5 + .5 * pan) * np.roll(snd, round(21 * pan))

    # Wave crests advancing as a broad band. The wings break before or after
    # the centre, carrying short splashes across the stereo field.
    for pan in [-.91, -.53, -.16, .23, .54, .87]:
        weight = 1. - .33 * abs(pan)
        t = np.arange(rolls, dtype='f4') * seconds / rolls
        if name == 'swash':
            t += .04 + .45 * np.sin(np.arange(rolls) * 1.57 + pan) + pan * .39
        else:
            t += gen.uniform(-1.4, 1.4, rolls) + pan * .6
        weights = (.85 + .2 * np.cos(TAU * np.arange(rolls) / rolls)) * gen.uniform(.82, 1.15, rolls)
        coarse = np.linspace(0, seconds, int(seconds * 120) + 1, dtype='f4')

        def front(offset, up, down):
            delta = (coarse[:, None] - t - offset + seconds/2) % seconds - seconds/2
            env = np.exp(-np.square(delta / np.where(delta > 0., down, up))) @ weights
            return np.interp(tick, coarse, env).astype('f4')

        heavy = front(-1.25, .73, 1.45)
        mass = front(-.78, .54, 1.43)
        fizz = front(.05, .90, 1.67)
        retreat = front(1.87, 1.13, 1.03)
        puff = np.clip(1. + .11 * drift(3.8) + .055 * drift(22.), .48, 1.54)
        if name == 'soundings':
            bass = (.76 + .49 * heavy) * turbulence(50, 220)
            mid = (.43 + .55 * mass) * turbulence(102, 523)
            spray = (.14 + .23 * fizz) * turbulence(365, 1410) + .083 * turbulence(1230, 3250)
            ocean = bass + mid + spray * puff
        else:
            bar = name == 'reef'
            bass = (.075 + (.29 if bar else .66) * heavy) * turbulence(79, 255)
            mid = (.11 + (.58 if bar else .7) * mass) * turbulence(140, 649)
            wash = (.10 + .44 * fizz + .14 * mass) * turbulence(410, 1570)
            hiss = (.05 + .22 * fizz + .072 * retreat) * turbulence(860, 3940)
            spray = (.012 + .091 * fizz + .076 * retreat) * turbulence(2080, 8210)
            # Intermittent, short, high-frequency bursts as air escapes
            # and shingle rolls through the outgoing sheet.
            grit = np.maximum(.0, drift(62 if bar else 116) - .88)
            drops = (.036 * fizz + (.049 if bar else .18) * retreat) * grit * turbulence(1320, 5680)
            ocean = bass + mid + (wash + hiss + spray + drops) * puff
        send(weight * ocean, pan)
    pair *= gain / np.sqrt(np.mean(pair * pair))
    # Fade to a quiet zero crossing within two milliseconds. Lossy decoders
    # may expose a few samples of padding even with gapless metadata.
    edge = np.sin(np.linspace(0., np.pi / 2, SR // 500)) ** 2
    pair[:len(edge)] *= edge[:, None]
    pair[-len(edge):] *= edge[::-1, None]
    if np.max(np.abs(pair)) > .88:
        raise ValueError("Unexpected peak in surf synthesis")
    return pair


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--layer", choices=["swash", "soundings", "reef", "all"], default="all")
    a = parser.parse_args()
    a.directory.mkdir(parents=True, exist_ok=True)
    for name in ("reef", "swash", "soundings"):
        if a.layer not in (name, "all"):
            continue
        data = splash(name)
        with wave.open(str(a.directory / (name + ".wav")), "wb") as out:
            out.setparams((2, 2, SR, len(data), 'NONE', 'not compressed'))
            out.writeframes(np.rint(32767. * data).astype('<i2').tobytes())
        print(name, len(data)/SR, 's, peak', np.max(np.abs(data)), flush=True)


if __name__ == "__main__":
    main()
