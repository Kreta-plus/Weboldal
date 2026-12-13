# Feladat: a telefonos app (ZsírKréta 2.5) frissítése a webes Fecnify szintjére

Ebben a mappában a ZsírKréta Android-appja van:
- Java, csomag `hu.zsirkreta.app`, `versionName` 2.5 / `versionCode` 9;
- minSdk 26, függőségek: AppCompat, Material, SwipeRefreshLayout, Sentry.

Az app **szerver nélkül** működik: a KRÉTA-t közvetlenül éri el (`data/Kreta.java`, `data/Http.java`), minden adatot a
telefonon tárol (`data/Store.java`, `data/SecureBox.java`). A háttérben értesít (`bg/Watcher.java`, `bg/Notifs.java`,
`bg/Alarms.java`, `bg/LessonReminder.java`), és saját magát frissíti (`data/Updater.java`).

A webes változatot közben továbbfejlesztették és átnevezték **Fecnify**-ra. A webes kódot nem látod: ez a leírás
tartalmaz mindent, ami kell.

## A legfontosabb szabály: mi megy a szerveren át, és mi nem

- **A KRÉTA-adatok maradnak a telefonon, közvetlen KRÉTA-kapcsolattal**, pontosan úgy, ahogy most:
  - jegyek, órarend, házi, számonkérés, hiányzás, feljegyzés, adatlap;
  - a KRÉTA-belépés;
  - a gyorsítótár;
  - a háttér-ellenőrzés és az értesítések.

  Ezeken csak bővíteni kell, nem átköltöztetni.
- **A webszerveren keresztül csak az adatbázisos dolgok mennek**, mert ezek a Fecnify szerverén, PostgreSQL-ben vannak,
  és a weben is ugyanezek látszanak:
  - a szerveroldali fiók;
  - a beállítások (szinkronban a webbel);
  - a közös házi és dolgozat;
  - a közlemény és a karbantartás.

  Ide tartozik még két dolog, aminek a szerver a gazdája, ezért csak rajta keresztül érhető el: az üzenetküldés
  (Discordra is megy) és a Kapcsolatok oldal adatai. Az app soha nem csatlakozik közvetlenül az adatbázishoz.
- **Ha a szerver nem elérhető, az app ugyanúgy működjön, mint most.** A szerveres részek a legutóbb mentett állapotot
  mutatják, a beállítás-változások később mennek fel.

A szerver címét kérdezd meg tőlem, ha nincs megadva (pl. `https://fecnify.gergelybenji.hu`). Legyen egy
`SERVER_URL` a `BuildConfig`-ban, ugyanúgy, ahogy az `UPDATE_URL` (a debug buildben `-PserverUrl=...`-lel felülírható;
emulátorból a gép címe `http://10.0.2.2:<port>`).

A mappában lévő `promt.txt` egy régebbi, külön feladat (kiadás előtti verzió, kézi GlitchTip-hibajelentés). Ebben a
feladatban csak annyiban számít, amennyit a 4.10 pont leír.

---

## 1. A szerver API-ja (csak ami az appnak kell)

Minden kérés és válasz JSON.

### 1.1 Fejlécek

| Fejléc | Mikor | Érték |
|---|---|---|
| `X-KP` | **minden** szerverkérésnél (a nem GET kéréseknél kötelező, e nélkül `400`) | `1` |
| `Content-Type` | ha van törzs | `application/json` |
| `X-KP-Client` | a belépő kéréseknél | `mobile` |
| `X-KP-App` | **minden** szerverkérésnél, a belépéskor is | `android/<versionName>` (pl. `android/2.6`; előzetes kiadásnál pl. `android/2.7-pre1`) |
| `Authorization` | belépés után minden kérésnél | `Bearer <szerver-token>` |
| `Accept-Encoding` | ajánlott | `gzip` |
| `User-Agent` | ajánlott | `Fecnify-Android/<versionName>` |

`Origin` fejlécet ne küldj.

Az `X-KP-App` alapján a fejlesztői oldal statisztikája külön mutatja az androidos használatot: hány diák használta az
appot, hányan aktívak benne (nap / hét / hónap), hányan használják csak az appot és hányan a weboldalt is, és melyik
verzióval. Ezért mindig a `BuildConfig.VERSION_NAME`-et küldd, betűhíven (csak betű, szám, pont és kötőjel, legfeljebb
16 karakter; más alakú értéket a szerver figyelmen kívül hagy). Ha nincs szerverkapcsolat, nincs mit tenni: a
statisztika csak a szerverkérésekből számol, a KRÉTA-hívásokból nem.

### 1.2 Szerver-token

Ez **nem** a KRÉTA-token: egy külön token a Fecnify szerveréhez.
- Sikeres belépéskor az **`X-KP-Session` válaszfejlécben** jön. Tárold a `SecureBox`-szal titkosítva, a
  `Store.Account`-ban (új mező, pl. `serverEnc`).
