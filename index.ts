import './src/sentry'; // first, to catch errors thrown while the other modules load

import { wrap } from '@sentry/react-native';
import { registerRootComponent } from 'expo';

import App from './App';

// Repeated taps on the - and + tiles are normal use, not rage taps.
registerRootComponent(wrap(App, { touchEventBoundaryProps: { enableRageTapDetection: false } }));
