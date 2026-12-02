package com.example.sheet2piano;

import java.util.ArrayList;
import java.util.List;

/** Flat, playback-ready result: absolute ticks, repeats unrolled, ties merged. */
final class Score {
    static final int TICKS_PER_QUARTER = 480;

    static final class Note {
        final int pitch;
        final long start;
        long end;
        Note(int pitch, long start, long end) { this.pitch = pitch; this.start = start; this.end = end; }
    }

    static final class Tempo {
        final long tick;
        final double bpm;
        Tempo(long tick, double bpm) { this.tick = tick; this.bpm = bpm; }
    }

    final List<Note> notes = new ArrayList<>();
    final List<Tempo> tempos = new ArrayList<>();
}