- **Ha BÁRMELYIK válaszban van `X-KP-Session`, cseréld le vele a tárolt szerver-tokent.** Üres érték: töröld.
- Belépéskor mindig `keep: "never"`.

### 1.3 Hibák

Formátum: `{"error": "magyar üzenet a felhasználónak", "code": "...", "detail": "..."}` (a `code`, `detail` nem mindig van).

| HTTP | `code` | Teendő |
|---|---|---|
| 401 | `auth` | a szerver-token érvénytelen (pl. a weben „kilépés mindenhonnan” volt): töröld, és lépj be újra csendben a KRÉTA-tokennel (`kreta/token`). Ha az sem megy, a szerveres részek „nincs kapcsolat” állapotba kerülnek; a KRÉTA-rész működik tovább |
| 400 / 401 | `token` | a KRÉTA hozzáférési token érvénytelen vagy lejárt: kérj frisset a `Kreta`-tól, és próbáld egyszer újra |
| 403 | `mismatch` | a KRÉTA-token másik diákhoz tartozik, mint a szerver-munkamenet: töröld a szerver-tokent, és lépj be újra |
| 403 | `blocked` | a szerverfiók le van tiltva: mutasd egyszer az `error` szöveget, és a szerveres részeket rejtsd el |
| 400 | `terms` | hiányzik az ÁSZF elfogadása (2.2) |
| 403 | `closed` | új szerverfiók most nem hozható létre: a szerveres részek rejtve maradnak, később újrapróbálható |
| 403 | `sharedoff` | a közös felírás ki van kapcsolva |
| 429 | `throttle` | túl gyakori kérés: ne próbáld újra 5 percig |
| 503 | `maintenance` | karbantartás (2.4) |
| 502 | – | a szerver nem érte el a KRÉTA-t (csak a `kreta/token` és a `kreta/sync` esetén) |

### 1.4 Végpontok

**Belépés nélkül is:**
- `GET /api/auth/info` →
  `{api: 1, name: "Fecnify", terms: "/aszf", login: {demo, newAccounts, …}, site: {…}}` (`site` ugyanaz, mint a
  `/api/site` válasza). Karbantartás alatt is működik.
- `GET /api/site` →
  `{announcement, announcementLevel: info|warn|danger, announcementAudience: all|phone|new|schools, announcementSchools: [...], maintenance: bool, maintenanceUpcoming: bool, maintenanceText, maintenanceFrom, maintenanceUntil, demoEnabled, feedbackEnabled, aiPromptEnabled, testGroupsEnabled, sharedEnabled, newAccountsEnabled, autoRefreshSec}`.
  Az időpontok Unix-idők (mp) vagy null.

**Belépés a szerverre** (`X-KP-Client: mobile`, `keep: "never"`, `terms: true`):
- `POST /api/auth/kreta/token` `{accessToken, keep, terms}`: **a fő belépés.**
  - Az app a saját, érvényes KRÉTA **hozzáférési** tokenjét (access token, nem a megújító!) küldi.
  - A szerver két KRÉTA-hívással ellenőrzi (adatlap, heti órarend), létrehozza vagy megkeresi a diák fiókját
    (kulcsa: `<intézmény>:<sub>`, ugyanaz, mint a `Store.Account.ukey`), eltárolja a nevet és az órarendet (ebből
    számolja az osztályt és a csoportokat a közös felíráshoz), majd visszaadja a szerver-tokent.
  - A KRÉTA-tokent a szerver nem tárolja.
- `POST /api/auth/kreta/sync` `{accessToken}` (Bearer szerver-tokennel): a név, az osztály és a csoportok frissítése.
  Naponta egyszer, és ha az órarendben megváltozott valamelyik `OsztalyCsoport.Nev`. Legfeljebb 30-szor óránként.
- `POST /api/auth/demo` `{keep, terms}`: szerveroldali **teszt fiók** a teszt belépéshez (`Kreta.demoAccount()`).
  Az adatok továbbra is a helyi `Demo.java`-ból jönnek.

**Fiók** (Bearer):
- `GET /api/auth/me` →

  ```
  {loggedIn, user: {id, inst, name, email, admin, created, session: {created, expires, keep}, kreta, needsLogin},
   prefs: {…}}
  ```

  A `kreta` és a `needsLogin` mezőt az app hagyja figyelmen kívül: a szerver munkamenetében szándékosan nincs
  KRÉTA-token.
- `POST /api/auth/logout`: kilépés ezen az eszközön a szerverről.
- `POST /api/auth/logout-all`: kilépés minden eszközön (a webet is beleértve).
- `POST /api/auth/account/delete`: a szerverfiók és minden szerveren tárolt adata törlése.

