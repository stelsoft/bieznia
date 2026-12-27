/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'widget',
  name: 'workout',
  displayName: 'Bieżnia',
  // It must start with the identifier of the app, or it cannot be signed again during installation.
  bundleIdentifier: '.workout',
  deploymentTarget: '16.4',
  frameworks: ['SwiftUI', 'WidgetKit', 'ActivityKit'],
};
