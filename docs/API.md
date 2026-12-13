# Fecnify API – a telefonos alkalmazásnak

A telefonos app ugyanazt a JSON API-t használja, mint a weboldal (`/api/...`). Az adatbázissal (PostgreSQL) csak a
webszerver beszél, az app soha nem közvetlenül. Ez a leírás azt mutatja meg, hogyan használja az app a szervert
süti nélkül, tokennel.

Alap cím: a szerver címe, pl. `https://fecnify.hu` (fejlesztéskor `http://10.0.2.2:3000` az Android-emulátorból).

## 1. Kötelező fejlécek

| Fejléc | Mikor | Érték |
|---|---|---|
| `X-KP` | minden nem GET kérésnél (POST, PUT, DELETE) | `1` (e nélkül `400 Érvénytelen kérés`) |
| `Content-Type` | ha van törzs | `application/json` |
| `X-KP-Client` | a belépő kéréseknél (amikor még nincs token) | `mobile` |
| `X-KP-App` | az androidos appból **minden** kérésnél (a fejlesztői statisztikához: hányan és melyik verzióval használják) | `android/<versionName>`, pl. `android/2.6` vagy `android/2.7-pre1` |
| `Authorization` | belépés után minden kérésnél | `Bearer <token>` |
| `Accept-Encoding` | ajánlott | `gzip` (a nagy JSON-válaszok tömörítve jönnek) |

`Origin` fejlécet ne küldj. Ha mégis küldesz, egyeznie kell a szerver címével.

## 2. Munkamenet (token)

* A belépés sikeres válaszában az **`X-KP-Session`** válaszfejlécben jön a token. Ezt tárold biztonságosan, pl.
  Android Keystore / EncryptedSharedPreferences segítségével, és minden kérésnél küldd el: `Authorization: Bearer <token>`.
* **Ha bármelyik válaszban van `X-KP-Session` fejléc, cseréld le vele a tárolt tokent.** A szerver ilyenkor megújította,
  pl. lecserélődött a KRÉTA-token, vagy a „soha” lejáratú munkamenetet hosszabbította meg. Ha a régit használod tovább,
  egy idő után a KRÉTA elutasítja, és az app kilép.
* Ha az `X-KP-Session` **üres**, töröld a tárolt tokent (kilépés).
* `X-KP-Session-Expires`: a munkamenet lejárata Unix-időben (mp). „Soha” lejáratnál nincs ilyen fejléc.
* A token titkosított és aláírt, a tartalmát az app nem tudja és nem is kell olvasnia. A KRÉTA-tokenek benne vannak,
  a szerver nem tárolja őket.
* A lejárat belépéskor választható a `keep` mezővel: `1h`, `1d`, `7d`, `30d`, `365d` (alapértelmezett) vagy `never`.
  Telefonra a `never` ajánlott.

Példa:

```
POST /api/auth/demo
X-KP: 1
X-KP-Client: mobile
Content-Type: application/json

{"terms": true, "keep": "never"}

→ 200 {"ok": true}
  X-KP-Session: gAAAAABn...
```

## 3. Hibák

Minden hiba JSON: `{"error": "olvasható magyar üzenet", "code": "...", "detail": "..."}`. A `code` és a `detail` nem
mindig van benne. Az `error` szöveg mehet egyenesen a felhasználónak.

| HTTP | `code` | Teendő |
|---|---|---|
| 401 | `auth` | Nincs vagy lejárt a token, vagy a fiókból mindenhonnan kiléptek: töröld a tokent, vidd a belépő képernyőre |
| 403 | `blocked` | A fiók le van tiltva (az ok az `error` szövegben van) |
| 400 | `terms` | Hiányzik az ÁSZF elfogadása (`"terms": true`) |
| 403 | `closed` | Új fiókot most nem lehet létrehozni |
| 403 | `emailoff` | Az e-mailes belépés ki van kapcsolva |
| 429 | `throttle` | Túl sok próbálkozás, várj pár percet |
| 503 | `maintenance` | Karbantartás: mutasd az `error` szöveget, a belépés és a `/api/site` ettől még működik |
| 502 | – | A KRÉTA nem elérhető |

