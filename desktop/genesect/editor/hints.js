const hints = {
  guidance:
    'Чем выше Guidance, тем строже модель следует промпту. Слишком высокое значение может исказить детали. Для начала оставьте значение по умолчанию.',
  sceneGuidance:
    'Задаёт, насколько строго модель следует промпту этой сцены. Оставьте поле пустым, чтобы использовать общее значение Guidance.',
  seed: 'Seed задаёт начальный шум. С тем же числом, промптом и настройками проще повторить результат. Оставьте поле пустым для случайного варианта.',
  seriesSeed:
    'Введите Seed из готового кадра, чтобы повторить его с тем же промптом и настройками. В серии это число влияет только на первый кадр. Оставьте поле пустым для случайного выбора.',
  labSeed:
    'Все варианты начинают с одного и того же шума, чтобы было легче сравнить действие LoRA. Если поле пустое, программа выберет одно случайное число на весь тест.',
  lora: 'LoRA — дополнение к модели, которое помогает воспроизвести стиль, персонажа или эффект. Чем больше вес LoRA, тем заметнее её влияние.',
  control:
    'ControlNet помогает повторить позу или расположение объектов с другого изображения. Выберите OpenPose для позы или Depth для глубины сцены.',
  negative:
    'Опишите, чего не должно быть в кадре. Например, добавьте «blurry, watermark», чтобы уменьшить размытие и избежать водяных знаков. Работает не во всех моделях.',
  base: 'Эта часть описания добавляется в начало промпта. Сюда удобно вынести общие требования к кадрам, например освещение и стиль рисунка.',
  inpaint:
    '«Полный» — отредактируйте исходный промпт и уберите лишние детали сцены. «Отдельный» — опишите только то, что должно появиться под маской. Модель получит только выбранный текст. Если исходного промпта нет, сразу откроется «Отдельный».',
  characterBase:
    'Краткое описание персонажа для повторных упоминаний в сцене. Если оставить поле пустым, программа подставит имя персонажа.',
};

let hintId = 0;
export function mountHints(root) {
  for (const caption of root.querySelectorAll('[data-hint]')) {
    const tip = document.createElement('span');
    tip.id = 'parameterHint' + ++hintId;
    tip.className = 'hintPopup';
    tip.setAttribute('role', 'tooltip');
    tip.popover = 'hint';
    if (tip.popover !== 'hint') tip.popover = 'auto';
    tip.textContent = hints[caption.dataset.hint];
    // Clicking the explanation inside a collapsible heading must leave it open.
    tip.onclick = (event) => event.preventDefault();

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hintButton';
    button.textContent = '?';
    button.setAttribute('aria-label', 'Подсказка «' + caption.textContent.trim() + '»');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', tip.id);
    button.setAttribute('interestfor', tip.id);
    button.setAttribute('popovertarget', tip.id);
    button.setAttribute('popovertargetaction', 'show');
    tip.ontoggle = () => button.setAttribute('aria-expanded', String(tip.matches(':popover-open')));
    caption.after(button, tip);
  }
}
