package com.amifystudio.omnibank;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Parcelable;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;

/** Rapport d'incident : ouvre la messagerie du téléphone avec le message prêt et le rapport joint. Rien ne part d'ici. */
@CapacitorPlugin(name = "ReportMail")
public class ReportMailPlugin extends Plugin {

    @PluginMethod
    public void compose(PluginCall call) {
        Uri report;
        try {
            // Un seul rapport attend dans le cache : le précédent est effacé
            File dir = new File(getContext().getCacheDir(), "rapport");
            File[] old = dir.listFiles();
            if (old != null) for (File file : old) file.delete();
            dir.mkdirs();
            File out = new File(dir, new File(call.getString("fileName", "rapport.txt")).getName());
            try (FileOutputStream stream = new FileOutputStream(out)) {
                stream.write(call.getString("report", "").getBytes(StandardCharsets.UTF_8));
            }
            report = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
        } catch (IOException | IllegalArgumentException e) {
            call.reject("file", e);
            return;
        }

        Intent send = new Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_EMAIL, new String[] { call.getString("to", "") })
            .putExtra(Intent.EXTRA_SUBJECT, call.getString("subject", ""))
            .putExtra(Intent.EXTRA_TEXT, call.getString("body", ""))
            .putExtra(Intent.EXTRA_STREAM, report)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri(null, report));

        // Les messageries seulement : la feuille de partage proposerait aussi les SMS, les fichiers...
        PackageManager packages = getContext().getPackageManager();
        ArrayList<Intent> mailApps = new ArrayList<>();
        HashSet<String> seen = new HashSet<>();
        for (ResolveInfo app : packages.queryIntentActivities(new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:")), 0)) {
            Intent aimed = new Intent(send).setPackage(app.activityInfo.packageName);
            // Gmail reçoit aussi pour ses discussions : on vise l'écran qui écrit un mail, quand il accepte une pièce jointe
            for (ResolveInfo screen : packages.queryIntentActivities(aimed, 0)) {
                if (screen.activityInfo.name.equals(app.activityInfo.name)) aimed.setClassName(app.activityInfo.packageName, app.activityInfo.name);
            }
            if (seen.add(app.activityInfo.packageName) && aimed.resolveActivity(packages) != null) mailApps.add(aimed);
        }
        JSObject result = new JSObject().put("how", mailApps.isEmpty() ? "share" : "mail");
        try {
            if (mailApps.size() == 1) {
                getActivity().startActivity(mailApps.get(0));
            } else {
                Intent chooser = Intent.createChooser(mailApps.isEmpty() ? send : mailApps.remove(0), null);
                if (!mailApps.isEmpty()) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, mailApps.toArray(new Parcelable[0]));
                getActivity().startActivity(chooser);
            }
        } catch (ActivityNotFoundException nothing) {
            call.reject("no_app");
            return;
        }
        call.resolve(result);
    }
}