## 4. Végpontok

### Indulás

| | | |
|---|---|---|
| `GET /api/auth/info` | belépés nélkül | API-verzió (`api`), belépési módok (`login.kreta/link/email/demo`), választható lejáratok, közlemény és karbantartás (`site`) |
| `GET /api/site` | belépés nélkül | közlemény, karbantartás, mely funkciók vannak bekapcsolva |
| `GET /api/health` | belépés nélkül | `{"ok": true}` |
| `GET /api/auth/me` | | `{"loggedIn": true, "user": {id, inst, name, kreta, needsLogin, email, admin, session}, "prefs": {…}}` (a `prefs` ugyanaz, mint a `GET /api/prefs` válasza) vagy `{"loggedIn": false}` |

### Belépés (mind `X-KP-Client: mobile` fejléccel, és mind kell bele `"terms": true`)

| | Törzs | |
|---|---|---|
| `POST /api/auth/login` | `{"inst", "user", "pass", "keep", "terms"}` | KRÉTA-fiókkal (intézménykód, felhasználónév, jelszó) |
| `POST /api/auth/email/login` | `{"email", "pass", "keep", "terms"}` | a fiókhoz csatolt e-mail címmel. Válasz: `{ok, admin, kreta}`. Ha `kreta: false`, nincs mentett KRÉTA-token: a tárolt adatok látszanak, frissítéshez KRÉTA-belépés kell |
| `POST /api/auth/demo` | `{"keep", "terms"}` | teszt fiók véletlen adatokkal |
| `GET /api/auth/link/start` | – | böngészős KRÉTA-belépés: `{url, pid, redirectUri}`. Nyisd meg az `url`-t WebView-ban. Amikor a WebView a `redirectUri`-ra lépne, fogd el a címet |
| `POST /api/auth/link/finish` | `{"pid", "url", "inst", "keep", "terms"}` | az elfogott teljes cím (benne `?code=...`) és a `link/start`-ból kapott `pid` |

### Belépés, ha az app maga éri el a KRÉTA-t

Ha az app a KRÉTA-adatokat közvetlenül a KRÉTA-tól kéri, és a szerverrel csak az adatbázisos dolgok miatt beszél
(beállítások, közös felírás, közlemény, üzenetküldés):

| | Törzs | |
|---|---|---|
| `POST /api/auth/kreta/token` | `{"accessToken", "keep", "terms"}` | belépés az app saját KRÉTA hozzáférési tokenjével. A szerver két KRÉTA-hívással ellenőrzi (adatlap, heti órarend), eltárolja a nevet és az órarendet (ebből jön az osztály és a csoportok), de a tokent nem tárolja. A kapott munkamenetben nincs KRÉTA-token: `me.user.kreta` hamis, és a `/api/data/` végpontok csak tárolt adatot adnának |
| `POST /api/auth/kreta/sync` | `{"accessToken"}` | belépés után: a név, az osztály és a csoportok frissítése (naponta, vagy ha változott az órarend). A token csak ugyanahhoz a diákhoz tartozhat (különben 403 `mismatch`). Legfeljebb 30-szor óránként |

Hibák: 400/401 `token` (érvénytelen, lejárt, vagy a KRÉTA nem fogadta el), 502 (a KRÉTA nem elérhető).

### Fiók

| | Törzs | |
|---|---|---|
| `POST /api/auth/logout` | – | kilépés ezen az eszközön (a válasz `X-KP-Session` fejléce üres) |
| `POST /api/auth/logout-all` | – | kilépés minden eszközön: minden eddigi token érvénytelen |
| `POST /api/auth/email` | `{"email", "pass", "devCode"?}` | e-mail cím és jelszó (min. 8 karakter) csatolása vagy cseréje |
| `POST /api/auth/email/remove` | – | az e-mailes belépés leválasztása |
| `POST /api/auth/account/delete` | – | a fiók és minden adata törlése |