**Beállítások** (Bearer):
- `GET /api/prefs`. A `/api/auth/me` is tartalmazza, induláskor nem kell külön.
- `PUT /api/prefs` (a teljes objektum): a szerver megtisztítja, és visszaadja, amit eltárolt. Ezt vedd át (2.3).

**Közös felírások** (Bearer):
- `GET /api/shared` →

  ```
  {items: [{id, scope: class|group, target, kind: hw|test, subject, date: "ÉÉÉÉ-HH-NN", text, author, mine, canDelete, created}],
   membership: {inst, cls, groups: [...], manual, schoolLink, enabled}}
  ```

  - `cls`: a diák osztálya. `groups`: a csoportjai.
  - `enabled: false`: a funkció ki van kapcsolva.
  - A lejárt bejegyzések még 30 napig jönnek.
- `POST /api/shared` `{kind, scope, target, subject, date, text}` → `{ok, item}`. A `target` csak a saját `cls` vagy a
  `groups` egyike lehet; legfeljebb 30 felírás óránként; a `text` legfeljebb 500 karakter.
- `DELETE /api/shared/<id>`: törlés (csak a felíró vagy fejlesztő).
- `PUT /api/shared/membership` `{cls, groups: [...], inst}`: csak teszt fióknál, ha `membership.schoolLink` igaz.

**Üzenetküldés és Kapcsolatok:**
- `POST /api/feedback` `{kind: "bug"|"idea"|"msg", text, contact?, tech?: {view, screen: "android <versionName>"}}`: a
  hiba és az ötlet a GlitchTipbe és a Discordra megy, az üzenet csak a Discordra. A `text` legalább 5 karakter,
  legfeljebb 4000.
- `GET /api/contact/discord` → `{url, name?, members?, online?, icon?}`.

A szerver `/api/data/...` végpontjait és a többi belépési módot (`/api/auth/login`, `/api/auth/link/...`,
`/api/auth/email/...`) az app **ne** használja.

---

## 2. Szerverkapcsolat az appban

### 2.1 Új `data/Server.java`

A `Http.send` alapján. Feladatai:
- a fejlécek (1.1), köztük az `X-KP-App`, és a token cseréje (1.2);
- a hibák kezelése (1.3);
- egyszerű állapot: `ok` / `offline` / `maintenance` / `blocked` / `closed`. A felület ebből mutatja a szerveres részek
  állapotát.

Minden szerverhívás háttérszálon menjen (`util/Async`), és soha ne blokkolja a KRÉTA-adatok megjelenését.

A `Kreta` kapjon egy nyilvános `accessToken()` metódust: az érvényes hozzáférési tokent adja, szükség esetén
megújítva, a meglévő `access(account, false)` logikával.

### 2.2 Belépés a szerverre és ÁSZF

- **KRÉTA-belépés után** (`Kreta.saveUser` után, a `LoginScreen`/`WebLoginActivity` sikeres ágában):
  `POST /api/auth/kreta/token` a friss access tokennel. A teszt belépés után `POST /api/auth/demo`.
- A **belépő képernyőn** (`LoginScreen`) jelölőnégyzet: „Elolvastam és elfogadom az Általános Szerződési
  Feltételeket”. A szöveg linkje a `<SERVER_URL>/aszf` címet nyitja meg. Elfogadás nélkül a belépés gombjai
  tiltva vannak. Az elfogadást tárold a készüléken.
- **A már belépett régi felhasználók** (2.5-ről frissítők) első induláskor kapjanak egy lapot: „A ZsírKréta mostantól
  Fecnify. A beállításaid és a közös házik a Fecnify szerverén is elérhetők lesznek, így a weben is ugyanazok. A KRÉTA-adataid
  továbbra is csak a telefonon vannak.” Rajta az ÁSZF link, egy „Elfogadom” és egy „Most nem” gomb.
  - „Most nem” esetén az app a mostani módon működik tovább; a szerveres részek helyén egy „Kapcsold be a
    szinkronizálást” gomb jelenik meg.
  - „Elfogadom” esetén csendben `kreta/token`.
- Ha a `kreta/token` 401-et kap, mert a szerver-token lejárt, vagy a weben „kilépés mindenhonnan” volt: lépj be újra
  csendben, a még elfogadott ÁSZF-fel.

### 2.3 Beállítások szinkronizálása (`data/Prefs.java`, `data/St.java`, `data/Store.java`)

- A szerveren tárolt beállítás-objektum ugyanaz a JSON, mint a `Prefs.toJson()`. **Ismeretlen kulcsokat soha ne dobj
  el:** a `Prefs` tartsa meg a nem ismert mezőket egy `extra` `JSONObject`-ben, és a `toJson()` írja vissza őket. A
  weben ilyenek a `transition`, a `transitionMs` és a `layoutV`, és később jöhetnek újak is.
