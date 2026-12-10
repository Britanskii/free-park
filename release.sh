#!/bin/sh
# Релиз на GitHub Pages: проверки → новая версия в ссылках (сброс кеша у пользователей) → коммит → push → ждём, пока Pages отдаст новую версию.
# Использование: ./release.sh "что изменилось"
set -eu
cd "$(dirname "$0")"
MSG=${1:?укажите описание релиза}
V=$(date +%Y%m%d%H%M%S)

node --check app.js
python3 -c "
import json
p = json.load(open('data/parkings.json')); assert len(p) == 266, len(p)
o = json.load(open('data/osm-free.json')); assert isinstance(o, list) and o
print('data ok:', len(p), '+', len(o))"
if git grep -nE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' -- '*.js' '*.html' '*.json'; then
  echo "Похоже на ключ API в файлах — релиз остановлен"; exit 1
fi

# app.js?v=… и style.css?v=… — новая версия; app.js подставляет её же в запросы data/*.json
sed -i.bak -E "s/(app\.js|style\.css)\?v=[A-Za-z0-9]+/\1?v=$V/g" index.html && rm index.html.bak
grep -q "app.js?v=$V" index.html

git add -A
git commit -m "$MSG

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
git -c credential.helper= -c credential.helper='!gh auth git-credential' push origin main

URL=https://britanskii.github.io/free-park/
for i in $(seq 1 40); do
  if curl -fsS "$URL?nocache=$V" | grep -q "app.js?v=$V"; then echo "Опубликовано: $URL (v=$V)"; exit 0; fi
  sleep 10
done
echo "Pages пока отдаёт старую версию — проверьте позже"; exit 1
