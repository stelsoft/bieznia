import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
  environment: __DEV__ ? 'development' : 'production',
  sendDefaultPii: false,
  // One user and few traces, so there is nothing to sample away.
  tracesSampleRate: 1,
  // Without navigation there is no first transaction to carry the app start time.
  _experiments: { enableStandaloneAppStartTracing: true },
  enableLogs: true,
  // Touch breadcrumbs carry the accessibility label of the tile, for example "Tętno: 130".
  beforeBreadcrumb: (crumb) => (crumb.category === 'touch' ? null : crumb),
});