- **Új mezők**, amiket az app is használjon:

  | Mező | Alapérték | Jelentés |
  |---|---|---|
  | `widgets` | `["quip","avg","next","grades","homework","tests","trend","subjects","absences"]` | a kezdőlap blokkjai sorrendben; ami nincs benne, rejtett |
  | `widgetSizes` | `{}` | blokk → `s`/`m`/`l`/`f` |
  | `notifyKinds` | `["grades","homework","tests","lessons","absences","notes"]` | miről jöjjön értesítés |

  - **`quip`** a vicces szöveg blokk. A `funnyQuips` mostantól azt jelzi, hogy a `quip` benne van-e a `widgets`-ben.
    A `Prefs.WIDGETS` és a Beállítások / Kezdőlap lista kapja meg a `quip`-et („Vicces szöveg (holnapi órák)”). A régi,
    `quip` nélküli `widgets` listáknál, ha a `funnyQuips` igaz, a `quip` kerüljön az első helyre.
  - **`customCss`** közös mező. A weben CSS-szabályok vannak benne (`.card { … }`), a telefon csak a `--név: érték;`
    sorokat érti. A telefonos szerkesztő a mező többi részét hagyja érintetlenül, és csak a változósorokat szerkessze.
- **Folyamat:**
  - Induláskor a helyi `Store.loadPrefs` (azonnal), majd a `me.prefs` (ha más, átveszi és újrarajzol).
  - Változáskor a helyi mentés mellé `PUT /api/prefs`: kb. 0,5 mp-et várj, és csak az utolsót küldd el.
  - Ha a szerver nem érhető el, jelöld „elküldendő”-nek, és a következő sikeres kapcsolatnál küldd el.
  - A `PUT` válaszát vedd át, mert a szerver tisztít rajta.
- **Első szinkronkor:** ha a szerveren még alapértelmezett a beállítás (`me.prefs` egyezik az alapértékekkel), a
  telefon mostani beállításai menjenek fel. Ha a szerveren már van beállítás (pl. a weben használta), kérdezd meg a
  diákot: „Melyik beállításokat tartsuk meg? A telefonét / A webét.”

### 2.4 Közlemény és karbantartás (`MainActivity`, `ui/NotifyCard.java` mintájára)

- A `/api/site`-ot induláskor és utána a `site.autoRefreshSec` szerint (alapból 60 mp) kérd le, amíg az app előtérben
  van.
- **Kártya vagy sáv a tartalom fölött:**
  - Ha `maintenanceUpcoming`: 🔧 „Karbantartás lesz: <tól–ig>. Ez idő alatt a Fecnify szerveres funkciói nem érhetők
    el.”
  - Ha van `announcement`: a szintje szerint (info 📢, warn ⚠️, danger ⛔). A linkek kattinthatók.
  - Célzás (`announcementAudience`): `all` és `phone` esetén mindenkinek; `new` esetén csak ha a szerverfiók 7 napnál
    fiatalabb (`me.user.created`); `schools` esetén csak ha az `inst` szerepel az `announcementSchools`-ban.
  - Bezárható; a bezárt szöveg nem jön elő újra (tárold az utolsó 30-at), új szövegnél igen.
- **Karbantartás alatt** (`maintenance: true` vagy 503): „🔧 Karbantartás: a beállítások mentése és a közös felírás most
  szünetel.” A KRÉTA-adatok működnek. Utána a függő beállítások menjenek fel.

---

## 3. Új funkciók a weben, amik az appból hiányoznak

### 3.1 Átnevezés: ZsírKréta → Fecnify

- Minden felületi szöveg: `res/values/strings.xml` (`app_name`), `LoginScreen`, `DashboardScreen`, `SettingsScreen`,
  `StoryDialog` (a story képen lévő név), `UpdateCard`, `NotifyCard`, `bg/Notifs` (csatornanevek, pl. „Ha elérhető a
  Fecnify új verziója”), `bg/Watcher`, `Updater` (a megjelenő szövegek).
- Az új ikon sárga alapon fekete „F”. Ha nincs meg a kép, kérd tőlem, addig a régi marad.
- **Ami NEM változik:**
  - az `applicationId` és a Java-csomagnév, hogy a frissítés működjön;
  - az aláíró kulcs;
  - a `SharedPreferences`- és fájlnevek, hogy a beállítások ne vesszenek el;
  - az `updates/` mappa szerkezete és az `UPDATE_URL`.

  A `tools/release*.py` az APK-nevet változtathatja `Fecnify-<verzió>.apk`-ra, ha a `latest.json` hivatkozása is
  ahhoz igazodik.
- A naplócímke (`Log` tag „ZsirKreta”) maradhat.

### 3.2 Testreszabható kezdőlap (`ui/DashboardScreen.java`)

