# Bieżnia

Aplikacja na iOS i Androida (Expo, React Native) do bieżni Thunder RACE-BLUE i innych bieżni z Bluetooth FTMS lub FitShow.

| Trening | AUTO | Ustawienia |
|---|---|---|
| <img src="docs/predkosci.png" width="240" alt="Kafle 3, 4, 5 i 6 km/h, wybrane 5"> | <img src="docs/auto.png" width="240" alt="Tryb AUTO utrzymuje tętno 120"> | <img src="docs/ustawienia.png" width="240" alt="Cel tętna, limit AUTO i ulubione prędkości"> |

| Pauza | Brak tętna | Cel |
|---|---|---|
| <img src="docs/pauza.png" width="240" alt="Trening wstrzymany, przycisk Wznów"> | <img src="docs/brak-tetna.png" width="240" alt="Pasek stanu pokazuje brak tętna, AUTO niedostępne"> | <img src="docs/cel.png" width="240" alt="Osiągnięty cel 5 minut: kafel czasu jest podświetlony"> |

| Trening z etapami | Edytor treningu | Zmiana etapu |
|---|---|---|
| <img src="docs/etap.png" width="240" alt="Panel z bieżącym etapem i przyciskiem Dalej w miejscu menu"> | <img src="docs/edytor.png" width="240" alt="Nazwa, powtórzenia i lista etapów"> | <img src="docs/zmiana-etapu.png" width="240" alt="Odliczanie sekund do następnego etapu"> |

Zrzuty z podglądu w przeglądarce z symulowaną bieżnią.

- Odczyt prędkości, dystansu, czasu i kalorii z bieżni, zapis treningów w telefonie.
- Sterowanie: start, pauza, stop, 4 kafle z ulubionymi prędkościami oraz − i + z ustawianym krokiem. Przyciski zależą od stanu bieżni: START i CEL, potem PAUZA i STOP, a w pauzie WZNÓW i STOP. Naciśnięty przycisk jest zablokowany do odpowiedzi bieżni. STOP kończy trening i zeruje ekran, pauza do 30 minut nie. Bieżnia, która nie ma własnej pauzy, zwalnia do minimum i jedzie dalej. Czas, dystans i kalorie liczą się wtedy tak jak na niej, a etapy czekają. WZNÓW przywraca wtedy poprzednią prędkość, a zmiana prędkości też kończy pauzę. Zatrzymanie pilotem kończy trening po minucie.
- Dystans co 0,01 km: między skokami licznika bieżni (np. co 0,1 km) aplikacja liczy go z prędkości. Tak samo dziesiąte części kalorii i milisekundy to wyliczenie między odczytami bieżni. Aplikacja uczy się, co ile metrów i o ile kalorii skacze licznik, i zapamiętuje to dla wybranej bieżni.
- AUTO: co 15 s dobiera prędkość tak, aby utrzymać tętno docelowe z opaski. Nie przekracza ustawionego limitu.
- Cel: czas, godzina zakończenia, dystans albo kalorie na jeden trening. Zmiana czasu przesuwa godzinę i odwrotnie, a celem zostaje to, co zmieniono jako ostatnie. Wybierasz go przyciskiem CEL przed startem: dowolną wartość albo trening zapisany w ustawieniach. W trakcie treningu bez etapów dotknij kafla czasu, kilometrów albo kalorii. Cel liczy się od teraz („Jeszcze 1 km”, kafel go odlicza), dla całego treningu („Łącznie 2 km”) albo do godziny („Do 19:15”), a pas jedzie dalej. Po osiągnięciu celu kafel miga i słychać sygnał, także w trybie cichym i w tle, a trening trwa dalej. W ustawieniach możesz wybrać własny plik dźwiękowy, gra najwyżej 10 sekund.
- Trening z etapami: każdy etap trwa określony czas, dystans albo liczbę kalorii i ma stałą prędkość lub docelowe tętno z własnym limitem prędkości. Całą listę można powtórzyć. Etapy ruszają po START w aplikacji. 5 sekund przed zmianą słychać sygnał, potem prędkość zmienia się sama. Prędkość zmieniona ręcznie zostaje do końca etapu, także po pauzie. Bez odczytu tętna prędkość się nie zmienia, dopóki odczyt nie wróci. Po ostatnim etapie taśma jedzie dalej do STOP. Wyniki etapów są w historii.
- Trening z muzyki (iPhone): wybierasz pliki audio, aplikacja liczy ich tempo także w środku utworu, sama je gra i tak ustawia prędkość, żeby kroki wypadały w rytm. Kolejność utworów jest Twoja, prędkość nie przekracza limitu AUTO. Pauza zatrzymuje też muzykę, DALEJ przechodzi do następnego utworu. Pliki zabezpieczone, np. z Apple Music, nie działają.
- Zamiast plików może być playlista z YouTube lub YouTube Music (publiczna albo niepubliczna): wklejasz link, a film gra w oficjalnym odtwarzaczu na ekranie treningu. Dźwięku filmu nie da się odczytać, więc tempo (jedno na utwór) pochodzi z 30-sekundowej próbki tego samego utworu w Deezer lub iTunes. Bez próbki prędkość się nie zmienia. Gdy film się ładuje lub leci reklama, etap czeka, a taśma trzyma prędkość. Ekran musi być włączony, a YouTube Premium nie wyłącza tu reklam.
- Po zakończeniu treningu okno z wynikami, które można udostępnić jako tekst, także później z historii.
- Ustawienia: cel tętna, limit AUTO, krok − i + (domyślnie 0,3 km/h), ulubione prędkości, własne treningi, ekran zawsze włączony z obniżeniem jasności telefonu po wybranym czasie i historia treningów. Na przyciemnionym ekranie START, STOP, pauza i prędkość działają od pierwszego dotknięcia.
- Trening na ekranie blokady: Live Activity w iPhonie (iOS 16.4 lub nowszy, także Dynamic Island), powiadomienie w Androidzie. W iPhonie pojawia się, gdy aplikacja jest otwarta przy starcie taśmy.
- Układ pionowy i poziomy. Przyciski (jaśniejsze, z obwódką) są rozdzielone odczytami, żeby trudniej było nacisnąć nie ten.

