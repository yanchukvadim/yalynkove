# Ялинкове

Проєкти котеджного містечка КМ Ялинкове.

| Папка | Проєкт | Сайт |
| --- | --- | --- |
| `svitlo/` | Графіки відключень та погода | https://khmilna-light.yanchuk-vadim.chatgpt.site |

Нові проєкти додаються в окремих папках поруч із `svitlo/`.

## Codex

GitHub інтеграція ChatGPT/Codex підключена до акаунта `yanchukvadim` із доступом до всіх репозиторіїв. Паролі та токени в коді не зберігаються.

Приклад запиту: «Онови `yanchukvadim/yalynkove`: перенеси актуальний код сайту Світло в `svitlo/`».

Оновлення GitHub саме по собі не публікує нову версію сайту.

## Перевірка

```bash
cd svitlo
node --test scripts/test-*.mjs
npm run build
npm run validate
```
