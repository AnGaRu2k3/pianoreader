package com.example.sheet2piano;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/** Writes a single-track MIDI file using the General MIDI acoustic grand piano. */
final class MidiWriter {
    private static final int VELOCITY = 80;

    private static final class Event {
        final long tick;
        final int order; // at the same tick: tempo/program, then note-off, then note-on
        final byte[] data;
        Event(long tick, int order, int... bytes) {
            this.tick = tick;
            this.order = order;
            data = new byte[bytes.length];
            for (int i = 0; i < bytes.length; i++) data[i] = (byte) bytes[i];
        }
    }

    static byte[] write(Score score) throws IOException {
        List<Event> events = new ArrayList<>();
        for (Score.Tempo t : score.tempos) {
            int us = (int) Math.min(0xFFFFFF, Math.round(60_000_000 / t.bpm));
            events.add(new Event(t.tick, 0, 0xFF, 0x51, 3, us >> 16, us >> 8, us));
        }
        events.add(new Event(0, 0, 0xC0, 0));
        for (Score.Note n : score.notes) {
            events.add(new Event(n.end, 1, 0x80, n.pitch, 0));
            events.add(new Event(n.start, 2, 0x90, n.pitch, VELOCITY));
        }
        Collections.sort(events, Comparator.comparingLong((Event e) -> e.tick).thenComparingInt(e -> e.order));

        ByteArrayOutputStream track = new ByteArrayOutputStream();
        long now = 0;
        for (Event e : events) {
            writeVarLen(track, e.tick - now);
            track.write(e.data);
            now = e.tick;
        }
        track.write(new byte[] {0, (byte) 0xFF, 0x2F, 0});

        ByteArrayOutputStream file = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(file);
        out.writeBytes("MThd");
        out.writeInt(6);
        out.writeShort(0);
        out.writeShort(1);
        out.writeShort(Score.TICKS_PER_QUARTER);
        out.writeBytes("MTrk");
        out.writeInt(track.size());
        track.writeTo(out);
        return file.toByteArray();
    }

    private static void writeVarLen(ByteArrayOutputStream out, long value) {
        for (int shift = 21; shift > 0; shift -= 7)
            if (value >> shift != 0) out.write((int) (value >> shift & 0x7F | 0x80));
        out.write((int) (value & 0x7F));
    }
}