AUTO wyłącza się po zmianie prędkości ręcznie lub pilotem, po 30 s bez tętna, po pauzie lub zatrzymaniu taśmy i po utracie połączenia z bieżnią. Taśma zachowuje wtedy ostatnią prędkość. Aplikacja nie zastępuje klucza bezpieczeństwa.

Domyos (RUN100E, RUN500, T900D, W900 i inne z [listy Decathlonu](https://github.com/Decathlon/domyos-developers)): FTMS trzeba raz włączyć w aplikacji Domyos E Connected. Nie sprawdzono na prawdziwej bieżni.

Opaska lub zegarek musi udostępniać tętno przez standardową usługę Bluetooth Heart Rate (`180D`). Garmin Forerunner: przytrzymaj LIGHT, wybierz nadawanie tętna (Broadcast Heart Rate) i naciśnij START. Starsze modele, np. 245, nadają przez Bluetooth tylko w aktywności Virtual Run.

Expo Go nie wystarczy, bo aplikacja używa natywnego modułu Bluetooth.

## Instalacja na iPhonie

| | Wersja dev (kod z Metro na komputerze) | Wersja samodzielna |
|---|---|---|
| Mac z Xcode | `npx expo run:ios --device` | `npx expo run:ios --device --configuration Release` |
| Płatne konto Apple Developer | `npx eas-cli@latest build -p ios --profile development` | `npx eas-cli@latest build -p ios --profile preview` |
| Darmowe Apple ID, bez Maca | `gh workflow run Build -f platform=ios -f configuration=Debug` | `gh workflow run Build -f platform=ios` |

Workflow tworzy niepodpisany plik IPA (`gh run download`). Podpisz go i zainstaluj programem Sideloadly lub AltStore, razem z rozszerzeniem (app extension), bez którego nie ma treningu na ekranie blokady. Z darmowym Apple ID podpis wygasa po 7 dniach.

Wersja dev: włącz w iPhonie Ustawienia > Prywatność i ochrona > Tryb dewelopera, uruchom na komputerze `npm install` i `npm start`, po czym w tej samej sieci Wi-Fi zeskanuj kod QR aparatem.

## Instalacja na Androidzie

Android 7 lub nowszy, telefon 64-bitowy. `gh workflow run Build -f platform=android` tworzy plik APK (`gh run download`). Otwórz go w telefonie i zezwól na instalację z tego źródła. Przy pierwszym uruchomieniu zezwól na urządzenia w pobliżu, a na Androidzie 11 i starszym na lokalizację, bo system wymaga jej do wyszukiwania Bluetooth.

APK jest podpisany publicznym kluczem testowym z szablonu Expo, więc nie nadaje się do Google Play. Instaluj tylko pliki z własnego repo.

Podczas treningu powiadomienie z czasem, prędkością i tętnem utrzymuje aplikację aktywną także przy zgaszonym ekranie i w tle. Jeśli telefon mimo to ją zatrzymuje (np. Xiaomi), ustaw w informacjach o aplikacji Bateria > Bez ograniczeń.

Z podłączonym telefonem i Android SDK: `npm run android`.

## Aktualizacje bez instalowania

`gh workflow run Update` wysyła kod JavaScript na `https://bieznia.stelsoft.pl/app`. Aplikacja pobiera go przy uruchomieniu i włącza przy następnym. Od razu wczytuje go Ustawienia > Aktualizacja. Workflow Build uruchomiony na `main` publikuje go sam, równolegle z budowaniem. Bez `-f platform` buduje obie wersje.

Aktualizacja trafia tylko do aplikacji z tą samą częścią natywną (`app.config.js`). Po zmianie paczek npm, `app.json`, `plugins/`, `modules/` lub `targets/` trzeba zainstalować nowy plik IPA lub APK.

Workflow używa sekretów `FTP_USERNAME`, `FTP_PASSWORD` i `UPDATES_PRIVATE_KEY`. Aplikacja odrzuca pliki bez podpisu zgodnego z `certs/updates-certificate.pem`. Po zgubieniu klucza trzeba utworzyć nową parę (`npx expo-updates codesigning:generate`) i zainstalować aplikację od nowa.

## Sentry

Błędy, logi i pomiary trafiają do projektu `stelsoft/bieznia`. Tętno i dotknięcia ekranu nie są wysyłane. Zgłoszenia wpisane w Ustawieniach (ikona dymka) są w Sentry w zakładce User Feedback.

Adres DSN jest w zmiennej `EXPO_PUBLIC_SENTRY_DSN`: w GitHub Actions pochodzi z sekretu `SENTRY_DSN`, lokalnie wpisz go do `.env.local`. Bez niego aplikacja działa, ale nic nie wysyła.

Build Release wysyła też mapy źródeł i wymaga zmiennej `SENTRY_AUTH_TOKEN`: w GitHub Actions jest sekretem repo, lokalnie wpisz ją do `.env.local`. Bez tokena ustaw `SENTRY_DISABLE_AUTO_UPLOAD=true`.

## Testy

`npm test` i `npm run typecheck`

## Kod

- `src/ftms.ts`: pakiety Bluetooth FTMS i tętna
- `src/fitshow.ts`: pakiety FitShow, dla bieżni bez FTMS (gdy bieżnia ma oba, protokół wybiera się w Ustawieniach)
- `src/training.ts`: regulator prędkości, liczenie treningu i etapów
- `src/store.ts`: połączenia, polecenia, stan
- `src/sentry.ts`: konfiguracja Sentry
- `src/background.android.ts`: usługa Androida na czas treningu i jej powiadomienie
- `src/background.ts`, `modules/live-workout`, `targets/workout`: trening na ekranie blokady iPhone'a
- `src/alert.ts`, `assets/*.wav`: sygnały celu i zmiany etapu
- `src/tempo.ts`, `modules/song-reader`: tempo utworów i układanie z nich etapów
- `src/music.ts`: wybieranie i odtwarzanie utworów
- `src/storage.ts`: ustawienia i treningi na dysku
- `App.tsx`: interfejs
