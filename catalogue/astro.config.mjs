export default {
  output: 'static',
  build: { inlineStylesheets: 'never' },
  // Preserve animation-timeline longhands: merging view() into animation is not browser-compatible.
  vite: { build: { cssMinify: false } },
  image: { service: { entrypoint: 'astro/assets/services/noop' } },
};