### KRÉTA-adatok (a szerver gyorsítótárazza és kíméletesen kéri le őket)

| | |
|---|---|
| `GET /api/data/bundle` | minden egyben, a kezdőképernyőhöz. `?force=1`: friss adat a KRÉTA-ból (felhasználónként legfeljebb percenként). Válasz: `{items: {tanulo, jegyek, orarend, mulasztasok, hazi, szamonkeres, feljegyzesek}, refreshed, stale, throttled, wait, cooldown, kreta}`. Ha egy elem hibás, az `items.<név>` helyén `{error, code}` van, a többi ettől még jön |
| `GET /api/data/<név>` | egy adat. A név: `tanulo`, `jegyek`, `orarend`, `mulasztasok`, `hazi`, `szamonkeres` vagy `feljegyzesek`. Paraméterek: `datumTol`, `datumIg` (ÉÉÉÉ-HH-NN), `force=1`. Válasz: `{data, meta: {fetchedAt, stale, cached}}` |

Az adatok a KRÉTA saját formátumában jönnek, ugyanúgy, ahogy a webes felület kapja (`public/js/state.js` dolgozza fel).

### Beállítások

| | |
|---|---|
| `GET /api/prefs` | a felhasználó beállításai (téma, célok, nevek, tervező stb.) |
| `PUT /api/prefs` | a teljes beállítás-objektum. A szerver megtisztítja, és visszaadja, amit eltárolt |

A webes felület és az app ugyanazt a beállítás-objektumot használja, ezért egy fiók beállításai mindkét helyen ugyanazok.

### Közös felírások (osztálynak / csoportnak)

| | Törzs | |
|---|---|---|
| `GET /api/shared` | – | `{items: [{id, scope, target, kind, subject, date, text, author, mine, canDelete, created}], membership: {inst, cls, groups, enabled, ...}}` |
| `POST /api/shared` | `{"kind": "hw"/"test", "scope": "class"/"group", "target", "subject", "date", "text"}` | új felírás. A `target` csak a saját osztály vagy csoport lehet (`membership`) |
| `DELETE /api/shared/<id>` | – | törlés (a felíró vagy fejlesztő) |
| `PUT /api/shared/membership` | `{"cls", "groups", "inst"}` | csak teszt fióknál |

### Egyéb

| | |
|---|---|
| `POST /api/feedback` | `{"kind": "bug"/"idea"/"msg", "text", "contact"?, "tech"?: {"view": ...}}`: hibabejelentés, ötlet vagy üzenet |
| `GET /api/contact/discord` | a Discord-meghívó és a létszám |

A fejlesztői végpontok (`/api/site/admin...`) tokennel is működnek, de az app nem használja őket.

## 5. Ajánlott működés az appban

1. Induláskor kérd le a `GET /api/auth/info` végpontot (karbantartás, közlemény, belépési módok).
2. Ha van tárolt token: `GET /api/auth/me`. Ha `loggedIn: false`, mutasd a belépő képernyőt.
3. A kezdőképernyőn kérd le a `GET /api/data/bundle` végpontot. Előtérben percenként, vagy húzásra frissítéskor:
   `GET /api/data/bundle?force=1`. Ha `throttled: true`, a `wait` mp-ig ne próbáld újra.
4. Minden válasz után nézd meg az `X-KP-Session` fejlécet (lásd 2. pont).

## 6. Gyors kipróbálás curl-lel

```bash
B=http://localhost:3000
curl -s -D h -H 'X-KP: 1' -H 'X-KP-Client: mobile' -H 'Content-Type: application/json' \
     -d '{"terms":true,"keep":"never"}' $B/api/auth/demo
T=$(grep -i '^x-kp-session:' h | cut -d' ' -f2 | tr -d '\r')
curl -s -H "Authorization: Bearer $T" $B/api/auth/me
curl -s -H "Authorization: Bearer $T" --compressed $B/api/data/bundle
```
