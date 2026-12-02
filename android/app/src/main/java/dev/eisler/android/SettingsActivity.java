package dev.eisler.android;

import android.app.Activity;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** One field: the Eisler server's address. Reached from the offline page and the launcher icon's long-press menu. */
public final class SettingsActivity extends Activity {
    private EditText address;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int pad = dp(24);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad * 2, pad, pad);
        box.setBackgroundColor(getColor(R.color.surface_sunken));
        box.setFitsSystemWindows(true);

        TextView title = new TextView(this);
        title.setText(R.string.settings_title);
        title.setTextSize(22);
        title.setTextColor(getColor(R.color.text));

        address = new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_DONE);
        address.setHint(R.string.settings_hint);
        address.setText(Settings.serverUrl(this));
        address.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId != EditorInfo.IME_ACTION_DONE) return false;
            save();
            return true;
        });

        TextView note = new TextView(this);
        note.setText(R.string.settings_note);
        note.setTextColor(getColor(R.color.text_muted));
        note.setPadding(0, dp(8), 0, dp(16));

        Button save = new Button(this);
        save.setText(R.string.settings_save);
        save.setOnClickListener(v -> save());

        Button reset = new Button(this);
        reset.setText(R.string.settings_reset);
        reset.setOnClickListener(v -> {
            Settings.setServerUrl(this, null);
            finish();
        });

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.END);
        buttons.addView(reset);
        buttons.addView(save);

        box.addView(title);
        box.addView(address);
        box.addView(note);
        box.addView(buttons);
        setContentView(box);
    }

    private void save() {
        if (Settings.setServerUrl(this, address.getText().toString())) finish();
        else Toast.makeText(this, R.string.settings_invalid, Toast.LENGTH_LONG).show();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
