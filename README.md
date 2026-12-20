<p align="center">
  <img src="assets/genesect.png" width="92" height="92" alt="">
</p>

<h1 align="center">Genesect</h1>
<p align="center"><strong>Локальная генерация иллюстраций и видео на Windows</strong></p>
<p align="center">
  Создавайте кадры по описанию, сравнивайте LoRA и собирайте серии из персонажей и сцен.<br>
  Genesect запускает ComfyUI и собирает схему генерации за вас.
</p>

<p align="center">
  <a href="https://github.com/Keracy/genesect-releases/releases/latest/download/Genesect-Setup.exe"><img src="assets/download.svg" width="270" height="48" alt="Скачать Genesect для Windows"></a>
</p>
<p align="center">
  <a href="#установка">Установка</a> &nbsp;·&nbsp;
  <a href="#первый-кадр">Первый кадр</a> &nbsp;·&nbsp;
  <a href="#возможности">Возможности</a> &nbsp;·&nbsp;
  <a href="https://github.com/Keracy/genesect-releases/releases">Все версии</a>
</p>

![Конструктор промпта в Genesect. В центре — сгенерированный портрет Генесекта на фоне грозы](assets/workspace.png)

<details>
<summary><strong>Как получился Генесект на скриншоте</strong></summary>

| Иконка приложения | Карта глубины | Результат |
| :---: | :---: | :---: |
| ![Исходная иконка](assets/genesect.png) | ![Карта глубины Depth Anything V2](assets/depth.png) | ![Генесект на фоне грозы](assets/genesect-storm.png) |

1. Установите **WAI Illustrious XL v17**, **DWPose + Depth Anything V2** и **ControlNet Union ProMax для SDXL**.
2. В разделе **Обычная генерация** откройте **ControlNet** и включите **Применять**. Отключите подбор размера по референсу.
3. Выберите режим **Depth** и модель **Union ProMax**. Загрузите [иконку приложения](assets/genesect.png). Genesect построит карту глубины.
4. Задайте силу `1.2`, начало `0%` и конец `92%`. Вставьте промпт ниже и нажмите **Запустить**.

```text
masterpiece, best quality, anime screencap, sharp outlines, cel shading, high contrast,
(genesect:1.25), pokemon, pokemon \(creature\), shiny pokemon, red armor, glowing blue eyes, no humans,
solo, close-up, head focus, from side, looking to the left, battle stance,
storm clouds, vivid blue sky, lightning, dynamic lighting, flying debris
```

**WAI Illustrious XL v17** · 1024 × 1024 · 28 шагов · Guidance 5 · Seed `22056` · `euler_ancestral` · `normal`.

</details>

## Установка

**Система** — Windows 11 x64. Подойдёт совместимая видеокарта **NVIDIA** с драйвером для CUDA 12.8 или **AMD Radeon** с поддержкой ROCm 7.2.1.

Мастер скачает компоненты и выбранные модели через интернет. Устанавливать Python и ComfyUI вручную не нужно. Для скачивания Genesect и обновлений не требуется аккаунт GitHub.

