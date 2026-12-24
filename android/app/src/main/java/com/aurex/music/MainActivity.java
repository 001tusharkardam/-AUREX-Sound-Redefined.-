package com.aurex.music;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AurexAudioPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