- **Blokkok** (kulcs → név, alapszélesség):

  | Kulcs | Név | Alapszélesség |
  |---|---|---|
  | `quip` | Vicces szöveg (holnapi órák) | f |
  | `avg` | Összesítő számok | f |
  | `next` | Mai órák | s |
  | `grades` | Friss jegyek | s |
  | `homework` | Házik | s |
  | `tests` | Számonkérések | s |
  | `trend` | Átlag-diagram | l |
  | `subjects` | Tantárgyi átlagok | s |
  | `absences` | Hiányzások | s |

  A sorrend a `prefs.widgets` szerint; ami nincs benne, nem látszik. A mostani külön „vicces mondat” a `quip`
  blokkba költözik.
- **Telefonon minden blokk teljes szélességű.** A `widgetSizes` csak széles kijelzőn számít (kb. 600 dp felett, ahol a
  Beállítások is oldalsávra vált): 12 oszlopos rácson s = 4, m = 6, l = 8, f = 12 oszlop. Ha ez túl nagy munka, a
  szerkesztőben a szélesség akkor is legyen állítható és mentett, a megjelenítés pedig maradjon teljes szélességű.
- **„✏️ Elrendezés” gomb** a kezdőlap tetején, a „📸 Story kép” mellett. Szerkesztő módban:
  - minden blokk tetején sáv: ⠿ fogantyú (hosszú nyomás + húzás, vagy fel/le nyilak), a blokk neve, ⅓ ½ ⅔ ▭ gombok,
    ✕ (elrejtés);
  - a rejtett blokkok egy tálcán gombként jelennek meg, koppintásra visszakerülnek;
  - „Alaphelyzet” gomb: alap sorrend, `widgetSizes` = `{}`;
  - „Kész” gomb: kilépés;
  - minden változás azonnal mentődik (2.3);
  - ha minden blokk rejtett: „Minden blokk el van rejtve. Az ✏️ Elrendezés gombbal visszateheted őket.”
- **A fejléc** alá, ha megvan: 🏫 iskola, 👤 név, 🏷️ osztály, „csoport: …”.
  - Az osztály és a csoport a `/api/shared` `membership` mezőjéből jön.
  - Ha nincs szerver, az órarendből számold: a leggyakoribb `OsztalyCsoport.Nev`, ami „9.A”-szerű
    (`^\d{1,2}\.\s?[A-Za-zÁ-Űá-ű]{1,3}$`), az osztály; a többi a csoport. Ha van egynél többször előforduló csoport,
    az egyszer előfordulók kimaradnak.

### 3.3 Óra részletei (`data/Models.Lesson`, `data/Norm.java`, `ui/TimetableScreen.java`, `ui/DashboardScreen.java`)

A `Lesson` modellbe és a `Norm`-ba vedd fel ezeket a mezőket:

| Mező | Honnan |
|---|---|
| `group` | `OsztalyCsoport.Nev` |
| `state` | `Allapot.Leiras` vagy `Allapot.Nev` |
| `type`, `typeText` | `Tipus.Nev`, `Tipus.Leiras` |
| `presence` | `TanuloJelenlet.Nev` (Jelenlet / Hianyzas / Keses / Na) |
| `yearNr` | `OraEvesSorszama` |
| `digital` | `IsDigitalisOra` |
| `files` | `Csatolmanyok` darabszáma |
| `testId` | `BejelentettSzamonkeresUid` |
| `hwId` | `HaziFeladatUid` |

A helyettes tanár a `HelyettesTanarNeve`, régebben `HelyettesitoTanarNeve`; nézd meg, hogy a `Norm` mindkettőt
olvassa-e.

Az Órarendben és a kezdőlap „Mai órák” blokkjában egy órára koppintva lap nyílik (`Ui` sheet):
- **Cím:** „<nr>. óra · <tantárgy>”, alatta „<nap>, <dátum> · <kezdet>–<vég>”, és ha kell, címke: „elmarad”
  (piros) vagy „helyettesítés” (sárga).
- **Sorok** (csak ha van értékük):
  - Terem;
  - helyettesítésnél „Helyettes tanár” (félkövér) és „Eredeti tanár”, egyébként „Tanár”;
  - Osztály / csoport;
  - Téma;
  - Állapot;
  - Jelenlét címkével: Jelenlet → „Jelen voltál” (zöld), Hianyzas → „Hiányoztál” (piros), Keses → „Késtél” (sárga);
  - Típus (ha nem TanitasiOra vagy OrarendiOra);
  - Éves óraszám („N. óra a tanévben”);
  - Digitális óra: igen;
  - Csatolmány: „N db (a KRÉTA-ban nézhető meg)”.
