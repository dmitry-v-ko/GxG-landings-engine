# Публичный просмотр — 23 ноября 2026

По запросу пользователя открыт доступ без входа в Vercel к адресу:
https://reverse-landing-versions-dimaaffect-3157s-projects.vercel.app

Deployment: dpl_FKXCgDneNcLXmuHD3Z8HNfTrHsDu. На Preview alias добавлен alias-protection-override. Project-wide SSO не изменён: попытка общего отключения была отклонена auto-review как более широкая, чем запрос; применено исключение только для Preview alias.

Анонимные запросы Node fetch без cookies, Authorization и автоматических редиректов:
- /v/budget/ — 200, правильный title
- /v/goals/ — 200, правильный title
- /v/changes/ — 200, правильный title
- /v/admin/ — 200, правильный title
- /v/savings/ — 200, правильный title
- /v/together/ — 200, правильный title
- /v/transfers/ — 200, правильный title

Все страницы сохраняют noindex. POST /api/subscribe/ с валидными демонстрационными данными example.com возвращает 503, {"error":"demo_mode"}. Приём заявок не включался.

Для отправки использовать адрес Preview alias выше с /v/код/. Уникальный deployment hostname остаётся защищённым. Исключение действует для этого alias и последующих публикаций на нём. Для отмены: revoke alias-protection-override на том же alias.
