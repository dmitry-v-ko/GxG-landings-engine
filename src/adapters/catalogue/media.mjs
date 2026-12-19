import { invalid } from './checks/schema.mjs';

// Called after checkPage; every returned URL names a file emitted by the asset build.
export function resolveSectionMedia(section, assets, base) {
  const refs = section.content.media;
  if (!refs) return null;
  if (!/^\/(?:assets|_assets\/[a-f0-9]{64})$/.test(base)) invalid('media', 'expected an emitted local asset base');
  function resolve(id) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) invalid('media', 'expected a validated asset ID');
    const asset = assets.images.find(image => image.id === id);
    if (!asset || !/^[a-zA-Z0-9_/-]+\.[a-zA-Z0-9]+$/.test(asset.path) || asset.path.startsWith('/') || !Object.hasOwn(assets.files, asset.path)) invalid('media', 'asset must name an emitted local file');
    return { ...asset, src: `${base}/${asset.path}` };
  }
  const media = resolve(refs.image);
  for (const key of ['poster', 'companion', 'scene', 'security']) if (refs[key]) media[key] = resolve(refs[key]);
  return media;
}