- **Dobozok:**
  - Ha van dolgozat az órán: „📣 Dolgozat ezen az órán”, alatta a fajtája és a témája, ha a `testId` alapján
    megtalálható. Ha nem: „A részletek a Házi oldalon jelennek meg, amikor a KRÉTA-ból betöltődnek.”
  - Ha van házi: „📝 Házi feladat ehhez az órához”, a határidő („kész ✓”, ha kész) és a szöveg. Ha nem található:
    „A szövege a Házi oldalon látszik, ha az időszaka be van töltve.”
- Teszt óránál: „Ez egy teszt óra (fejlesztői mód), nem a KRÉTA-ból jön.”
- „Bezárás” gomb.

### 3.4 Közös házi és dolgozat (szerver; `ui/PlannerScreen.java`, `ui/HomeworkScreen.java`, `data/St.java`)

- A `GET /api/shared` elemei bekerülnek a Házi és a Számonkérés listákba (`St.homework()` / `St.tests()`), a KRÉTA-s és
  a saját elemek mellé. Azonosítójuk `sh_<id>`; a házi határideje és a dolgozat napja a `date`, a szöveg a `text`.
  Tárold el őket a készüléken is (`Store`), hogy szerver nélkül is látszódjanak (csak olvasásra).
- Címke a sorban: „👥 osztály: <target>” vagy „👥 csoport: <target>”, mellé „· te írtad fel”, ha `mine`, egyébként
  „· felírta: <author>”. A közös házi a kész-pipát a meglévő helyi „kész” listában tárolja, ugyanúgy, mint a többi.
- **Tervező**, „Kinek?” választó:
  - „🔒 Csak magamnak”: a mostani működés, `myHomework` / `myTests`;
  - „👥 Osztály: <cls>”;
  - csoportonként egy „👥 Csoport: <név>”.

  Ha `membership.enabled` hamis, nincs osztály és csoport, vagy nincs szerverkapcsolat, csak a „Csak magamnak” van.
  Közösnél `POST /api/shared`, utána a lista újratöltése.
- Törlés: a `canDelete` elemeknél gomb, megerősítés után `DELETE /api/shared/<id>`.
- **Teszt fióknál**, ha `membership.schoolLink` igaz, a Beállítások / Fiók részben legyen „Teszt osztály és csoport”
  űrlap:
  - iskola KRÉTA-azonosítója (üresen: teszt iskola);
  - osztály (pl. 9.A);
  - csoportok vesszővel;
  - mentés: `PUT /api/shared/membership`.
- A szerver hibaüzeneteit toastként mutasd.
- A `/api/shared` a KRÉTA-frissítéssel együtt töltődjön újra (előtérben percenként).

### 3.5 AI prompt másolása (`ui/HomeworkScreen.java`)

Ha `site.aiPromptEnabled` nem hamis (szerver nélkül: igaz):
- minden házinál egy „🤖 AI prompt másolása” gomb;
- minden számonkérésnél egy „🤖 Prompt” gomb.

A gomb a vágólapra másolja a szöveget, nem küld semmit sehova. Utána toast: „Prompt kimásolva, illeszd be az AI-ba 🤖”.

**„Ki vagyok”** (`<KI>`):
- Az évfolyam az osztály nevének elején álló szám (a 3.2 szerinti osztálynévből, pl. „9.A” → 9).
- Az iskola neve alapján (`tanulo` adatlap: `Intezmeny.TeljesNev` vagy `IntezmenyNev`):
  - ha benne van, hogy „általános iskol…”, és nincs benne „gimnázium / technikum / szakképző / szakgimnázium /
    szakközépiskola / szakiskola”: „általános iskolás”;
  - ha fordítva: „középiskolás”;
  - egyébként az évfolyam dönt: 1–8 általános iskolás, 9-től középiskolás.
- A mondat: „<N>. évfolyamos <szint> diák vagyok”, a hiányzó részek kimaradnak, nagy kezdőbetűvel.

**Házi:**
```
<KI>, és <tantárgy> házi feladatot kaptam (határidő: <ÉÉÉÉ. hónap N.>).

A feladat szövege:
"""
<a házi szövege, HTML nélkül; ha üres: (nincs szöveg)>
"""

Kérlek, segíts megoldani:
1. Oldd meg lépésről lépésre, és minden lépésnél magyarázd el röviden, miért úgy csinálod.
2. Ha a feladat tankönyvre, munkafüzetre vagy oldalszámra hivatkozik, amit nem látsz, kérdezd meg tőlem a pontos feladatot, mielőtt megoldod.
3. Ha kell, írd le a használt szabályt vagy képletet is.
4. A végén foglald össze 2-3 mondatban a lényeget, hogy egy hasonló feladatot egyedül is meg tudjak oldani.
Válaszolj magyarul.
```

