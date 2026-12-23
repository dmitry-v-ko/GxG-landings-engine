import { ajv, invalid, validate, profileSchema } from './schema.mjs';

const slug = { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', maxLength: 40 };
const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const assetsValidator = ajv.compile({
  type: 'object', additionalProperties: false, $defs: profileSchema.$defs,
  properties: { images: profileSchema.properties.images, logo: profileSchema.properties.logo, files: { type: 'object' } },
});
const pageValidator = ajv.compile({
  type: 'object', additionalProperties: false, required: ['locale', 'seo', 'sections'],
  properties: {
    key: slug, layout: { const: 'landing' }, theme: slug,
    locale: { type: 'string', pattern: '^[a-z]{2}(-[A-Z]{2})?$' },
    footer: { type: 'object', additionalProperties: false, required: ['contact', 'copyright', 'columns'], properties: { contact: text(120), copyright: text(160), columns: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'object', additionalProperties: false, required: ['title', 'text'], properties: { title: text(80), text: text(600) } } } } },
    seo: { type: 'object', additionalProperties: false, required: ['title', 'description'], properties: { title: text(200), description: text(500) } },
    sections: { type: 'array', minItems: 2, maxItems: 20, items: {
      type: 'object', additionalProperties: false, required: ['type', 'variant', 'content'],
      properties: { type: slug, variant: slug, content: { type: 'object' }, options: { type: 'object' } },
    } },
  },
});

export function checkPage({ page, assets = {} }, blocks) {
  validate(pageValidator, page, 'page');
  validate(assetsValidator, assets, 'assets');
  let headings = 0;
  for (const [index, section] of page.sections.entries()) {
    const field = `page/sections/${index}`;
    const block = blocks.find(b => b.type === section.type);
    if (!block) invalid(`${field}/type`, 'unknown section type');
    const variant = block.variants.find(v => v.id === section.variant);
    if (!variant) invalid(`${field}/variant`, 'unknown variant');
    validate(ajv.compile(block.content_schema), section.content, `${field}/content`);
    validate(ajv.compile(variant.options), section.options ?? {}, `${field}/options`);
    for (const key of Object.keys(section.content)) if (!variant.shown_fields.includes(key)) invalid(`${field}/content/${key}`, 'variant does not show this field');
    if (section.content.media) {
      const media = assets.images?.find(image => image.id === section.content.media.image);
      if (!media) invalid(`${field}/content/media/image`, 'unknown profile image id');
      if (!variant.media_kinds.includes(media.kind)) invalid(`${field}/content/media/kind`, `variant does not accept ${media.kind}`);
      for (const [key, kinds] of Object.entries({ poster: ['wide', 'square'], companion: ['screen'], scene: ['wide'], security: ['screen'] })) {
        const id = section.content.media[key];
        if (!id) continue;
        const image = assets.images?.find(image => image.id === id);
        if (!image) invalid(`${field}/content/media/${key}`, 'unknown profile image id');
        if (!kinds.includes(image.kind)) invalid(`${field}/content/media/${key}`, `invalid ${key} media kind`);
      }
    }
    if (section.type === 'control' && Boolean(section.content.privacy) !== Boolean(section.content.media?.security)) invalid(`${field}/content/privacy`, 'privacy copy and its security screen must be supplied together');
    const anchor = section.options?.anchor;
    if (anchor && page.sections.some(other => other !== section && (other.type === anchor || other.options?.anchor === anchor))) invalid(`${field}/options/anchor`, 'anchor duplicates another section id');
    headings += variant.h1_count;
  }
  if (page.sections[0].type !== 'hero') invalid('page/sections', 'hero must be first');
  if (page.sections.at(-1).type !== 'lead') invalid('page/sections', 'lead must be last');
  if (page.sections.filter(s => s.type === 'hero').length !== 1) invalid('page/sections', 'exactly one hero / h1 is required');
  if (page.sections.filter(s => s.type === 'lead').length !== 1) invalid('page/sections', 'exactly one lead is required');
  if (headings !== 1) invalid('page/sections', 'exactly one h1 is required');
}
