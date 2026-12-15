package app.everthere;

import com.android.installreferrer.api.InstallReferrerClient;
import com.android.installreferrer.api.InstallReferrerStateListener;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Reads what Google Play recorded when the app was installed (the `referrer=` on the Play link). A daycare's emailed
 * invite carries `invite=<token>` there, so a parent who had to install first still lands on their invite. The referrer
 * holds a secret token: it is handed to the web layer and never logged here.
 */
@CapacitorPlugin(name = "InstallReferrer")
public class InstallReferrerPlugin extends Plugin {

    @PluginMethod
    public void getReferrer(final PluginCall call) {
        final InstallReferrerClient client;
        try {
            client = InstallReferrerClient.newBuilder(getContext()).build();
            client.startConnection(
                new InstallReferrerStateListener() {
                    @Override
                    public void onInstallReferrerSetupFinished(int responseCode) {
                        String referrer = null;
                        try {
                            if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
                                referrer = client.getInstallReferrer().getInstallReferrer();
                            }
                        } catch (Exception e) {
                            referrer = null;
                        } finally {
                            try {
                                client.endConnection();
                            } catch (Exception ignored) {
                                // already closed
                            }
                        }
                        resolveReferrer(call, referrer);
                    }

                    @Override
                    public void onInstallReferrerServiceDisconnected() {
                        // Nothing to do: a later launch asks again if this one never answered.
                    }
                }
            );
        } catch (Exception e) {
            resolveReferrer(call, null);
        }
    }

    private void resolveReferrer(PluginCall call, String referrer) {
        JSObject result = new JSObject();
        result.put("referrer", referrer == null ? JSObject.NULL : referrer);
        call.resolve(result);
    }
}
