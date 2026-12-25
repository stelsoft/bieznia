# Bieżnia

Aplikacja iOS (Expo, React Native) do bieżni Thunder RACE-BLUE i innych bieżni z Bluetooth FTMS.

- Odczyt prędkości, dystansu, czasu i kalorii z bieżni, zapis treningów w telefonie.
- Sterowanie: start, pauza, stop, prędkość. Pauza do 30 minut nie kończy treningu.
- AUTO: co 15 s dobiera prędkość tak, aby utrzymać tętno docelowe z opaski. Nie przekracza ustawionego limitu.

AUTO wyłącza się po zmianie prędkości ręcznie lub pilotem, po 30 s bez tętna, po pauzie lub zatrzymaniu taśmy i po utracie połączenia z bieżnią. Taśma zachowuje wtedy ostatnią prędkość. Aplikacja nie zastępuje klucza bezpieczeństwa.

Opaska musi udostępniać tętno przez standardową usługę Bluetooth Heart Rate (`180D`).

## Instalacja na iPhonie

Expo Go nie wystarczy, bo aplikacja używa natywnego modułu Bluetooth.

- Mac z Xcode: `npm install`, potem `npx expo run:ios --device --configuration Release`
- Bez Maca, z płatnym kontem Apple Developer: `npx eas-cli@latest build -p ios --profile preview`

## Testy

`npm test` i `npm run typecheck`

## Kod

- `src/ftms.ts`: pakiety Bluetooth
- `src/training.ts`: regulator prędkości i liczenie treningu
- `src/store.ts`: połączenia, polecenia, stan
- `src/storage.ts`: ustawienia i treningi na dysku
- `App.tsx`: interfejs
