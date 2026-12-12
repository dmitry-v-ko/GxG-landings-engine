import { readFileSync } from 'node:fs';
import { fixture } from '../../test/catalogue/fixture.mjs';

// Review fixtures only. Production themes and assets still come from a pinned profile.
export function galleryThemes() {
  const { tokens, assets } = fixture();
  assets.files['fonts/geist/latin.woff2'] = readFileSync(new URL('../../test/catalogue/fixtures/latin.woff2', import.meta.url));
  for (const font of Object.values(tokens.font)) font.files.push({ path: 'fonts/geist/latin.woff2', weight: 400 });
  delete assets.logo;
  assets.images.push({ id: 'phone', path: 'images/phone.svg', kind: 'screen', alt: 'Locally drawn example phone screen' });
  assets.files['images/phone.svg'] = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 400"><rect width="220" height="400" rx="12" fill="#e8eeff"/><rect x="20" y="40" width="180" height="100" rx="8" fill="#1544bb"/><path d="M20 180h180M20 220h140M20 260h160" stroke="#444" stroke-width="8"/></svg>');
  const dark = structuredClone(tokens);
  dark.color = { background: '#10121a', surface: '#1c2130', text: '#ffffff', muted: '#c8cddd', accent: '#ffd17a', on_accent: '#161616', border: '#959db1' };
  return { themes: { light: tokens, dark }, assets };
}

function copyText(short, normal, max, mode) {
  if (mode === 'short') return short;
  if (mode === 'normal') return normal;
  return ('Предельно длинный текст без потери содержания. '.repeat(max)).slice(0, max);
}

export function sampleSection(block, manifest, copy, optional) {
  const p = block.content_schema.properties;
  const title = copyText('Продукт', 'Понятный продукт для ежедневных задач', p.title.maxLength, copy);
  let content;
  if (block.type === 'hero') {
    content = { title };
    if (optional) {
      content.description = copyText('Просто.', 'Один ясный следующий шаг. Попробуйте удобный способ организовать повседневную работу.', p.description.maxLength, copy);
      content.buttons = Array.from({ length: copy === 'limit' ? p.buttons.maxItems : 1 }, () => ({ label: copyText('Начать', 'Попробовать продукт', p.buttons.items.properties.label.maxLength, copy), action: 'lead' }));
      if (manifest.shown_fields.includes('media') && manifest.media_kinds.length) content.media = { image: manifest.media_kinds.includes('screen') ? 'phone' : 'product' };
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
  } else throw new Error(`Gallery needs a sample for the new type ${block.type}`);
  const options = {};
  if (optional) for (const [name, schema] of Object.entries(manifest.options.properties)) {
    if (!schema.enum) throw new Error(`Gallery needs examples for ${block.type}/${manifest.id} option ${name}`);
    options[name] = schema.enum.at(-1);
  }
  return { type: block.type, variant: manifest.id, content, options };
}
