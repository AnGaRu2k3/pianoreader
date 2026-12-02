package com.example.sheet2piano;

import static org.junit.Assert.assertEquals;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.junit.Test;

public class MusicXmlTest {
    private static final String BACK = "<barline><repeat direction=\"backward\"/></barline>";

    private static byte[] xml(String body) {
        return ("<?xml version=\"1.0\"?><!DOCTYPE score-partwise PUBLIC \"-//Recordare//DTD MusicXML 3.1 Partwise//EN\""
                + " \"http://invalid.invalid/partwise.dtd\"><score-partwise><part id=\"P1\">" + body
                + "</part></score-partwise>").getBytes(StandardCharsets.UTF_8);
    }

    private static Score parse(String body) throws Exception {
        return MusicXmlParser.parse(new ByteArrayInputStream(xml(body)));
    }

    private static String measure(String s) { return "<measure>" + s + "</measure>"; }

    private static String note(String step, int octave, int duration) { return note("", step, 0, octave, duration, ""); }

    private static String note(String before, String step, int alter, int octave, int duration, String after) {
        return "<note>" + before + "<pitch><step>" + step + "</step><alter>" + alter + "</alter><octave>" + octave
                + "</octave></pitch><duration>" + duration + "</duration>" + after + "</note>";
    }

    private static String pitches(Score s) {
        StringBuilder b = new StringBuilder();
        for (Score.Note n : s.notes) b.append(n.pitch).append(' ');
        return b.toString().trim();
    }

    @Test public void pitchesChordsAndBackup() throws Exception {
        Score s = parse(measure("<attributes><divisions>2</divisions></attributes>" + note("C", 4, 2)
                + note("<chord/>", "E", 0, 4, 2, "") + note("", "F", 1, 4, 2, "")
                + "<backup><duration>4</duration></backup>" + note("A", 2, 4)));
        assertEquals("45 60 64 66", pitches(s));
        assertEquals(480, s.notes.get(3).start);
        assertEquals(960, s.notes.get(0).end);
    }

    @Test public void tieAcrossBarlineBecomesOneNote() throws Exception {
        Score s = parse(measure(note("", "C", 0, 4, 4, "<tie type=\"start\"/>"))
                + measure(note("", "C", 0, 4, 2, "<tie type=\"stop\"/>")));
        assertEquals(1, s.notes.size());
        assertEquals(6 * 480, s.notes.get(0).end);
    }

    @Test public void firstAndSecondEnding() throws Exception {
        Score s = parse(measure("<barline><repeat direction=\"forward\"/></barline>" + note("C", 4, 1))
                + measure("<barline><ending number=\"1\" type=\"start\"/></barline>" + note("D", 4, 1)
                    + "<barline><ending number=\"1\" type=\"stop\"/><repeat direction=\"backward\"/></barline>")
                + measure("<barline><ending number=\"2\" type=\"start\"/></barline>" + note("E", 4, 1)
                    + "<barline><ending number=\"2\" type=\"discontinue\"/></barline>")
                + measure(note("F", 4, 1)));
        assertEquals("60 62 60 64 65", pitches(s));
    }

    @Test public void plainRepeatsInSequence() throws Exception {
        assertEquals("60 60 62 62 64", pitches(parse(measure(note("C", 4, 1) + BACK)
                + measure(note("D", 4, 1) + BACK) + measure(note("E", 4, 1)))));
    }

    @Test public void readsCompressedMxl() throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
            zip.putNextEntry(new ZipEntry("META-INF/container.xml"));
            zip.write("<container/>".getBytes(StandardCharsets.UTF_8));
            zip.putNextEntry(new ZipEntry("score.xml"));
            zip.write(xml(measure(note("C", 4, 1))));
        }
        assertEquals("60", pitches(MusicXmlParser.parse(new ByteArrayInputStream(bytes.toByteArray()))));
    }

    @Test public void sampleScoreAndMidiHeader() throws Exception {
        Score s;
        try (FileInputStream in = new FileInputStream("src/main/assets/ode_to_joy.musicxml")) { s = MusicXmlParser.parse(in); }
        assertEquals(38, s.notes.size());
        ByteBuffer midi = ByteBuffer.wrap(MidiWriter.write(s));
        assertEquals(0x4D546864, midi.getInt(0));          // MThd
        assertEquals(480, midi.getShort(12));              // ticks per quarter
        assertEquals(midi.capacity() - 22, midi.getInt(18)); // track length
    }
}
