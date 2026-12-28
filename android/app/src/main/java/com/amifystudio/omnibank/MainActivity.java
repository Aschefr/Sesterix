package com.amifystudio.omnibank;

import android.os.Bundle;
import android.os.Environment;

import com.getcapacitor.BridgeActivity;

import java.io.File;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BackgroundDataPlugin.class);
        registerPlugin(ShareTargetPlugin.class);
        registerPlugin(ReportMailPlugin.class);
        super.onCreate(savedInstanceState);
        deleteOldPhotos();
    }

    /** Capacitor laisse sur l'appareil chaque photo prise pour une lecture ; une fois envoyée, elle ne sert plus. */
    private void deleteOldPhotos() {
        File folder = getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        File[] photos = folder == null ? null : folder.listFiles((dir, name) -> name.startsWith("JPEG_") && name.endsWith(".jpg"));
        if (photos == null) return;
        // Une photo récente peut encore être en cours de lecture (application relancée par le système)
        long limit = System.currentTimeMillis() - 10 * 60 * 1000;
        for (File photo : photos) {
            if (photo.lastModified() < limit) photo.delete();
        }
    }
}
