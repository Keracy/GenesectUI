<p align="center">
  <img src="assets/genesect.png" width="72" alt="">
</p>

<h1 align="center">GenesectUI</h1>

<p align="center">
  <strong>Локальная генерация иллюстраций и видео на Windows</strong><br>
  Опишите кадр своими словами или соберите его из карточек персонажа, сцены, окружения и стиля.
</p>

<p align="center">
  <a href="https://github.com/Keracy/GenesectUI/releases/latest/download/Genesect-Setup.exe"><img src="assets/download.svg" width="270" height="48" alt="Скачать Genesect для Windows"></a>
</p>

<p align="center">
  <a href="installer/README.md">Установка и выбор моделей</a> ·
  <a href="https://github.com/Keracy/GenesectUI/releases">Все версии</a> ·
  <a href="#исходный-код">Исходный код</a>
</p>

![Конструктор Genesect. Героиня в маске идёт по мокрой улице между неоновыми вывесками и фонарями](assets/workspace.png)

<p align="center"><sub>«За огоньком» · WAI Illustrious XL v17 · Аниме 90-х · 1824 × 1536</sub></p>

## Одна героиня, шесть окружений

Мира читает на скамейке. В этой серии меняется только место. **Рандомайзер** выбирает для каждого кадра одну из карточек окружения.

![Рандомайзер с одной героиней, сценой чтения и шестью окружениями. В предпросмотре зимний лес](assets/randomizer.png)

<p align="center">
  <img src="assets/canyon.jpg" width="32%" alt="Мира в каньоне">
  <img src="assets/glasshouse.jpg" width="32%" alt="Мира в оранжерее">
  <img src="assets/orbit.jpg" width="32%" alt="Мира на орбитальной станции">
  <br>
  <img src="assets/plaza.jpg" width="32%" alt="Мира на ночной площади">
  <img src="assets/cave.jpg" width="32%" alt="Мира в светящемся гроте">
  <img src="assets/winter.jpg" width="32%" alt="Мира в зимнем лесу">
</p>

## Один сюжет, 25 стилей

Посмотрите, как один и тот же кадр выглядит в акварели, пиксель-арте или ар-нуво. В библиотеке проекта можно менять готовые стили и сохранять свои.

![Выбор стиля с примерами одной сцены у горного озера. Выбран ар-нуво](assets/styles.png)

## Из картинки в промпт

**Теггер** нашёл поезд, арочный мост, снег и закат. Оставьте поезд и мост, замените зиму на лето — и у вас уже есть основа для новой сцены.

![Теггер Genesect распознаёт детали иллюстрации с поездом в заснеженных горах](assets/tagger.png)

---

<p align="center">
  <strong>Windows 11 x64 · NVIDIA или AMD</strong><br>
  Установщик настроит ComfyUI и скачает выбранные модели.<br><br>
  <a href="https://github.com/Keracy/GenesectUI/releases/latest/download/Genesect-Setup.exe"><strong>Скачать Genesect</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/Keracy/GenesectUI/releases">История версий</a>
</p>

## Исходный код

Ветка `main` содержит исходники Genesect, включая тестовые версии. Для новых выпусков выберите нужную версию в [Releases](https://github.com/Keracy/GenesectUI/releases) и скачайте **Source code (zip)**. Исходники двух выпусков до переименования доступны отдельно — [0.2.4](https://github.com/Keracy/GenesectUI/tree/a37060ae4873da16b489a3b007811a9b417a934b) и [0.2.5-beta.1](https://github.com/Keracy/GenesectUI/tree/d194ed796962acfb7e5a783545476e98024918cc).

| Компонент | В репозитории |
|---|---|
| Интерфейс и редактор | [desktop/genesect](desktop/genesect) |
| Окно приложения на Tauri | [desktop/src-tauri](desktop/src-tauri) |
| Локальный сервер и связь с ComfyUI | [genesect_server.py](desktop/genesect_server.py) и [comfy_backend.py](comfy_backend.py) |
| Установщик и выпуск обновлений | [installer](installer) и [инструкция по выпускам](installer/RELEASES.md) |

Для разработки на Windows понадобятся Node.js, Rust, инструменты сборки MSVC и рабочая среда Genesect. Python, ComfyUI и модели устанавливаются через [мастер установки](installer/README.md). Используйте отдельную копию установки для разработки. Поместите в её корень файлы из архива исходников той же версии, затем запустите `Genesect-Dev.cmd`. Команда `desktop\build.cmd` собирает приложение.
