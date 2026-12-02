package com.example.sheet2piano;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;

import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.xml.sax.InputSource;

/** Reads score-partwise MusicXML, plain (.musicxml/.xml) or compressed (.mxl). */
final class MusicXmlParser {
    private static final int MAX_BYTES = 50 * 1024 * 1024;

    private static final class RawNote {
        int pitch;
        double start, duration;
        boolean tieStart, tieStop;
    }

    /** One measure; positions are in quarter notes from the measure start. */
    private static final class Measure {
        double length;
        boolean repeatStart, repeatEnd;
        int repeatTimes = 2;
        String ending = ""; // e.g. "1" or "1,2"; set on every measure under the bracket
        final List<List<RawNote>> parts = new ArrayList<>();
        final List<double[]> tempos = new ArrayList<>(); // {position, bpm}
    }

    static Score parse(InputStream in) throws Exception {
        byte[] data = readAll(in);
        if (data.length > 1 && data[0] == 'P' && data[1] == 'K') data = unzip(data);
        DocumentBuilder builder = DocumentBuilderFactory.newInstance().newDocumentBuilder();
        // MusicXML files name an online DTD; never fetch it.
        builder.setEntityResolver((publicId, systemId) -> new InputSource(new StringReader("")));
        Element root = builder.parse(new ByteArrayInputStream(data)).getDocumentElement();
        if (!root.getTagName().equals("score-partwise"))
            throw new IOException("Không phải MusicXML score-partwise: <" + root.getTagName() + ">");
        List<Measure> measures = new ArrayList<>();
        int partIndex = 0;
        for (Element part : children(root, "part")) readPart(part, partIndex++, measures);
        Score score = flatten(measures, partIndex);
        if (score.notes.isEmpty()) throw new IOException("Không tìm thấy nốt nhạc nào");
        return score;
    }

    private static void readPart(Element part, int partIndex, List<Measure> measures) {
        double divisions = 1;
        int transpose = 0;
        int index = 0;
        String ending = "";
        for (Element measureEl : children(part, "measure")) {
            if (index == measures.size()) measures.add(new Measure());
            Measure m = measures.get(index++);
            while (m.parts.size() <= partIndex) m.parts.add(new ArrayList<>());
            List<RawNote> notes = m.parts.get(partIndex);
            double pos = 0, chordStart = 0;
            boolean closeEnding = false;
            for (Element e : children(measureEl, null)) {
                double duration = number(e, "duration", 0) / divisions;
                switch (e.getTagName()) {
                    case "attributes":
                        divisions = Math.max(1, number(e, "divisions", divisions));
                        Element t = child(e, "transpose");
                        if (t != null) transpose = (int) (number(t, "chromatic", 0) + 12 * number(t, "octave-change", 0));
                        break;
                    case "backup": pos = Math.max(0, pos - duration); break;
                    case "forward": pos += duration; break;
                    case "note": {
                        if (child(e, "grace") != null || child(e, "cue") != null) break;
                        double start;
                        if (child(e, "chord") != null) start = chordStart;
                        else { start = chordStart = pos; pos += duration; }
                        Element pitch = child(e, "pitch");
                        if (pitch != null && duration > 0) {
                            RawNote n = new RawNote();
                            n.pitch = midiPitch(pitch) + transpose;
                            n.start = start;
                            n.duration = duration;
                            for (Element tie : children(e, "tie")) {
                                if (tie.getAttribute("type").equals("start")) n.tieStart = true;
                                else n.tieStop = true;
                            }
                            if (n.pitch >= 0 && n.pitch <= 127) notes.add(n);
                        }
                        break;
                    }
                    case "direction": case "sound": {
                        double bpm = tempo(e);
                        if (bpm > 0) m.tempos.add(new double[] {pos, bpm});
                        break;
                    }
                    case "barline": {
                        if (partIndex > 0) break; // repeats are score-wide; read them once
                        Element repeat = child(e, "repeat");
                        if (repeat != null) {
                            if (repeat.getAttribute("direction").equals("forward")) m.repeatStart = true;
                            else {
                                m.repeatEnd = true;
                                String times = repeat.getAttribute("times");
                                if (times.matches("[2-9]")) m.repeatTimes = Integer.parseInt(times);
                            }
                        }
                        Element end = child(e, "ending");
                        if (end != null) {
                            if (end.getAttribute("type").equals("start")) ending = end.getAttribute("number");
                            else closeEnding = true;
                        }
                        break;
                    }
                    default: break;
                }
                m.length = Math.max(m.length, pos);
            }
            if (partIndex == 0) m.ending = ending;
            if (closeEnding) ending = "";
        }
    }

    /** Expands repeats and first/second endings. D.C./D.S./Coda jumps are not followed. */
    private static List<Measure> playOrder(List<Measure> measures) {
        List<Measure> order = new ArrayList<>();
        int sectionStart = 0, pass = 1;
        for (int i = 0; i < measures.size(); ) {
            Measure m = measures.get(i);
            if (m.repeatStart && i != sectionStart) { sectionStart = i; pass = 1; }
            if (!m.ending.isEmpty() && !allowsPass(m.ending, pass)) { i++; continue; }
            order.add(m);
            boolean endingFollows = i + 1 < measures.size() && !measures.get(i + 1).ending.isEmpty();
            if (m.repeatEnd && pass < m.repeatTimes) { pass++; i = sectionStart; continue; }
            // Keep the pass number while a later ending still belongs to this section.
            if ((m.repeatEnd || !m.ending.isEmpty()) && !endingFollows) { sectionStart = i + 1; pass = 1; }
            i++;
        }
        return order;
    }