**Dolgozat:**
```
<KI>, és <tantárgy> <fajta kisbetűvel, vagy „számonkérés”> lesz (időpont: <ÉÉÉÉ. hónap N.>).
A témakör: <téma>          ← ha nincs téma: „A témakört még nem tudom pontosan, kérdezd meg tőlem, mielőtt elkezded.”

Kérlek, segíts felkészülni erre a témakörre:
1. Foglald össze érthetően a legfontosabb tudnivalókat (fogalmak, szabályok, képletek, évszámok – ami a témához kell).
2. Adj 5-8 gyakorló feladatot, könnyűtől a nehezebbig, olyat, ami egy dolgozatban előfordulhat.
3. A megoldásokat magyarázattal a válasz legvégére írd, külön, hogy előbb magam próbálhassam meg.
4. Ha a témakör nem egyértelmű, vagy tankönyvi fejezetre hivatkozik, kérdezz vissza, mielőtt elkezded.
5. A végén adj egy rövid ellenőrző listát: mit kell biztosan tudnom a dolgozatra.
Válaszolj magyarul.
```

A házi szövegéből a HTML-t így alakítsd át:
- `<br>`, `</p>`, `</div>`, `</li>` helyén sortörés;
- a linkek „szöveg (cím)” alakban;
- a többi címke törlődik;
- a `&nbsp; &lt; &gt; &quot; &#39; &amp;` karakterek visszaalakítva.

Ha a `Norm`-ban már van ilyen tisztító, azt használd.

### 3.6 Értesítések: csak bővítés (`bg/Watcher.java`, `bg/Notifs.java`, `ui/SettingsScreen.java`)

A meglévő rendszer marad (pontos ébresztő, 15 perc, esti emlékeztető, óra előtti emlékeztető, „első kör csak megjegyzi”,
előtérben nincs értesítés). Bővítések:
- **Közös házi és dolgozat:** a háttér-ellenőrzés, ha van szerver-token, kérje le a `GET /api/shared`-ot is (hiba
  esetén csendben kihagyja). Az új közös elemekről a meglévő „Új házi” / „Bejelentett számonkérés” fajtában jöjjön
  értesítés:
  - cím: „Új házi: <tantárgy>” / „Számonkérés: <tantárgy>”;
  - szöveg: „(közös, felírta: <author>) Határidő: <hónap N.> · <szöveg>”;
  - a saját felírásról (`mine`) nem jön értesítés;
  - azonosító: `sh_<id>`.
- **A fajták szinkronja a webbel:** a hat KRÉTA-fajta be- vagy kikapcsolása kerüljön a `prefs.notifyKinds`-ba is, így
  a weben és minden eszközön ugyanaz.

  | Telefon (`Notifs`) | `notifyKinds` |
  |---|---|
  | `GRADES` | `grades` |
  | `HOMEWORK` | `homework` |
  | `TESTS` | `tests` |
  | `TIMETABLE` | `lessons` |
  | `ABSENCES` | `absences` |
  | `NOTES` | `notes` |

  Az `EVENING`, az `UPDATE` és az óra előtti emlékeztető telefonos, maradnak helyiek. Hogy az eszközön egyáltalán be
  van-e kapcsolva a háttér-ellenőrzés, az is helyi.
- A csatornák és szövegek nevében „ZsírKréta” helyett „Fecnify” (3.1).

### 3.7 Fiók és adatok (`ui/SettingsScreen.java`, „🔐 Fiók és adatok”)

- **Adatvédelmi szöveg:** „A KRÉTA-adataidat az app közvetlenül a KRÉTA-tól kéri le, és csak ezen a telefonon tárolja. A
  Fecnify szerverén csak a beállításaid, a saját és a közösen felírt házik, a neved, az osztályod és a csoportjaid vannak.
  A jelszavadat sehol nem tároljuk, a KRÉTA-tokened nem kerül a szerverre.”
- **Szinkronizálás állapota:**
  - „✓ Szinkronizálva a Fecnify szerverével”;
  - „A Fecnify szervere most nem érhető el, a változásaid később mentődnek”;
  - „Karbantartás”;
  - „Kikapcsolva”, mellette „Bekapcsolás” gomb (2.2).
- **„Kilépés mindenhonnan”** (új; a README szerint eddig nem volt, mert nem volt szerver): megerősítés után
  `POST /api/auth/logout-all`. Ez a weben és minden telefonon kiléptet a szerverről; ezen a telefonon a meglévő
  kilépés is lefut.
- **Kilépés:** a meglévő helyi kilépés + `POST /api/auth/logout`.
- **Fiók törlése:** a meglévő helyi törlés + `POST /api/auth/account/delete`. Szöveg: „Törli a fiókodat és minden mentett
  adatot (beállítások, nevek, saját házik), a telefonon és a Fecnify szerverén is. Nem vonható vissza.”
- **Általános Szerződési Feltételek:** link a `<SERVER_URL>/aszf` címre.
- **Beállítások exportja és importja** marad. Importnál a szerverre is menjen (`PUT /api/prefs`).
- A „Munkamenetek. Nincs szerver…” rész a README-ben már nem igaz: frissítsd.

