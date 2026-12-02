package com.example.sheet2piano;

import android.app.Activity;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

public class MainActivity extends Activity {
    private static final String TAG = "Sheet2Piano";
    private static final int REQUEST_OPEN = 1;

    private interface Source { InputStream open() throws Exception; }

    private TextView status;
    private Button playButton, stopButton;
    private MediaPlayer player;
    private int loadId; // a newer load makes older results stale

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);
        status = new TextView(this);
        status.setTextSize(18);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, 0, 0, pad);
        status.setText("Choose a MusicXML file (.musicxml, .xml, .mxl)");
        root.addView(status);
        addButton(root, "Open file", this::openPicker);
        addButton(root, "Sample", () -> load("Sample", () -> getAssets().open("ode_to_joy.musicxml")));
        playButton = addButton(root, "Play", this::togglePlay);
        stopButton = addButton(root, "Stop", this::stop);
        setContentView(root);
        refresh();
    }

    private Button addButton(LinearLayout root, String text, Runnable action) {
        Button b = new Button(this);
        b.setText(text);
        b.setOnClickListener(v -> action.run());
        root.addView(b, new LinearLayout.LayoutParams(-1, -2));
        return b;
    }

    private void openPicker() {
        // MusicXML has no reliable MIME type across file providers, so accept any file.
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        startActivityForResult(i, REQUEST_OPEN);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != REQUEST_OPEN || result != RESULT_OK || data == null) return;
        Uri uri = data.getData();
        load(uri.getLastPathSegment(), () -> getContentResolver().openInputStream(uri));
    }

    private void load(String name, Source source) {
        int id = ++loadId;
        releasePlayer();
        status.setText("Reading…");
        new Thread(() -> {
            try (InputStream in = source.open()) {
                Score score = MusicXmlParser.parse(in);
                File midi = new File(getCacheDir(), "score-" + id + ".mid");
                try (FileOutputStream out = new FileOutputStream(midi)) { out.write(MidiWriter.write(score)); }
                runOnUiThread(() -> { if (id == loadId && !isDestroyed()) ready(name, score, midi); });
            } catch (Exception e) {
                Log.e(TAG, "load failed", e);
                runOnUiThread(() -> { if (id == loadId) status.setText("Could not read the file: " + e.getMessage()); });
            }
        }).start();
    }

    private void ready(String name, Score score, File midi) {
        MediaPlayer p = new MediaPlayer();
        player = p;
        try {
            p.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build());
            p.setDataSource(midi.getPath());
            p.prepare();
            p.setOnCompletionListener(x -> { Log.i(TAG, "completed"); refresh(); });
            status.setText(name + "\n" + score.notes.size() + " notes, " + p.getDuration() / 1000 + " seconds");
            p.start();
            Log.i(TAG, "playing " + score.notes.size() + " notes, " + p.getDuration() + " ms");
        } catch (Exception e) {
            Log.e(TAG, "play failed", e);
            releasePlayer();
            status.setText("Could not play: " + e.getMessage());
        }
        refresh();
    }

    private void togglePlay() {
        if (player == null) return;
        if (player.isPlaying()) player.pause(); else player.start();
        refresh();
    }

    private void stop() {
        if (player == null) return;
        if (player.isPlaying()) player.pause();
        player.seekTo(0);
        refresh();
    }

    private void refresh() {
        playButton.setEnabled(player != null);
        stopButton.setEnabled(player != null);
        playButton.setText(player != null && player.isPlaying() ? "Pause" : "Play");
    }

    private void releasePlayer() {
        if (player != null) player.release();
        player = null;
        refresh();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (player != null && player.isPlaying()) player.pause();
        refresh();
    }

    @Override
    protected void onDestroy() {
        loadId++;
        releasePlayer();
        super.onDestroy();
    }
}
