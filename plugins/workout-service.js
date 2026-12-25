const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

// Android 14 and later require the service of react-native-background-actions to declare its type.
module.exports = (config) => withAndroidManifest(config, (c) => {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
  const name = 'com.asterinet.react.bgactions.RNBackgroundActionsTask';
  app.service = (app.service ?? []).filter((s) => s.$['android:name'] !== name);
  app.service.push({ $: { 'android:name': name, 'android:foregroundServiceType': 'connectedDevice' } });
  return c;
});
