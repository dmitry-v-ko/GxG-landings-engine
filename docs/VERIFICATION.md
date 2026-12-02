# Проверка Re:verse Landing Studio

Дата: 23 ноября 2026, Europe/Belgrade.

## Итог

- 17/17 функциональных тестов: `npm test`, exit 0.
- CSV: 7 валидных версий, `npm run check`, exit 0.
- Финальная сборка: `builds/2026-11-23T10-06-18-691Z-018cfbd3`, exit 0.
- `node --check` для src/*.mjs, studio/studio.js, public/landing.js — без синтаксических ошибок.
- Исходный GitHub-клон: `git -C reference status --short` пустой. Исходный JTBD не менялся.

## Браузер

Проверены редактор и лендинг при ширине 390 и 1440 px: document scrollWidth равен innerWidth, без горизонтального переполнения всей страницы. Таблица на узком экране прокручивается внутри своего контейнера. Скриншоты: `qa/studio-390.jpg`, `qa/studio-1440.jpg`, `qa/landing-390.jpg`, `qa/landing-1440.jpg`.

Пройдены выбор двух версий budget/goals → сборка → две локальные ссылки; редактирование заголовка goals → сохранение CSV → обновлённый предпросмотр. Проверены вкладка блоков и доступность управляющих элементов. Ошибок в browser console не обнаружено. Подписи полей, native email/required validation, видимый keyboard focus и reduced-motion предусмотрены.

До включения demoMode проверен локальный путь CTA → email → согласие → сохранение тестовой заявки. Интерфейс явно показал локальное сохранение, никаких сообщений людям не отправляли. После выбора пользователем предпросмотра включён demoMode: клиент не отправляет форму, локальный и размещённый обработчики блокируют приём. Регрессионный тест подтверждает 503 demo_mode даже при заданном webhook. Проверка локального API: 503 + {"error":"demo_mode"}.

## Независимое ревью

Исправлены и воспроизведены тестами: потеря dirty-state при изменении текста во время сохранения; конкурирующие сборки при одновременных запросах; загрузка текущих CSS/JS исторической сборкой; запрет шрифтов sandbox-preview из-за opaque Origin. Отдельно проверены CSV quotes/multiline, XSS-экранирование, пути, дубликаты, неизвестные версии/блоки, stale revisions, недоступность служебных файлов, отказ webhook, ошибочный Vercel build.

## Lighthouse

Lighthouse 13.6.0, локальный Chrome, mobile throttling, URL:
`http://127.0.0.1:4317/builds/2026-11-23T09-59-43-102Z-46a4efa9/v/budget/`.

| Метрика | Результат |
| --- | ---: |
| Performance | 100 |
| Accessibility | 100 |
| Best practices | 100 |
| SEO | 63 |
| FCP | 0.8 s |
| LCP | 1.8 s |
| TBT | 0 ms |
| CLS | 0.034 |

Отчёт `qa/lighthouse-mobile-final.json`. SEO снижен намеренным noindex у демо; единственная непрошедшая SEO-проверка — is-crawlable. Первоначальный best-practices 96 вызван пропорциями footer-logo; исправлено, повторный аудит 100. Последующие изменения ограничены блокировкой приёма заявок и настройкой demoMode; разметка и стили измеренного лендинга те же. Это лабораторное измерение, не полевые Core Web Vitals и не измеренная конверсия. Автоматическая accessibility-оценка не заменяет полный аудит.

## Vercel

Проект `reverse-landing-versions` / `prj_JfsmXhVbkE2APeauUJVriWPY8Id6`, team `team_iQPYv8IY7Ydn3VuT6EZlagWA`.

Финальный staging deployment: `dpl_CdSf2V3HaJN2KNGmoV3vnoZHVnzj`, состояние **READY**.

[Открыть демонстрационный лендинг](https://reverse-landing-versions-l8j6bjnff-dimaaffect-3157s-projects.vercel.app/v/budget/).

Стабильный staging alias: `https://reverse-landing-versions-dimaaffect-3157s-projects.vercel.app`.

Проверено через авторизованный Vercel fetch: финальный budget HTTP 200, data-preview=true. На предыдущем staging-пакете той же структуры goals/transfers HTTP 200, неизвестная версия HTTP 404, GET /api/subscribe HTTP 405. Пакет содержит 7 версий. Внешний POST с email не отправлялся.

Первая публикация без target неожиданно получила production alias нового проекта (`reverse-landing-versions.vercel.app`); существующих сайтов в этом проекте не было. Следующие публикации явно использовали staging; движок исправлен и тест требует target=staging по умолчанию. Protection оставлена: Vercel Authentication. Для просмотра может понадобиться вход владельца в Vercel.

## Что не подключено

- Приём реальных заявок выключен по прямому указанию пользователя.
- GA4 ID не задан; внешнее получение событий не проверено, конверсия не измерена.
- Для автономного запуска локального deploy нужен VERCEL_TOKEN в окружении; текущие публикации сделаны через подключённый Vercel MCP. Сам Vercel API pipeline проверен тестом с подменой внешнего транспорта; реальные source upload/build/READY проверены через MCP.
- GitHub Actions workflow подготовлен, но GitHub source repository, secrets и CI не подключались. Production pipeline/merge не выполнялись.
- Локальная история операций записывается в state/history.jsonl; список в интерфейсе показывает операции текущего запуска сервера.
