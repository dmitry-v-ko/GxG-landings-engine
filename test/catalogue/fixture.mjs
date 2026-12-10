import { readFileSync } from 'node:fs';

export function fixture() {
  const font = { family: 'Geist', files: [{ path: 'fonts/geist/cyrillic.woff2', weight: 400 }], licence: { id: 'OFL-1.1', path: 'fonts/geist/OFL.txt' } };
  return {
    tracking: {
      host: 'https://eu.i.posthog.com', projectKey: 'phc_fixture',
      client_id: 'example', hypothesis_key: 'example', build_id: 'build-test', intent_id: 'intent-test',
      ab: false, theme: 'example', environment: 'local',
    },
    tokens: {
      color: { background: '#ffffff', surface: '#f0f0f0', text: '#161616', muted: '#444444', accent: '#1544bb', on_accent: '#ffffff', border: '#767676' },
      font: { heading: structuredClone(font), body: structuredClone(font) },
      radius: { sm: '4px', md: '8px', lg: '16px', button: '8px' },
    },
    assets: {
      images: [{ id: 'product', path: 'images/product.svg', kind: 'wide', alt: 'Product overview' }],
      logo: { primary: 'logo/mark.svg', alt: 'Example' },
      files: {
        'fonts/geist/cyrillic.woff2': readFileSync(new URL('./fixtures/cyrillic.woff2', import.meta.url)),
        'fonts/geist/OFL.txt': readFileSync(new URL('./fixtures/OFL.txt', import.meta.url)),
        'images/product.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#1544bb"/></svg>'),
        'logo/mark.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></svg>'),
      },
    },
    page: {
      key: 'a', locale: 'ru', seo: { title: 'Example', description: 'A useful product' },
      sections: [
        { type: 'hero', variant: 'center', content: { title: 'Удобный продукт', description: 'Helpful description', buttons: [{ label: 'Join', action: 'lead' }], media: { image: 'product' } } },
        { type: 'faq', variant: 'accordion', content: { title: 'Questions', items: [{ question: 'How?', answer: 'Simply.' }] } },
        { type: 'lead', variant: 'form', content: { title: 'Join us', button: 'Subscribe' } },
      ],
    },
  };
}
