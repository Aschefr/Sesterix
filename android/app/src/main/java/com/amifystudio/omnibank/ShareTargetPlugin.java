package com.amifystudio.omnibank;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * « Partager vers Sesterix » : l'interface prend ici les images reçues par ShareActivity
 * pour les ouvrir dans « Relier un achat ».
 */
@CapacitorPlugin(name = "ShareTarget")
public class ShareTargetPlugin extends Plugin {

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (!ShareInbox.isEmpty()) notifyListeners("shared", new JSObject(), true);
    }

    /** Images reçues et pas encore prises, puis la liste est vidée. */
    @PluginMethod
    public void takeShared(PluginCall call) {
        JSArray files = new JSArray();
        for (JSObject file : ShareInbox.take()) files.put(file);
        JSObject ret = new JSObject();
        ret.put("files", files);
        call.resolve(ret);
    }
}
