import { useEffect, useRef, useState } from 'react';
import { AppState, Linking, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView } from 'react-native-webview';
import * as youtube from './youtube';

const source = { html: youtube.PAGE, baseUrl: youtube.ORIGIN };

/** Only one at a time. YouTube wants it at least 200×200 and with nothing over it. */
export function VideoPlayer({ style }: { style?: StyleProp<ViewStyle> }) {
  const view = useRef<WebView<object>>(null);
  // A new view after the system has closed the page: a reload would look for it on the internet.
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    youtube.attach(view.current);
    const listener = AppState.addEventListener('change', (state) => state === 'active' && youtube.resume());
    return () => {
      listener.remove();
      youtube.attach(null);
    };
  }, [opened]);
  return (
    <View style={style}>
      <WebView<object>
        key={opened} ref={view} source={source} style={{ backgroundColor: '#000000' }} scrollEnabled={false}
        allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false}
        onMessage={({ nativeEvent }) => youtube.receive(nativeEvent.data)}
        onContentProcessDidTerminate={() => setOpened((n) => n + 1)}
        // Links in the player lead to YouTube and would replace it.
        onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
          if (!isTopFrame || !url.startsWith('http') || url.startsWith(youtube.ORIGIN)) return true;
          Linking.openURL(url).catch(() => {});
          return false;
        }}
      />
    </View>
  );
}
