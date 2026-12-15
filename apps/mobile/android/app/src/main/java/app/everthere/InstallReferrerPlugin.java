package app.everthere;

import com.android.installreferrer.api.InstallReferrerClient;
import com.android.installreferrer.api.InstallReferrerStateListener;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Reads what Google Play recorded when the app was installed (the `referrer=` on the Play link). A daycare's emailed
 * invite carries `invite=<token>` there, so a parent who had to install first still lands on their invite. The referrer
 * holds a secret token: it is handed to the web layer and never logged here.
 *
 * Resolves `{ referrer }` when Play answered, and `{ referrer: null }` only when this device's Play can't give a referrer
 * (FEATURE_NOT_SUPPORTED). Any other trouble rejects, so the web layer tries again on the next launch instead of
 * deciding there was no invite.
 */
@CapacitorPlugin(name = "InstallReferrer")
public class InstallReferrerPlugin extends Plugin {

    @PluginMethod
    public void getReferrer(final PluginCall call) {
        final AtomicBoolean settled = new AtomicBoolean(false);
        InstallReferrerClient started = null;
        try {
            started = InstallReferrerClient.newBuilder(getContext()).build();
            final InstallReferrerClient client = started;
            client.startConnection(
                new InstallReferrerStateListener() {
                    @Override
                    public void onInstallReferrerSetupFinished(int responseCode) {
                        try {
                            if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
                                String referrer = client.getInstallReferrer().getInstallReferrer();
                                settle(call, settled, referrer, false);
                            } else if (responseCode == InstallReferrerClient.InstallReferrerResponse.FEATURE_NOT_SUPPORTED) {
                                settle(call, settled, null, false);
                            } else {
                                // SERVICE_UNAVAILABLE, DEVELOPER_ERROR, SERVICE_DISCONNECTED or a newer code
                                settle(call, settled, null, true);
                            }
                        } catch (Exception e) {
                            settle(call, settled, null, true);
                        } finally {
                            end(client);
                        }
                    }

                    @Override
                    public void onInstallReferrerServiceDisconnected() {
                        settle(call, settled, null, true);
                        end(client);
                    }
                }
            );
        } catch (Exception e) {
            settle(call, settled, null, true);
            end(started);
        }
    }

    /** Answers the call once, whichever callback gets there first. */
    private void settle(PluginCall call, AtomicBoolean settled, String referrer, boolean fail) {
        if (!settled.compareAndSet(false, true)) return;
        if (fail) {
            call.reject("The install referrer isn't available right now");
            return;
        }
        JSObject result = new JSObject();
        result.put("referrer", referrer == null ? JSObject.NULL : referrer);
        call.resolve(result);
    }

    private void end(InstallReferrerClient client) {
        if (client == null) return;
        try {
            client.endConnection();
        } catch (Exception ignored) {
            // already closed
        }
    }
}
