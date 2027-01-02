Project: vezdepost
Document: design-spec

# Ссылка «Исходный код» на app.vezdepost.ru (WOK-1227)

Размер: малая. Важная: нет.

**Сейчас.** Ссылка в приложении есть, адрес берётся из `SOURCE_CODE_URL`. В `docker-compose.override.yaml` переменной нет, поэтому ссылка скрыта.

**Что меняется.** В `environment` сервиса `postiz` появляется `SOURCE_CODE_URL`. По умолчанию это `https://github.com/FedrBodr/vezdepost/tree/prod`, другое значение можно задать в `.env` сервера.

**Почему ветка, а не коммит.** Ветка `prod` выкладывается сама, расхождение с работающей версией обычно длится, пока собирается и ставится образ. Compose не знает коммит. Точный адрес можно получить без правки `deploy/autodeploy.sh`, если записывать его в образ при сборке, но для этого надо менять `Dockerfile.vezdepost` и `vezdepost-image.yml`. В эту задачу это не входит.

**Тест.** `deploy/production-config.spec.ts`: строка с адресом по умолчанию есть в override.

**Не меняется:** код приложения, `docker-compose.yaml` для своих установок, скрипт выкладки.
