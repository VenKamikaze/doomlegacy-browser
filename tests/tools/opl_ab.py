#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Compare the music Doom Legacy renders (-testmusic) with what Chocolate Doom's own OPL player sends to
its sound device (brief M1; tests/opl-ab.sh runs both).

    opl_ab.py CHOCOLATE.raw OURS.raw [--rate 44100] [--seconds 20] [--expect fail]

Both are raw signed 16-bit little-endian stereo at --rate. Chocolate Doom's file starts a little before its
song does and its tempo clock differs from ours by about 100 parts per million (it counts the time of each
stretch it renders in whole microseconds, so the loss depends on where the sound card's buffers fall), and its
low-frequency oscillators (tremolo, vibrato) run from the chip's reset, a moment before the song starts. So the files are
not equal sample for sample; they are compared by

  - the correlation of the two waveforms in windows of half a second, each window at its own best alignment
    (within 40 samples of the previous window's): the mean and the lowest;
  - the correlation of the two average spectra (100 Hz to 8 kHz, log magnitude, minus the mean);
  - the ratio of the loudness (RMS) of the two;
  - the correlation of the two loudness envelopes (50 ms).

Prints one line of numbers and exits 0 if they pass: window correlation mean >= 0.90 and lowest >= 0.70,
spectrum >= 0.985, loudness ratio between 0.9 and 1.1, envelope >= 0.95. With --expect fail it exits 0 only if they do NOT pass
(the proof that the test can fail: it is run on two different songs).
"""
import argparse
import sys

import numpy as np


def load(path, rate, seconds):
    a = np.fromfile(path, dtype='<i2').reshape(-1, 2).astype(np.float64)
    return a.mean(axis=1) / 32768.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('chocolate')
    ap.add_argument('ours')
    ap.add_argument('--rate', type=int, default=44100)
    ap.add_argument('--seconds', type=int, default=20)
    ap.add_argument('--expect', choices=['pass', 'fail'], default='pass')
    o = ap.parse_args()
    rate = o.rate
    c = load(o.chocolate, rate, o.seconds)
    m = load(o.ours, rate, o.seconds)
    # Where the song starts in each file: the first sound. The best alignment is within 6,000 samples of the
    # difference (a wider search finds the song's own repeats).
    # (above 2% of each file's peak: Chocolate Doom's file has a faint click from the chip's start before the song)
    nzc = np.nonzero(np.abs(c) > 0.02 * np.abs(c).max())[0]
    nzm = np.nonzero(np.abs(m) > 0.02 * np.abs(m).max())[0]
    if len(nzc) == 0 or len(nzm) == 0:
        print('a file is silence')
        return 1
    centre = int(nzc[0] - nzm[0])
    n = 1 << 21
    pat = m[: 5 * rate]
    lo_lag = max(centre - 6000, 0)
    seg = c[lo_lag: lo_lag + 5 * rate + 12000]
    r = np.fft.irfft(np.fft.rfft(seg, n) * np.conj(np.fft.rfft(pat, n)), n)[:12000]
    lag0 = lo_lag + int(np.argmax(r))
    win = rate // 2
    cors = []
    lag = lag0
    for s in range(0, min(len(m), len(c) - lag0 - 8000) - win, win):
        best = (-2, lag)
        a = m[s:s + win]
        for L in range(lag - 40, lag + 41):
            b = c[s + L:s + L + win]
            if len(b) < win:
                continue
            den = np.sqrt((a @ a) * (b @ b)) + 1e-12
            v = (a @ b) / den
            if v > best[0]:
                best = (v, L)
        lag = best[1]
        cors.append(best[0])
        if s // win >= 2 * o.seconds - 2:
            break
    cors = np.array(cors)
    # spectra
    N = 4096
    hann = np.hanning(N)
    lo, hi = int(np.ceil(100 * N / rate)), int(8000 * N / rate)

    def spec(x):
        acc = 0
        k = 0
        for s in range(0, len(x) - N, N // 2):
            acc = acc + np.abs(np.fft.rfft(x[s:s + N] * hann)) ** 2
            k += 1
        v = np.log(1 + 1e6 * acc[lo:hi + 1] / k)
        v = v - v.mean()
        return v / np.linalg.norm(v)

    L = min(len(m), len(c) - lag0 - 8000, o.seconds * rate)
    cc = c[lag0:lag0 + L]
    mm = m[:L]
    spec_corr = float(spec(cc) @ spec(mm))
    ratio = float(np.sqrt((cc ** 2).mean() / (mm ** 2).mean()))
    h = rate // 20
    ec = np.sqrt((cc[: L // h * h].reshape(-1, h) ** 2).mean(axis=1))
    em = np.sqrt((mm[: L // h * h].reshape(-1, h) ** 2).mean(axis=1))
    env = float(np.corrcoef(ec, em)[0, 1])
    ok = cors.mean() >= 0.90 and cors.min() >= 0.70 and spec_corr >= 0.985 and 0.9 <= ratio <= 1.1 and env >= 0.95
    print('window correlation mean %.4f lowest %.4f (%d windows of 0.5 s, first lag %d samples), spectrum %.4f, loudness ratio %.3f, envelope %.4f -> %s'
          % (cors.mean(), cors.min(), len(cors), lag0, spec_corr, ratio, env, 'MATCH' if ok else 'NO MATCH'))
    return 0 if ok == (o.expect == 'pass') else 1


if __name__ == '__main__':
    sys.exit(main())
