package io.github.parallax07.decopanel;

import android.content.Context;
import android.util.AttributeSet;
import android.widget.LinearLayout;

/**
 * A column that stops growing at a readable width. Done in measure because rotation does not
 * reload resources (the activity handles it itself).
 */
public final class NarrowColumn extends LinearLayout {
    public NarrowColumn(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    protected void onMeasure(int widthSpec, int heightSpec) {
        int max = getResources().getDimensionPixelSize(R.dimen.column_max_width);
        if (MeasureSpec.getSize(widthSpec) > max) {
            widthSpec = MeasureSpec.makeMeasureSpec(max, MeasureSpec.EXACTLY);
        }
        super.onMeasure(widthSpec, heightSpec);
    }
}
