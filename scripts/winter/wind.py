"""Two looping beds and two occasional one-shot gusts. No samples or melody."""
from pathlib import Path
import wave

import numpy as np
from scipy.signal import butter, sosfilt

HZ = 24000


def render(dest: Path):
    rng = np.random.default_rng(52908)
    for index, (name, seconds, channels) in enumerate([
        ("alpine-breeze", 43, 2), ("pine-needle-rustle", 33, 1),
        ("pine-gust-a", 6.8, 1), ("pine-gust-b", 8.1, 1),
    ]):
        n = round(seconds * HZ)
        t = np.arange(n) / HZ

        def band(lo, hi):
            noise = rng.standard_normal(n)
            sos = butter(3, (lo, hi), btype="bandpass", fs=HZ, output="sos")
            y = sosfilt(sos, np.r_[noise[-HZ:], noise])[HZ:]
            return y / y.std()

        def drift(count):
            phi = np.linspace(0., count, n, endpoint=False)
            return np.interp(phi, np.arange(count), rng.standard_normal(count), period=count)

        # Broad, slow air current in both ears with a slightly earlier arrival
        # in one channel. Faster, decorrelated eddies fill the outer branches.
        gust = .48 + .38 * np.tanh(drift(max(6, int(.84*seconds)))*.61 + drift(5)*.48)
        wood = band(61, 216)
        result = []
        for channel in range(channels):
            eddies = .7 + .39 * np.tanh(drift(round(seconds*4.8)))
            if index == 0:
                y = (.38+.62*gust)*(.42*np.roll(wood, channel*5) + .32*band(106, 385))
                y += (.22+gust*eddies)*(.24*band(255, 1260) + .036*band(1200, 4290))
            else:
                y = (.12+gust)*(.44*band(247, 660)+.28*band(590, 1470))
                y += gust*eddies*(.21*band(1150, 3400)+.05*band(3150, 6900))
                if index > 1:
                    y *= np.sin(np.pi*(t/seconds)**(.75 if index == 2 else 1.33))**2
            result.append(y)
        signal = np.stack(result, axis=-1)
        signal /= max(5.5*signal.std(), 1.35*np.max(np.abs(signal)))
        with wave.open(str(dest / (name + ".wav")), "wb") as w:
            w.setparams((channels, 2, HZ, n, "NONE", "not compressed"))
            w.writeframes(np.rint(signal*32767).astype("<i2").tobytes())
