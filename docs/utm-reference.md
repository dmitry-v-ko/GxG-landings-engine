# UTM-метки: как они устроены сейчас

Справка для владельца. Что генератор лендингов и генератор креативов делают с UTM-метками на самом деле, по коду.

Сверено 29.12.2026 с `GxG-landings-engine` (`b7ede7b`), `GxG-creatives-engine` (`a1ee17b`) и установленным навыком маркетолога. Рабочая конфигурация описана в [инструкции развёртывания](runbooks/hermes-engine.md#running-setup).

---

## Коротко

1. `creative.image.render` возвращает `intent_id` и статус. После рендера Hermes получает PNG и его описание через закрытый сокет загрузки.
2. Ссылку с метками собирает **генератор лендингов**, когда сохраняет «связку» — пару «версия лендинга + креатив» (инструмент `bundle.pair.create`).
3. `ad_id={{ad.id}}` в ссылку не вшит. Человек вписывает его вручную в Ads Manager, в поле «Параметры URL».
4. Страница использует метки своего URL. При первом переходе с метками она сохраняет их в `sessionStorage`, чтобы подставлять их на страницах без меток в той же вкладке.
5. Страницы Hub на `lp.revrs.ai` отправляют заявки через `/api/hub-subscribe/` в список ожидания REVRS в Loops. `ad_id` с 16–20 цифрами сохраняется в Loops как `adId`.

---

## Два вида ссылок

| | Ссылка связки (для рекламы) | Ссылка после публикации (без креатива) |
| --- | --- | --- |
| Кто делает | `bundle.pair.create` → [`src/bundles.mjs#L40`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L40) | `landing.page.propose_publish` → [`src/core/publish.mjs#L153`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/core/publish.mjs#L153) |
| `utm_source` | всегда `meta` | из `channel_context.source`, если его передали; иначе метки нет |
| `utm_medium` | всегда `paid` | из `channel_context.medium`, если его передали; иначе метки нет |
| `utm_campaign` | ключ гипотезы, например `budget-control` | номер лендинга `l-` + 32 буквы |
| `utm_content` | номер связки `p` + 16 букв | вариант страницы `v-a`, `v-b`, … |
| Где использовать | в объявлении Meta | для проверки страницы или в канале без креатива |

### Как выглядят готовые ссылки

Ниже все номера выдуманы, но собраны по тем же правилам, что и настоящие.

Адрес страницы после публикации (`planned_urls`). Каждая страница (вариант публикации) получает свой короткий код: 6 символов `a-z0-9`, хотя бы одна цифра, регулярка `^[a-z0-9]{6}$`. Код не меняется при повторе того же запроса и никогда не выдаётся другой странице:

```
https://lp.revrs.ai/k3x9qa/
```

Ссылка связки, которую возвращает `bundle.pair.create`. Её вставляют в поле Website URL:

```
https://lp.revrs.ai/k3x9qa/?utm_source=meta&utm_medium=paid&utm_campaign=budget-control&utm_content=pinjipccbokkijcdi
```

Что видит посетитель после клика. Meta добавляет `ad_id` из «Параметров URL» и сама дописывает `fbclid`:

```
https://lp.revrs.ai/k3x9qa/?utm_source=meta&utm_medium=paid&utm_campaign=budget-control&utm_content=pinjipccbokkijcdi&ad_id=120212345678901234&fbclid=…
```

Ссылка после публикации без связки (`planned_utm_urls` / `live_utm_urls`), если передан канал `email`/`organic`:

```
https://lp.revrs.ai/0abc12/?utm_campaign=l-lcbimadkbnclgncofpcoblclmnkjmfoo&utm_content=v-b&utm_source=email&utm_medium=organic
```

Страницы, опубликованные до коротких кодов, навсегда остаются по длинному адресу `/h/<лендинг>-<ревизия>/<вариант>/`, например `https://lp.revrs.ai/h/l-lcbimadkbnclgncofpcoblclmnkjmfoo-r-ngphofefepolhlmjmaddgdgdmbgikodl/a/`; перевыпуск оператором их адреса не меняет. Студия отдаёт `/<код>/` перезаписью (rewrite) на проект Hub, адрес в строке браузера остаётся коротким, метки и `ad_id` сохраняются.

Старые версии из студии лежат по адресу `/v/<код версии>/`, например `https://lp.revrs.ai/v/reverse-budget/`. У них метки задаёт только тот, кто ставит ссылку. Сам движок их не генерирует.

---

# Действует сейчас

## 1. Параметры по одному

### utm_source

| | |
| --- | --- |
| Откуда | В ссылке связки всегда `meta` ([`src/bundles.mjs#L40`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L40)). В ссылке публикации берётся из `channel_context.source` ([`src/core/publish.mjs#L155`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/core/publish.mjs#L155)) |
| Формат в ссылке публикации | 1–100 символов: буквы любого языка, цифры, пробел, `_ . \| : -`. Похожее на телефон запрещено ([`src/core/publish.mjs#L54-L60`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/core/publish.mjs#L54)). Значение фиксируется при создании лендинга и наследуется при перевыпуске ([`src/adapters/landing-identity.mjs#L108-L111`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/landing-identity.mjs#L108)) |
| Что принимает аналитика | Только значения из списка `analyticsUtmValues`: `meta, facebook, instagram, google, yandex, vk, telegram, email, paid, cpc, social, organic, qa` ([`data/settings.json#L5-L19`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/data/settings.json#L5)). Всё остальное записывается как `other`. Список: до 50 значений вида `[a-z0-9_.-]{1,64}` ([`src/waitlist.mjs#L25-L33`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/waitlist.mjs#L25)) |
| `qa` | Так помечаются проверки. Отчёты их отбрасывают ([`src/stats.mjs#L8-L11`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/stats.mjs#L8), [`src/adapters/posthog/pair-metrics.mjs#L30`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/posthog/pair-metrics.mjs#L30)) |
| Обязательна? | Нет. Без неё страница работает, просто событие уходит без источника |

### utm_medium

То же, что `utm_source`: в связке всегда `paid`, в публикации — из `channel_context.medium`. Аналитика принимает только значения из того же списка, остальное идёт как `other`.

### utm_campaign

| | |
| --- | --- |
| В ссылке связки | Ключ гипотезы ([`src/bundles.mjs#L43`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L43)). Формат `^[a-z0-9][a-z0-9_-]{0,62}$`, то есть до 63 символов ([`schemas/bundle-pair-create.input.json#L7`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/schemas/bundle-pair-create.input.json#L7)). Связка не сохранится, если гипотеза не записана в журнал ([`src/bundles.mjs#L82`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L82)). Навык маркетолога сужает ключ до `a-z, 0-9, -` и 40 символов |
| В ссылке публикации | Номер лендинга `l-` + 32 буквы от `a` до `p` (128 случайных бит). Движок выдаёт его сам, задать его в запросе нельзя ([`src/adapters/landing-identity.mjs#L10`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/landing-identity.mjs#L10), [`src/core/publish.mjs#L52`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/core/publish.mjs#L52)) |
| В старом режиме студии | Поле «Ключ кампании» у каждой версии, по умолчанию `reverse_variant_<n>` ([`studio/studio.js#L30`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/studio/studio.js#L30), [`#L384`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/studio/studio.js#L384)). Формат `[a-zA-Z0-9_-]{1,100}` ([`src/engine.mjs#L138`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/engine.mjs#L138)) |
| Что принимает аналитика | Значение засчитывается, только если совпадает с идентификатором этой страницы: номером лендинга или ключом гипотезы (`data-utm-campaigns`), либо стоит в общем списке. Иначе — `other` ([`src/adapters/posthog/tracking.mjs#L58`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/posthog/tracking.mjs#L58), [`public/landing.js#L68-L69`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L68)) |
| Зачем нужен | Объединяет все связки одной гипотезы |

### utm_content

| | |
| --- | --- |
| В ссылке связки | **Номер связки** (pair id): `p` + 16 букв от `a` до `p`, регулярка `^p[a-p]{16}$`, ровно 17 символов |
| Как считается | Хеш SHA-256 от адреса лендинга, его версии, `creative.id` и sha256 файлов креатива. Первые 16 шестнадцатеричных знаков переводятся в буквы `a`–`p` ([`src/bundles.mjs#L11-L12`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L11), [`#L35-L38`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L35)). Цифр нет нарочно: страница отбрасывает всё, что похоже на телефон |
| Свойства | Одинаковые лендинг и креатив всегда дают один и тот же номер. Новая версия лендинга или новый файл креатива дают новый номер. Если тот же номер пришёл с другой гипотезой, движок вернёт ошибку и второй ссылки не сделает ([`src/bundles.mjs#L74-L86`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L74)) |
| В ссылке публикации | Вариант `v-a`, `v-b`, … ([`src/adapters/landing-identity.mjs#L18-L22`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/landing-identity.mjs#L18)). Закрепляется за ключом варианта навсегда |
| Что принимает аналитика | Само значение `utm_content` в аналитику **не попадает никогда**. Если оно похоже на номер связки, страница отправляет его отдельным полем `pair_id` ([`public/landing.js#L71`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L71)) |

### utm_term

Ни один генератор её не ставит. Если метка всё же есть в адресе, страница передаёт её в заявку и в Loops (до 150 символов). В аналитику она не уходит никогда ([`public/landing.js#L59-L67`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L59)).

### ad_id (номер объявления Meta)

| | |
| --- | --- |
| Откуда | Человек вручную вписывает `ad_id={{ad.id}}` в поле «Параметры URL» объявления, Meta подставляет номер ([`docs/runbooks/meta-ads-utm.md#L25`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/docs/runbooks/meta-ads-utm.md#L25)). Генераторы его в ссылку не добавляют |
| Формат | 16–20 цифр, `^\d{16,20}$`. Телефон (до 15 цифр), текст или неподставленный `{{ad.id}}` не проходят ([`public/landing.js#L74`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L74)) |
| Куда попадает | В события PostHog и в заявку как `ad_id`, в контакт Loops как `adId` |
| Связь со связкой | Запись о запуске (`bundle.run.add`) хранит номер объявления в поле `ad_ref`, до 128 символов `[A-Za-z0-9_.:-]` ([`schemas/bundle-run-add.input.json#L10`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/schemas/bundle-run-add.input.json#L10)). Человек вводит его руками |

### Номер лендинга, ревизия, вариант

| Что | Формат | Где видно |
| --- | --- | --- |
| Номер лендинга `landing_id` | `l-[a-p]{32}`, 34 символа. Один на лендинг навсегда | в старых длинных адресах, `data-landing-id`, `data-campaign`, PostHog `landing_id`, Loops `landingCampaign` |
| Ревизия `revision_id` | `r-[a-p]{32}`. Новая при каждом перевыпуске | в адресе старых страниц `/h/<лендинг>-<ревизия>/…`. В связке это `landing.version` |
| Код страницы | `[a-z0-9]{6}` с цифрой. Новый у каждой страницы новой публикации или перевыпуска | весь адрес новой страницы `/<код>/` ([`src/core/publish.mjs`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/core/publish.mjs), `planUrls`); хранится в журнале идентичностей движка |
| Ключ варианта | slug `[a-z0-9-]`, до 40 символов, например `a`, `original-full` | последняя часть адреса старых страниц, `data-variant`, PostHog `variant` |
| Метка варианта | `v-[a-z]+` | `utm_content` в ссылке публикации, `data-utm-content` |
| Старый режим (без `operation`) | `landing_id` = `<клиент>/<гипотеза>`, адрес `/h/<гипотеза>/<вариант>/` | тот же набор полей |

### Ключ гипотезы

Slug. В связке он становится `utm_campaign`, на странице лежит в `data-hypothesis-key`, в PostHog уходит как `hypothesis_key`. Связку с журналом гипотез соединяет именно он.

### Сборка и версия

| Что | Формат | Где |
| --- | --- | --- |
| `build_id` | SHA-256 (64 hex) от параметров публикации, своё значение у каждой ревизии ([`src/mcp/publication.mjs#L101`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/mcp/publication.mjs#L101)) | `data-build`, PostHog `build_id`, поле `build` заявки |
| `version` страницы | `<гипотеза>-<вариант>` у страниц из Hub ([`src/adapters/posthog/tracking.mjs#L68`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/posthog/tracking.mjs#L68)), код версии у страниц из студии | `data-version`, заявка, Loops `landingVersion`, `source` |

## 2. Как креатив связывается с лендингом

```
гипотеза (журнал) ──► публикация лендинга ──► адрес /<код>/ (старые: /h/l-…-r-…/<вариант>/)
                                                   │
креатив (creative.image.render) ──► intent_id ──► сокет загрузки: creative_id + files[]
                                                   │
                       bundle.pair.create ◄────────┘
                               │
                 pair_id = p + 16 букв, ссылка с 4 метками
                               │
                Ads Manager: Website URL = ссылка связки; Параметры URL = ad_id={{ad.id}}
```

- Запрос рендера возвращает `intent_id` и статус. После успеха Hermes получает из закрытого канала `creative_id` вида `cr-<16 hex>` и `files[]` с путями вида `<клиент>/<creative_id>/<sha256>.png` и хешами файлов. Рекламную ссылку делает `bundle.pair.create`.
- Навык маркетолога кладёт в связку **только квадратный креатив** из пары размеров (дизайн A, если рендерили оба). Вертикальный 9:16 и дизайн B в связку не входят, они остаются в папке на Google Drive.
- Адрес лендинга передаётся в связку **без query**. Схема это требует ([`schemas/bundle-pair-create.input.json#L11`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/schemas/bundle-pair-create.input.json#L11)), а навык запрещает подставлять `*_utm_urls`. Версией лендинга служит `revision_id`.
- Адрес связки обязан быть на сайте клиента ([`src/mcp/bundles.mjs#L73`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/mcp/bundles.mjs#L73)).
- Объявление Meta соединяется со связкой двумя путями: через `ad_id` в событиях PostHog и через `ad_ref` в записи о запуске.

## 3. Где хранятся метки и номера

### На странице (атрибуты `<body>`)

Атрибуты собирает [`src/adapters/posthog/tracking.mjs#L59-L72`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/posthog/tracking.mjs#L59):

`data-client-id`, `data-hypothesis-key`, `data-variant`, `data-landing-id`, `data-utm-content` (`v-…`), `data-build`, `data-intent-id`, `data-version`, `data-campaign`, `data-demo`, `data-utm-known` (общий список), `data-utm-campaigns` (номер лендинга и ключ гипотезы), а также `data-meta-pixel`, `data-consent-banner`.

### В браузере посетителя

| Что | Где | Срок |
| --- | --- | --- |
| UTM и `ad_id` | `sessionStorage` (`reverse-attribution`) и параметры открытой страницы | первый набор сохраняется на время вкладки. URL со своими метками имеет приоритет |
| Идентификатор браузера PostHog | хранилище SDK после согласия | до отзыва согласия или очистки браузерного хранилища |
| Согласия | localStorage `reverse-analytics`, `reverse-marketing`, cookie баннера | пока его не сотрут |

### В заявке

Студия отправляет `POST /api/subscribe`, страницы Hub — `POST /api/hub-subscribe/`. Форма передаёт `email`, `consent`, `source` (`hero`/`closing`), `version`, `campaign`, `build` и `utm`. В `utm` входят пять UTM до 150 символов и `ad_id`, если он содержит 16–20 цифр. Сервер определяет кампанию и версию согласия страницы Hub по собственному реестру. [Код формы](../public/landing.js), [валидация заявки](../src/leads.mjs), [обработчик](../src/subscribe.mjs).

### В Loops (контакт)

Код: [`src/loops.mjs#L66-L82`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/loops.mjs#L66).

| Поле Loops | Значение | Пример |
| --- | --- | --- |
| `source` | `landing:<version>@<host>` | `landing:budget-control-a@lp.revrs.ai` |
| `landingVersion` | version страницы | `budget-control-a` |
| `landingCampaign` | кампания страницы (номер лендинга) | `l-lcbimadk…` |
| `landingForm` | `hero` / `closing` | `closing` |
| `utmSource` … `utmTerm` | метки как пришли, если есть | `meta`, `paid`, `budget-control`, `pinjipccbokkijcdi` |
| `pairId` | номер связки, если `utm_content` на него похож | `pinjipccbokkijcdi` |
| `adId` | подтверждённый форматом номер объявления Meta | `120212345678901234` |
| `waitlistConsent*` | согласие, время, версия текста | |

Эти свойства нужно заранее создать в команде Loops, иначе Loops отклонит запрос ([`docs/runbooks/loops-waitlist.md#L62`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/docs/runbooks/loops-waitlist.md#L62)).

### В PostHog

События: `landing_view`, `cta_click`, `lead_submitted`, `lead_saved` (только при ответе `saved: "loops"`), `lead_failed`. Их отправляет [`public/landing.js#L197-L235`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L197), [`#L502`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L502).

- Метки после фильтра: `utm_source`, `utm_medium`, `utm_campaign` (настоящее значение или `other`), `pair_id`, `ad_id`.
- Данные страницы: `client_id`, `hypothesis_key`, `variant`, `landing_id`, `build_id`, `intent_id`, `ab`, `theme`, `section_variants`, `environment`, `referrer_host`, `device_type`.
- Адрес события `$current_url` пишется **без query**.
- События уходят только после согласия на аналитику.

**Правило `other`.**

| Метка | Пропускается как есть, если… | Иначе |
| --- | --- | --- |
| `utm_source`, `utm_medium` | значение есть в `analyticsUtmValues` | `other` |
| `utm_campaign` | значение есть в списке, либо это номер лендинга или ключ гипотезы этой страницы | `other` |
| `utm_content` | никогда | вместо него `pair_id`, если формат `p[a-p]{16}` |
| `utm_term` | никогда | не отправляется |
| `ad_id` | 16–20 цифр | не отправляется |

### В Google Analytics

GA получает только `version`, `campaign`, `source`. `page_location` передаётся без query, `page_referrer` пустой ([`public/landing.js#L259`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L259)). У reVerse GA сейчас не подключён, в профиле только Meta Pixel.

### В Meta Pixel

Только `PageView`, один раз за просмотр, после согласия на рекламу ([`public/landing.js#L139-L166`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L139)). События `Lead` нет.

### В Supabase (таблица `landing_creative_bundles`)

Одна таблица, строки только добавляются ([`src/adapters/bundles/supabase.mjs#L1-L4`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/bundles/supabase.mjs#L1)).

| `kind` | Что хранит |
| --- | --- |
| `hypothesis` | ключ, формулировку, метрику, статус |
| `pair` | `pair_id`, `hypothesis`, `landing {url, version}`, `creative {id, files[]}`, готовую `link` |
| `run` | `run_id` = `<pair_id>-r<12 hex>`, `platform` (`meta`), `ad_ref` (номер объявления), период, результаты, ссылку на отчёт |
| `metrics` | числа из PostHog по `pair_id` за период: просмотры, клики, сохранённые заявки. Движок читает их сам ([`src/adapters/posthog/pair-metrics.mjs#L22-L33`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/posthog/pair-metrics.mjs#L22)) |

## 4. Как заявка привязывается к рекламе сегодня

1. Посетитель кликает по объявлению и попадает на страницу по ссылке связки с `ad_id`.
2. Если он разрешил аналитику, PostHog получает `landing_view` с `pair_id` и `ad_id`.
3. Посетитель оставляет email. После ответа сервера `saved: "loops"` в PostHog уходит `lead_saved` с теми же `pair_id` и `ad_id`.
4. В Loops у контакта появляются `utmCampaign` (гипотеза), `utmContent`/`pairId` (связка), `landingCampaign` (лендинг) и `adId` (объявление, если номер прошёл проверку).
5. Отчёт по связке (`bundle.metrics.record`) считает `lead_saved` по `pair_id` только в production и без `utm_source=qa`.
6. Сопоставление с расходами идёт по `ad_ref` в записи о запуске, а оттуда к `pair_id`.

На странице используются её собственные метки или первая сохранённая атрибуция этой вкладки. В Loops при повторной заявке с тем же email переданные метки обновляют контакт. Отсутствующие поля сохраняют прежние значения.

---

# Ограничения

| Ограничение | Почему это важно | Где |
| --- | --- | --- |
| Первая атрибуция хранится в пределах одной вкладки | При независимом открытии страницы без меток параметров для атрибуции может не быть | [`public/landing.js`](../public/landing.js) |
| `ad_id` добавляет оператор в «Параметры URL» объявления | Без подстановки `ad_id={{ad.id}}` в данных может быть только номер связки | [Настройка объявления](runbooks/meta-ads-utm.md#как-поставить-в-ads-manager) |
| **В связке только квадратный креатив.** Вертикальный 9:16 и дизайн B в связку не входят | Если вертикальный креатив или дизайн B запустить отдельным объявлением по той же ссылке, их результаты смешаются в одном `pair_id` | навык `reverse-bundles`, шаг 8 |
| **Гипотеза связки не сверяется с гипотезой лендинга.** `planPair` не проверяет, что `hypothesis` связки равна ключу гипотезы страницы | При расхождении PostHog запишет `utm_campaign=other`. Связка всё равно посчитается по `pair_id` | [`src/bundles.mjs#L58-L69`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/bundles.mjs#L58) |
| **Разные правила формата ключа гипотезы.** Связка допускает `_` и до 63 символов, страница — только `a-z0-9-` и до 40 | Ключ с `_` или длиннее 40 символов не может совпасть с ключом страницы, поэтому кампания уйдёт как `other` | [`schemas/bundle-pair-create.input.json#L7`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/schemas/bundle-pair-create.input.json#L7), [`src/adapters/posthog/tracking.mjs#L26-L28`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/posthog/tracking.mjs#L26) |
| **Канал в ссылке публикации допускает свободный текст** (до 100 символов, кириллица, заглавные). Аналитика принимает только список | `Facebook` или `рассылка` в ссылке превратятся в `other` | [`src/core/publish.mjs#L54-L60`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/core/publish.mjs#L54) |
| **Кампания студии допускает заглавные и до 100 символов**, а в `data-utm-campaigns` попадают только `[a-z0-9_.-]{1,64}` | Кампания с заглавными или длиннее 64 символов в аналитике всегда `other`, хотя в заявке сохранится | [`src/engine.mjs#L138`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/engine.mjs#L138), [`src/build.mjs#L74-L76`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/build.mjs#L74) |
| **В Loops метки перезаписываются последней заявкой** (upsert по email) | Первый источник лида теряется, если человек оставил заявку дважды с разных ссылок | [`src/loops.mjs#L79-L80`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/loops.mjs#L79) |
| **Ревизии лендинга нет в Loops.** `landingVersion` = `<гипотеза>-<вариант>`, одинаковый у всех ревизий | Для лидов без связки не понять, какая ревизия страницы их привела | [`src/loops.mjs#L66-L78`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/loops.mjs#L66) |
| **Цифры PostHog и Loops не сойдутся.** PostHog видит посетителя только после согласия на аналитику, Loops получает метки любой заявки | В отчёте по связке лидов меньше, чем в Loops. Это не ошибка, а следствие согласий | [`public/landing.js#L197-L226`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L197) |
| **GA не видит UTM**: адрес без query, пустой referrer, в событиях меток нет | Если GA подключат, отчёт по источникам в нём будет пустым | [`public/landing.js#L229-L235`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L229), [`#L259`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/public/landing.js#L259) |
| **`data-utm-content` (`v-a`) есть на странице, но скрипт его не читает** | Мелочь: вариант всё равно известен из `data-variant` | [`src/adapters/posthog/tracking.mjs#L63`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/adapters/posthog/tracking.mjs#L63) |
| **Ссылка связки зашивает адрес на момент создания.** Если адрес лендинга изменится, старые ссылки продолжат вести на прежний адрес | Нужна новая связка и новое объявление | [`docs/runbooks/meta-ads-utm.md#L64-L66`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/docs/runbooks/meta-ads-utm.md#L64) |
| **Свойства Loops надо создать вручную до включения.** Без них Loops отклонит контакт, и посетитель увидит ошибку | Включение приёма заявок может сорваться на этом шаге | [`docs/runbooks/loops-waitlist.md#L62-L74`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/docs/runbooks/loops-waitlist.md#L62) |

Не проверено: сохраняет ли редирект Vercel `/` → `/v/<код>/` на старых страницах query-строку. В коде это явно не задано ([`src/build.mjs#L183-L189`](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/src/build.mjs#L183)).

---

# Реализованные проверки

### Событие `Lead` в Meta Pixel

- `fbq('track', 'Lead')` отправляется **только после того, как сервер подтвердил запись email**: ответ `ok` и `saved: "loops"`.
- Не отправляется при клике, при ошибке, в демо-режиме и при повторной отправке формы.
- Только при согласии на рекламу (marketing).
- Email в событие не передаётся никогда.

### Атрибуция в пределах вкладки

- Первый URL с пятью UTM и `ad_id` сохраняет имеющиеся параметры в `sessionStorage` вкладки. Сам URL может содержать любое подмножество этих параметров.
- Страницы со своими метками используют их, а страницы без меток подставляют сохранённый набор. Сохранённый набор при этом остаётся прежним.
- Идентификаторы лендинга и варианта приходят из собранной страницы. `pair_id` получается из `utm_content` подходящего формата.

### Приём заявок на lp.revrs.ai

- Страница Hub использует `/api/hub-subscribe/`. Этот маршрут ведёт в проект Hub, а `/api/subscribe` остаётся маршрутом студии.
- Рабочая конфигурация reVerse использует свою команду и свой список Loops. Условия подключения и проверка контакта описаны в [инструкции Loops](runbooks/loops-waitlist.md).
- Изменения маршрута, атрибуции и события Meta `Lead` вошли в [PR #65](https://github.com/dmitry-v-ko/GxG-landings-engine/pull/65).
