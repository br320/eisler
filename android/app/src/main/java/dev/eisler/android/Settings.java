package dev.eisler.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

/** The server address, kept in the app's preferences. */
final class Settings {
    private static final String FILE = "eisler";
    private static final String SERVER_URL = "server_url";

    private Settings() {}

    static String serverUrl(Context context) {
        String saved = prefs(context).getString(SERVER_URL, null);
        return saved == null ? context.getString(R.string.default_server) : saved;
    }

    /** Saves `url` (normalised to end in `/`); `null` goes back to the default. Returns false for a non-HTTP address. */
    static boolean setServerUrl(Context context, String url) {
        if (url == null) {
            prefs(context).edit().remove(SERVER_URL).apply();
            return true;
        }
        String normalised = normalise(url);
        if (normalised == null) return false;
        prefs(context).edit().putString(SERVER_URL, normalised).apply();
        return true;
    }

    /** `myhost:8081` → `http://myhost:8081/`; null when it is not an http(s) URL with a host. */
    static String normalise(String raw) {
        String url = raw.trim();
        if (!url.contains("://")) url = "http://" + url;
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return null;
        if (uri.getHost() == null || uri.getHost().isEmpty()) return null;
        return url.endsWith("/") ? url : url + "/";
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }
}