    private static boolean allowsPass(String ending, int pass) {
        for (String s : ending.split("[,\\s]+")) if (s.equals(String.valueOf(pass))) return true;
        return false;
    }

    private static Score flatten(List<Measure> measures, int partCount) {
        Score score = new Score();
        List<Map<Integer, Score.Note>> tied = new ArrayList<>();
        for (int i = 0; i < partCount; i++) tied.add(new HashMap<>());
        double base = 0;
        for (Measure m : playOrder(measures)) {
            for (double[] t : m.tempos) score.tempos.add(new Score.Tempo(ticks(base + t[0]), t[1]));
            for (int p = 0; p < m.parts.size(); p++) {
                List<RawNote> notes = new ArrayList<>(m.parts.get(p));
                Collections.sort(notes, Comparator.comparingDouble((RawNote n) -> n.start));
                Map<Integer, Score.Note> open = tied.get(p);
                for (RawNote raw : notes) {
                    long start = ticks(base + raw.start), end = ticks(base + raw.start + raw.duration);
                    Score.Note note = raw.tieStop ? open.remove(raw.pitch) : null;
                    if (note != null && Math.abs(note.end - start) <= 1) note.end = end;
                    else score.notes.add(note = new Score.Note(raw.pitch, start, end));
                    if (raw.tieStart) open.put(raw.pitch, note);
                }
            }
            base += m.length;
        }
        resolveOverlaps(score.notes);
        Collections.sort(score.tempos, Comparator.comparingLong((Score.Tempo t) -> t.tick));
        return score;
    }

    /** A piano key cannot sound twice at once: unisons merge and re-strikes cut the old note. */
    private static void resolveOverlaps(List<Score.Note> notes) {
        Collections.sort(notes, Comparator.comparingLong((Score.Note n) -> n.start).thenComparingInt(n -> n.pitch));
        Map<Integer, Score.Note> last = new HashMap<>();
        List<Score.Note> kept = new ArrayList<>();
        for (Score.Note n : notes) {
            Score.Note prev = last.get(n.pitch);
            if (prev != null && prev.start == n.start) { prev.end = Math.max(prev.end, n.end); continue; }
            if (prev != null && prev.end > n.start) prev.end = n.start;
            last.put(n.pitch, n);
            kept.add(n);
        }
        notes.clear();
        notes.addAll(kept);
    }

    private static long ticks(double quarters) { return Math.round(quarters * Score.TICKS_PER_QUARTER); }

    private static int midiPitch(Element pitch) {
        int step = "C D EF G A B".indexOf(text(pitch, "step"));
        return (int) (12 * (number(pitch, "octave", 4) + 1) + step + Math.round(number(pitch, "alter", 0)));
    }

    private static double tempo(Element e) {
        Element sound = e.getTagName().equals("sound") ? e : child(e, "sound");
        if (sound != null && !sound.getAttribute("tempo").isEmpty()) return toDouble(sound.getAttribute("tempo"), 0);
        for (Element type : children(e, "direction-type")) {
            Element metronome = child(type, "metronome");
            if (metronome == null) continue;
            double quarters;
            switch (text(metronome, "beat-unit")) {
                case "whole": quarters = 4; break;
                case "half": quarters = 2; break;
                case "eighth": quarters = 0.5; break;
                case "16th": quarters = 0.25; break;
                default: quarters = 1;
            }
            if (child(metronome, "beat-unit-dot") != null) quarters *= 1.5;
            return number(metronome, "per-minute", 0) * quarters;
        }
        return 0;
    }

    private static List<Element> children(Element parent, String name) {
        List<Element> out = new ArrayList<>();
        for (Node n = parent.getFirstChild(); n != null; n = n.getNextSibling())
            if (n instanceof Element && (name == null || ((Element) n).getTagName().equals(name))) out.add((Element) n);
        return out;
    }

    private static Element child(Element parent, String name) {
        List<Element> found = children(parent, name);
        return found.isEmpty() ? null : found.get(0);
    }

    private static String text(Element parent, String name) {
        Element c = child(parent, name);
        return c == null ? "" : c.getTextContent().trim();
    }

    private static double number(Element parent, String name, double fallback) {
        return toDouble(text(parent, name), fallback);
    }

    private static double toDouble(String s, double fallback) {
        try { return Double.parseDouble(s); } catch (NumberFormatException e) { return fallback; }
    }

    private static byte[] unzip(byte[] data) throws IOException {
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(data))) {
            for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
                String name = e.getName();
                if (!name.startsWith("META-INF/") && (name.endsWith(".xml") || name.endsWith(".musicxml"))) return readAll(zip);
            }
        }
        throw new IOException("File .mxl không chứa MusicXML");
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) > 0; ) {
            out.write(buf, 0, n);
            if (out.size() > MAX_BYTES) throw new IOException("File quá lớn");
        }
        return out.toByteArray();
    }
}