### 3.8 Hibabejelentés, ötlet, üzenet (új; a „Továbbiak” lapon „📣 Hiba / ötlet”)

Csak ha `site.feedbackEnabled` nem hamis.
- Választó: 🐞 Hiba / 💡 Ötlet / 💬 Üzenet.
- Szöveg (legalább 5 karakter) és opcionális elérhetőség.
- Küldés: `POST /api/feedback` `{kind, text, contact, tech: {view: <az előző képernyő kulcsa>, screen: "android 2.6"}}`.
  A Discord-értesítést a szerver küldi, ezért ez is a szerveren át megy.
- Siker után a fajtától függően:
  - „Köszönjük, megkaptuk a bejelentést! 🙏”;
  - „Köszönjük az ötletet! 💡”;
  - „Köszönjük, megkaptuk az üzeneted! ✉️”.
- Túl rövid szövegnél:
  - „Írd le pár szóban, mi a hiba.”;
  - „Írd le pár szóban az ötleted.”;
  - „Írj legalább pár szót.”
- A meglévő automatikus GlitchTip-jelentés (Sentry SDK, összeomlások) marad.

### 3.9 Kapcsolatok (új képernyő, kulcs: `contact`, a „Továbbiak” lapon)

- `GET /api/contact/discord` alapján a Discord-szerver neve, ikonja (`icon` URL), a létszám („N tag · N online”, ha
  van), és egy „Csatlakozás a Discordhoz” gomb, ami az `url`-t nyitja meg.
- A „Hiba / ötlet” űrlap az „Üzenet” fajtával itt is elérhető.
- Vedd fel a `MainActivity.KEYS`-be és a `Prefs.VIEWS`-ba is (a web `startView`-ként elfogadja).

---

## 4. Szabályok

- Java, a meglévő felületi segédekkel (`Ui`, `Theme`, `Rows`, `NotifyCard`), a meglévő stílusban. Minden felületi szöveg
  és kódmegjegyzés magyarul.
- Új függőség nem kell: hálózat a meglévő `Http`-vel, JSON az `org.json`-nal.
- **KRÉTA-adat soha nem megy a szerverre.** Kivétel a `kreta/token` és a `kreta/sync`: ezeknél csak a KRÉTA hozzáférési
  token megy fel, és abból a szerver maga ellenőriz.
- A szerver-token is csak titkosítva (`SecureBox`) lehet. Jelszót soha ne tárolj. A naplóba és a Sentrybe ne kerüljön
  token.
- A meglévő működés nem romolhat el: belépés, háttér-értesítések, emlékeztetők, frissítő, story, táska. Szerver nélkül
  az app pontosan úgy működjön, mint a 2.5.
- A szerver API-ját nem tudod módosítani. Ha valami hiányzik belőle, szólj, ne találj ki végpontot.
- A verzió legyen 2.6 (`versionCode` 10). A kiadást (`tools/release*.py`) ne futtasd, és ne commitolj, ne pusholj,
  amíg nem kérem.

## 5. Menet

1. **Terv kód előtt.** Olvasd végig az érintett fájlokat. Készíts táblázatot: pont (2.1–3.9) | érintett fájlok |
   teendő. Mutasd meg, mielőtt nekiállsz.
2. Először a szerverkapcsolat és a beállítás-szinkron (2.1–2.3). Fordítsd le, és próbáld ki teszt fiókkal.
3. A többi a táblázat szerint.
4. **Ellenőrzés:**
   - fordítás: `./gradlew assembleDebug -PserverUrl=http://10.0.2.2:<port>`. Ha nincs JDK vagy Android SDK, szólj,
     ne találgass;
   - egy futó Fecnify-szerver ellen teszt fiókkal próbáld végig a táblázat minden sorát;
   - rossz `SERVER_URL`-lel is indítsd el: az appnak úgy kell működnie, mint a 2.5-nek, hibaüzenet-áradat nélkül;
   - a fejlesztői oldal (weben, fejlesztői fiókkal) „🤖 Androidos app” kártyáján megjelenik-e a teszt fiók és az app
     verziója, a Felhasználók listában pedig a 🤖 címke;
   - egy telefonon megváltoztatott beállítás jelenjen meg a weben (ugyanazzal a teszt fiókkal nem megy, mert az minden
     belépésnél új: ezt csak valódi fiókkal lehet, akkor szólj, és én kipróbálom);
   - a közös házi értesítéséhez: írj fel egyet egy másik teszt fiókkal ugyanabba az osztályba (`PUT
     /api/shared/membership`), és futtasd le kézzel a háttér-ellenőrzést.
5. **A végén** add vissza a kitöltött táblázatot (kész / kihagyva, és miért), azt, amit nem tudtál kipróbálni, és a
   lefordított APK helyét.
