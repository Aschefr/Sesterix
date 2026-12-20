package com.amifystudio.omnibank;

import android.content.ContentResolver;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/** Images partagées vers Sesterix, en attente que l'interface les prenne. */
final class ShareInbox {
    private static final int MAX_FILES = 4;
    private static final int MAX_BYTES = 10 * 1024 * 1024;
    private static final List<JSObject> files = new ArrayList<>();

    private ShareInbox() {}

    /** Un nouveau partage remplace celui qui n'aurait pas encore été lu. */
    static synchronized void replace(ContentResolver resolver, List<Uri> uris) {
        files.clear();
        for (Uri uri : uris) {
            if (files.size() >= MAX_FILES) break;
            String type = resolver.getType(uri);
            if (type == null || !type.startsWith("image/")) { Log.w("ShareInbox", "ignored type " + type); continue; }
            byte[] data = read(resolver, uri);
            if (data == null) { Log.w("ShareInbox", "unreadable image"); continue; }
            JSObject file = new JSObject();
            file.put("type", type);
            file.put("name", "partage-" + (files.size() + 1));
            file.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
            files.add(file);
        }
    }

    static synchronized boolean isEmpty() {
        return files.isEmpty();
    }

    static synchronized List<JSObject> take() {
        List<JSObject> taken = new ArrayList<>(files);
        files.clear();
        return taken;
    }

    private static byte[] read(ContentResolver resolver, Uri uri) {
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            int n;
            while ((n = in.read(buffer)) > 0) {
                out.write(buffer, 0, n);
                if (out.size() > MAX_BYTES) return null;
            }
            return out.toByteArray();
        } catch (Exception e) {
            Log.w("ShareInbox", "read failed: " + e);
            return null;
        }
    }
}