1. Скачайте и запустите [Genesect-Setup.exe](https://github.com/Keracy/genesect-releases/releases/latest/download/Genesect-Setup.exe).
2. Проверьте, какую видеокарту определил мастер. Выберите новую папку с правом записи, например `D:\Genesect`, и нажмите **Далее**.
3. Для первого кадра оставьте **WAI Illustrious XL v17**. Внизу окна мастер покажет размер загрузки и требуемое место на диске.
4. Нажмите **Установить**. Если Windows запросит разрешение на установку системных компонентов Microsoft, подтвердите его.
5. Нажмите **Запустить** и дождитесь надписи **ComfyUI подключён** внизу боковой панели.

<details>
<summary><strong>Как выглядит выбор моделей и что можно добавить позже</strong></summary>

<p align="center"><img src="assets/installer.png" width="540" alt="Мастер установки Genesect. На шаге «Модели» выбран WAI Illustrious XL v17"></p>

| Задача | Что выбрать в мастере |
| --- | --- |
| Улучшать промпты и придумывать окружения | Одну из моделей Qwen3 с учётом видеопамяти |
| Извлекать теги из изображений | PixAI Tagger + Kaloscope |
| Переносить позу и глубину с референса | DWPose + Depth Anything V2 и ControlNet Union ProMax для SDXL |
| Создавать ролики | Подходящую модель на вкладке «Видео» |

Чтобы добавить модели позже, снова откройте установщик, укажите папку с `Genesect.exe` и нажмите **Добавить модели**. Если приложение уже открыто, обновите список в настройках.

</details>

## Первый кадр

Для этого примера достаточно **WAI Illustrious XL v17**. Откройте **Обычная генерация → Простой**, вставьте промпт, выберите квадратный формат **1:1** и нажмите **Запустить**.

```text
masterpiece, best quality, anime illustration, painterly, scenery,
black cat, golden eyes, red scarf, fluffy tail, animal focus, no humans,
sitting on a tiled rooftop, looking at viewer, wind, fluttering scarf,
seaside town, terracotta rooftops, blue ocean, sailboats, towering clouds, golden sunlight, summer
```

### Один персонаж, три окружения

В режиме **Конструктор** у базового промпта, персонажа, сцены и окружения есть отдельные поля. Для этих трёх кадров мы меняли только окружение — последнюю строку промпта.

| Побережье | Зимняя деревня | Ночной город |
| :---: | :---: | :---: |
| ![Чёрный кот на крыше над морем](assets/coast.jpg) | ![Кот на заснеженной крыше в горах](assets/snow.jpg) | ![Кот на фоне неоновых вывесок](assets/neon.jpg) |

<details>
<summary><strong>Параметры серии и ещё два варианта окружения</strong></summary>

**WAI Illustrious XL v17** · 1024 × 1024 · 28 шагов · Guidance 5 · Seed `392612` · `euler_ancestral` · `normal`. Без LoRA и Upscale.

**Зимняя деревня**

```text
snow-covered mountain village, snow on rooftops, pine trees, snowflakes, glowing windows, blue hour, winter
```

**Ночной город**

```text
futuristic city, skyscrapers, glowing neon signs, pink and turquoise reflections, rainy night, cyberpunk
```

</details>

## Возможности

| Инструмент | Что с ним можно сделать |
| --- | --- |
| **Проекты и библиотека** | Сохранить персонажей, стили, сцены и окружения для повторного использования. У каждого проекта свои вкладки и библиотека. |
| **Рандомайзер** | Выбрать несколько персонажей и сцен, задать варианты разрешения и собрать серию случайных сочетаний. |
| **Тест LoRA** | Сравнить разные веса и сочетания LoRA с контрольным кадром. |
| **ControlNet** | Задать позу по референсу, поправить точки OpenPose вручную и добавить карту глубины. |
| **Локальная LLM** | Улучшить промпт или придумать новую сцену по своим пожеланиям. |
| **Animadex** | Найти персонажа или художника и добавить карточку в библиотеку проекта. |
| **Хаб моделей** | Искать чекпоинты и LoRA на Civitai и Hugging Face, выбирать версии и устанавливать совместимые файлы SafeTensors. |
| **Галерея и Upscale** | Добавить удачные кадры в избранное, повторить генерацию или увеличить разрешение. |
| **Видео** | Создать ролик по тексту или исходному изображению с помощью LTX-Video или Wan 2.2. |

### Из картинки в промпт

Откройте **Теггер** и вставьте изображение через **Ctrl+V** или выберите его из галереи. Оставьте нужные теги и нажмите **Создать генерацию**. Например, у кадра с побережьем можно сохранить `black cat` и `red scarf`, а `ocean` и `sailboat` заменить новым описанием места.

![Теггер распознал на иллюстрации чёрного кота, красный шарф, море и парусники](assets/tagger.png)

## Обновления и помощь

По умолчанию Genesect проверяет обновления при запуске. Нажмите на номер версии в боковой панели или откройте **Настройки → Обновления приложения**, чтобы выбрать стабильный или бета-канал, прочитать список изменений и запустить проверку вручную.

<details>
<summary><strong>Куда положить свои модели?</strong></summary>

Откройте папку Genesect. Чекпоинты положите в `Backend\ComfyUI\models\checkpoints`, а LoRA — в `AI_Models\LoRA`. В настройках нажмите **Обновить**.

</details>

<details>
<summary><strong>Что делать, если загрузка при установке прервалась?</strong></summary>

Снова запустите мастер и укажите прежний путь или папку `Genesect.installing`. Мастер проверит уже скачанные файлы и предложит продолжить установку.

</details>

[Скачать последнюю версию](https://github.com/Keracy/genesect-releases/releases/latest/download/Genesect-Setup.exe) · [История выпусков](https://github.com/Keracy/genesect-releases/releases)
