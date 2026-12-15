# Світло · КМ Ялинкове

Графік відключень для Хмільної, черга 4.2, погода та адресні повідомлення ДТЕК.

Сайт: https://khmilna-light.yanchuk-vadim.chatgpt.site

Cloudflare Worker ES module без залежностей. Серверні маршрути та сторінка містяться у `worker/index.js`.

## Розробка

```bash
npm run dev
```

## Перевірка та збірка

```bash
node --test scripts/test-*.mjs
npm run build
npm run validate
```

`dist/` генерується й не комітиться. Конфігурація Sites — у `.openai/hosting.json`.
Публікація виконується через Sites із цієї папки; оновлення GitHub автоматично не публікує сайт.

Експортовано з опублікованої версії Sites 16, коміт `9153ce0f2dfa9a04cbcd18147e749768b00c1473`.
