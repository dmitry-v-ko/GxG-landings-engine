import { readFileSync } from 'node:fs';

// Review fixtures only. Production themes and assets still come from a pinned profile.
export function galleryThemes() {
  const root = new URL('../../test/fixtures/profiles/clients/reverse/v1/', import.meta.url);
  const profile = JSON.parse(readFileSync(new URL('profile.json', root)));
  const themes = Object.fromEntries(['reverse', 'ember'].map(name => [name, JSON.parse(readFileSync(new URL(`../themes/${name}.json`, import.meta.url)))]));
  const paths = new Set([profile.logo.primary, profile.logo.on_dark, ...profile.images.map(image => image.path), ...Object.values(themes).flatMap(tokens => Object.values(tokens.font).flatMap(font => [font.licence.path, ...font.files.map(file => file.path)]))]);
  const assets = { logo: profile.logo, images: profile.images, files: Object.fromEntries([...paths].map(path => [path, readFileSync(new URL(path, root))])) };
  return { themes, assets };
}

function copyText(short, normal, max, mode) {
  if (mode === 'short') return short;
  if (mode === 'normal') return normal;
  return ('Предельно длинный текст без потери содержания. '.repeat(max)).slice(0, max);
}

export function sampleSection(block, manifest, copy, optional) {
  const p = block.content_schema.properties;
  const titles = { hero: 'Деньги под контролем. Жизнь — в ваших руках.', time: 'Больше места для самой жизни.', how: 'Большие планы начинаются с ясности.', intent: 'Просто скажите, что вам нужно.', features: 'Помощник для повседневных денежных дел.', control: 'Контроль остаётся у вас.', story: 'Сделано людьми, которым это было нужно.', points: 'Приватность по умолчанию.', faq: 'Давайте проясним.', lead: 'Освободите мысли для жизни.' };
  const title = copyText('Больше ясности', titles[block.type], p.title.maxLength, copy);
  let content;
  if (block.type === 'hero') {
    content = { title };
    if (optional) {
      content.description = copyText('Просто.', 'Один ясный следующий шаг. Попробуйте удобный способ организовать повседневную работу.', p.description.maxLength, copy);
      content.buttons = Array.from({ length: copy === 'limit' ? p.buttons.maxItems : 1 }, () => ({ label: copyText('Начать', 'Попробовать продукт', p.buttons.items.properties.label.maxLength, copy), action: 'lead' }));
      if (manifest.shown_fields.includes('media') && manifest.media_kinds.length) content.media = { image: manifest.media_kinds.includes('screen') ? 'hero-phone' : 'phone-in-hand' };
      if (manifest.shown_fields.includes('callouts')) content.callouts = Array.from({ length: copy === 'limit' ? p.callouts.maxItems : 2 }, () => copyText('Удобно', 'Понятный обзор на одном экране', p.callouts.items.maxLength, copy));
    }
  } else if (block.type === 'faq') {
    const item = p.items.items.properties;
    content = { title, items: Array.from({ length: copy === 'limit' ? p.items.maxItems : 2 }, () => ({ question: copyText('Как?', 'Как начать пользоваться продуктом?', item.question.maxLength, copy), answer: copyText('Легко.', 'Оставьте адрес электронной почты, чтобы получить информацию о следующих шагах.', item.answer.maxLength, copy) })) };
  } else if (block.type === 'lead') {
    content = { title, button: copyText('Отправить', 'Оставить заявку', p.button.maxLength, copy) };
    if (optional) Object.assign(content, {
      description: copyText('Начните.', 'Оставьте заявку, чтобы узнать больше о продукте.', p.description.maxLength, copy),
      email_label: copyText('Email', 'Электронная почта', p.email_label.maxLength, copy),
      consent: copyText('Согласен.', 'Согласен получать информацию о продукте по электронной почте.', p.consent.maxLength, copy),
    });
  } else if (block.type === 'features') {
    const item = p.items.items.properties;
    content = { title, items: Array.from({ length: copy === 'limit' ? p.items.maxItems : 3 }, () => ({ title: copyText('Ясность', 'Всё нужное перед глазами', item.title.maxLength, copy), description: copyText('Удобно.', 'Соберите повседневные задачи в понятный план и выберите следующий шаг.', item.description.maxLength, copy) })) };
    if (optional) content.description = copyText('Просто.', 'Меньше повседневных забот, больше внимания важному.', p.description.maxLength, copy);
  } else if (['time', 'how', 'intent', 'control'].includes(block.type)) {
    content = { title };
    if (p.description && (optional || block.content_schema.required.includes('description'))) content.description = copyText('Просто.', 'Понятный план помогает увидеть варианты. Решение о следующем шаге остаётся за вами.', p.description.maxLength, copy);
    if (p.items) content.items = Array.from({ length: copy === 'limit' ? p.items.maxItems : 3 }, () => copyText('Ваш выбор.', 'Посмотрите варианты и выберите подходящий следующий шаг.', p.items.items.maxLength, copy));
    if (p.example) content.example = copyText('Как начать?', 'Как спланировать расходы до следующего дохода?', p.example.maxLength, copy);
    if (p.response) content.response = copyText('С плана.', 'Сначала посмотрите обязательные расходы. Затем выберите, сколько оставить на остальные задачи.', p.response.maxLength, copy);
    if (optional && p.accent) content.accent = copyText('Спокойнее.', 'Больше внимания тому, что важно для вас.', p.accent.maxLength, copy);
    if (optional && p.media) content.media = { image: manifest.media_kinds.includes('screen') ? 'hero-phone' : 'night-landscape' };
  } else if (block.type === 'story') {
    const paragraph = p.columns.items.properties.paragraphs.items.properties.text;
    const columns = copy === 'limit' ? p.columns.maxItems : optional ? 2 : 1;
    const count = copy === 'limit' ? p.columns.items.properties.paragraphs.maxItems : 2;
    content = { title, columns: Array.from({ length: columns }, () => ({ paragraphs: Array.from({ length: count }, (_, index) => ({ text: copyText('Коротко.', 'Мы делаем продукт для людей, чьи деньги живут в нескольких местах сразу.', paragraph.maxLength, copy), ...(optional ? { tone: ['muted', 'text', 'accent', 'lead'][index % 4] } : {}) })) })) };
  } else if (block.type === 'points') {
    const item = p.items.items.properties;
    content = { title, items: Array.from({ length: copy === 'limit' ? p.items.maxItems : 3 }, () => ({ title: copyText('Шаг', 'Проверяйте каждый план', item.title.maxLength, copy), ...(optional ? { detail: copyText('Просто.', 'Ничего не происходит, пока вы не подтвердите действие.', item.detail.maxLength, copy) } : {}) })) };
    if (optional) Object.assign(content, {
      description: copyText('Просто.', 'Ассистент готовит и объясняет варианты, но не двигает деньги без вас.', p.description.maxLength, copy),
      accent: copyText('Решаете вы.', 'Вы решаете, что подтвердить.', p.accent.maxLength, copy),
    });
  } else throw new Error(`Gallery needs a sample for the new type ${block.type}`);
  if (optional && manifest.shown_fields.includes('eyebrow')) content.eyebrow = { hero: 'AI-ассистент для финансов · private beta', time: 'Меньше держать в голове', how: 'Как это работает', intent: 'Своими словами', features: 'Что становится проще', control: 'Ваши деньги. Ваши решения.', story: 'Наша история', points: 'Приватность и безопасность', faq: 'Вопросы и ответы', lead: 're:verse · private beta' }[block.type];
  if (optional && block.type === 'lead') content.media = { image: 'open-landscape' };
  if (optional && block.type === 'how') content.media = { image: 'connected-screens' };
  if (optional && block.type === 'intent') content.media = { image: 'restaurant-expenses' };
  if (optional && block.type === 'control') content.media = { image: 'spending-insight' };
  if (optional && block.type === 'features' && manifest.id === 'cards') for (const item of content.items) item.preview = { label: 'UPCOMING', value: 'Ближайший платёж · 120 €', primary: 'Подтвердить', secondary: 'Изменить' };
  if (optional && block.type === 'intent') content.media.companion = 'hero-phone';
  if (optional && block.type === 'control') Object.assign(content.media, { scene: 'team', scene_caption: 'THE RE:VERSE TEAM', caption: 'Подтверждение остаётся у вас' });
  if (optional && block.type === 'story') content.media = { image: 'team', caption: 'THE RE:VERSE TEAM' };
  if (optional && block.type === 'points') content.media = { image: 'secure-connection', caption: 'Подтверждение остаётся у вас' };
  if (optional && block.type === 'hero' && p.accent && manifest.shown_fields.includes('accent')) content.accent = copyText('Решаете вы.', 'Он готовит следующий шаг. Вы подтверждаете.', p.accent.maxLength, copy);
  if (optional && block.type === 'hero' && manifest.id === 'film') content.media = { image: 'brand-film', poster: 'phone-in-hand' };
  if (optional && block.type === 'lead') content.signature = 're:verse. Live by your own rules.';
  if (optional && block.type === 'features' && manifest.id === 'cards') content.caption = 'Примеры возможностей. Решения остаются за вами.';
  if (optional && block.type === 'control') {
    content.media.security = 'secure-connection';
    content.story = ['Меньше повседневной рутины — больше внимания своим планам.', 'Ассистент объясняет варианты и оставляет выбор человеку.'];
    content.privacy = { eyebrow: 'Приватность и безопасность', title: 'Доступ — с вашего разрешения.', description: 'Вы выбираете, что подключить и какие действия разрешить.', items: ['Подключайте нужные источники.', 'Управляйте разрешениями.', 'Отзывайте доступ.'] };
  }
  const options = {};
  if (optional) for (const [name, schema] of Object.entries(manifest.options.properties)) {
    if (!schema.enum) throw new Error(`Gallery needs examples for ${block.type}/${manifest.id} option ${name}`);
    options[name] = schema.enum.at(-1);
  }
  return { type: block.type, variant: manifest.id, content, options };
}
