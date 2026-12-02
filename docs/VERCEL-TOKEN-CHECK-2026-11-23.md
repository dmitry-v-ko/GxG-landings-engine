# Проверка деплоя из конструктора — 23 ноября 2026

Конструктор перезапущен через npm start. Локальный .env загружен; API возвращает deployReady=true. Значение токена не выводилось, права .env — 600.

Публикация запущена кнопкой «Опубликовать» в интерфейсе. Сохранён текущий выбор пользователя: budget, goals, changes, admin, savings, together, transfers. Production выключен.

- Build: 2026-11-23T11-48-28-241Z-e2fea4b6
- Deployment: dpl_FKXCgDneNcLXmuHD3Z8HNfTrHsDu
- URL: https://reverse-landing-versions-mibyi4s42-dimaaffect-3157s-projects.vercel.app
- Vercel API: readyState=READY, target=staging.
- Интерфейс: «Опубликовано на Vercel».
- В уже авторизованном Chrome открыты все семь /v/код/; title и h1 соответствуют выбранной версии.
- На budget проверена форма с адресом example.com: «Демонстрация: приём заявок пока не включён. Email никуда не отправлен».
- Скриншот: qa/vercel-token-deploy-2026-11-23-1152.jpg.

Попытка проверки через web_fetch_vercel_url отклонена автоматическим контролем, поскольку инструмент создаёт временную ссылку доступа на 23 часа. Проверка выполнена безопасным способом через существующую авторизацию Chrome, без создания ссылок доступа и изменения защиты.

Основной production-деплой не обновлялся. Исходный reverse-jtbd.md не изменялся.
