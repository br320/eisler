package dev.eisler.android;

import android.content.Context;
import android.content.res.ColorStateList;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.FrameLayout;
import android.widget.ProgressBar;

/**
 * Pull down to refresh, without AndroidX (which would multiply the APK's size). The page says, on each touch start,
 * whether the touched content is scrolled to the top ({@link #setContentAtTop}); only then does a downward drag
 * become a pull. Past the threshold, release refreshes; the spinner stays until {@link #setRefreshing}(false).
 */
final class PullToRefreshLayout extends FrameLayout {
    private static final float THRESHOLD_DP = 64;
    private static final float MAX_PULL_DP = 120;
    /** Drag distance per pixel of indicator travel: a pull feels heavy, as on SwipeRefreshLayout. */
    private static final float RESISTANCE = 0.5f;

    private final Runnable onRefresh;
    private final ProgressBar spinner;
    private final int touchSlop;
    private final float threshold;
    private final float maxPull;

    private volatile boolean contentAtTop;
    private boolean pulling;
    private boolean refreshing;
    private float downX;
    private float downY;

    PullToRefreshLayout(Context context, View content, Runnable onRefresh) {
        super(context);
        this.onRefresh = onRefresh;
        float density = getResources().getDisplayMetrics().density;
        touchSlop = ViewConfiguration.get(context).getScaledTouchSlop();
        threshold = THRESHOLD_DP * density;
        maxPull = MAX_PULL_DP * density;

        addView(content, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        spinner = new ProgressBar(context);
        spinner.setIndeterminateTintList(ColorStateList.valueOf(context.getColor(R.color.accent)));
        int size = Math.round(36 * density);
        LayoutParams params = new LayoutParams(size, size, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        params.topMargin = Math.round(8 * density);
        addView(spinner, params);
        spinner.setVisibility(GONE);
    }

    void setContentAtTop(boolean atTop) {
        contentAtTop = atTop;
    }

    void setRefreshing(boolean on) {
        refreshing = on;
        if (!on) hideSpinner();
    }

    @Override
    public boolean onInterceptTouchEvent(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                // Until the page answers for this touch, assume it is not at the top: a stale "yes" must not win.
                contentAtTop = false;
                pulling = false;
                downX = event.getX();
                downY = event.getY();
                return false;
            case MotionEvent.ACTION_MOVE:
                if (refreshing || !contentAtTop || event.getPointerCount() > 1) return false;
                float dy = event.getY() - downY;
                float dx = Math.abs(event.getX() - downX);
                if (dy > touchSlop && dy > dx * 2) {
                    pulling = true;
                    downY = event.getY();
                    spinner.setVisibility(VISIBLE);
                    spinner.setAlpha(0f);
                    spinner.setTranslationY(0f);
                }
                return pulling;
            default:
                return false;
        }
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        if (!pulling) return false;
        float travel = Math.min(Math.max(0f, (event.getY() - downY) * RESISTANCE), maxPull);
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_MOVE:
                spinner.setTranslationY(travel);
                spinner.setAlpha(Math.min(1f, travel / threshold));
                spinner.setRotation(travel * 2);
                return true;
            case MotionEvent.ACTION_UP:
                pulling = false;
                if (travel >= threshold) startRefresh();
                else hideSpinner();
                return true;
            case MotionEvent.ACTION_CANCEL:
                pulling = false;
                hideSpinner();
                return true;
            default:
                return true;
        }
    }

    private void startRefresh() {
        refreshing = true;
        spinner.setAlpha(1f);
        spinner.animate().translationY(threshold / 2).setDuration(150).start();
        onRefresh.run();
    }

    private void hideSpinner() {
        spinner.animate().alpha(0f).translationY(0f).setDuration(150).withEndAction(() -> {
            if (!refreshing) spinner.setVisibility(GONE);
        }).start();
    }
}
