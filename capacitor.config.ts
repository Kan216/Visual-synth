import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.visualsynth.mobile',
  appName: 'Visual Synth',
  webDir: 'dist',
  backgroundColor: '#05060f',
  ios: { contentInset: 'never', scrollEnabled: false },
};

export default config;
