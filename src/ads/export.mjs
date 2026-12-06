import { mkdir, writeFile, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { escapeHTML as esc } from '../engine.mjs';
import { META_FIELDS, toCSV } from './schema.mjs';
import { FORMATS } from './formats.mjs';
import { manifests } from './store.mjs';

async function latest(store) {
  const selected=new Map();
  for (const manifest of await manifests(store)) selected.set(manifest.code,manifest);
  return [...selected.values()];
}
export async function exportAds(store) {
  const rows=[];
  for (const manifest of await latest(store)) for (const output of manifest.outputs.filter(o => o.type==='png')) rows.push({code:manifest.code,format:output.format,...Object.fromEntries(Object.entries(META_FIELDS).map(([key,label]) => [label,manifest.meta[key]])),image_key:output.key});
  return toCSV(rows,['code','format',...Object.values(META_FIELDS),'image_key']);
}

export async function buildGallery(store,directory) {
  const selected=await latest(store);
  if (!selected.length) throw Error('gallery: no completed renders');
  // Never copy a store directory: only these explicitly projected public fields cross the boundary.
  const images=[],sections=[];
  for (const manifest of selected) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(manifest.code) || !/^[a-z0-9-]+$/.test(manifest.template)) throw Error('gallery: invalid identifier');
    const cards=[];
    for (const output of manifest.outputs) {
      if (!FORMATS[output.format] || !['png','jpeg'].includes(output.type)) throw Error('gallery: invalid output format');
      const ext=output.type==='jpeg' ? 'jpg' : 'png', filename=`${manifest.code}-${output.format}.${ext}`;
      const bytes=await store.get(output.key); if (!bytes) throw Error('gallery: missing creative');
      images.push({filename,bytes});
      const label=`${FORMATS[output.format].label} · ${output.type==='jpeg' ? 'JPEG' : 'PNG'}`;
      cards.push(`<figure><a href="${filename}" download><img src="${filename}" alt="${esc(manifest.template)} · ${label}" width="1080" height="${FORMATS[output.format].height}"></a><figcaption>${label}</figcaption></figure>`);
    }
    const provenance=manifest.backgroundProvenance;
    const source=provenance.source === 'reverse-landing' ? `reverse-landing · ${provenance.assetPath} · ${provenance.commit}` : provenance.source === 'generated' ? `generated · ${provenance.model}` : provenance.source;
    const meta=Object.entries(META_FIELDS).map(([key,label]) => `<dt>${label}</dt><dd>${esc(manifest.meta[key])}</dd>`).join('');
    sections.push(`<section><h2>${esc(manifest.template)}</h2><dl>${meta}</dl><p class="provenance">${esc(source)} · ${esc(provenance.license)}</p><div class="images">${cards.join('')}</div></section>`);
  }
  const html=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>ReVerse</title><style>
*{box-sizing:border-box}body{margin:0;background:#070c10;color:#e8eef2;font:16px/1.5 system-ui,sans-serif}main{max-width:1500px;margin:auto;padding:24px}h1{font-size:32px;font-weight:500}h2{color:#9cc3d9;font-weight:500}section{margin:40px 0 72px}dl{max-width:800px;margin-bottom:16px}dt{font-size:12px;color:#9cc3d9;margin-top:16px}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.provenance{font-size:12px;color:#9cc3d9;overflow-wrap:anywhere}.images{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px}figure{margin:0}img{width:100%;height:auto;display:block;border:1px solid #23333e}figcaption{padding:8px 0;color:#9cc3d9;font-size:14px}a:focus-visible{outline:3px solid #9cc3d9;outline-offset:4px}@media(max-width:700px){main{padding:16px}.images{grid-template-columns:1fr;gap:28px}}
</style></head><body><main><h1>ReVerse</h1>${sections.join('')}</main></body></html>`;
  if (/<script|<form|analytics|AD_|OPENROUTER|X-Amz-|https?:\/\/|[\w.+-]+@[\w.-]+/i.test(html)) throw Error('gallery: forbidden public content');
  const stat=await lstat(directory).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || (await readdir(directory)).length)) throw Error('gallery: destination must be a new or empty directory');
  await mkdir(directory,{recursive:true});
  for (const image of images) await writeFile(path.join(directory,image.filename),image.bytes,{flag:'wx'});
  await writeFile(path.join(directory,'index.html'),html,{flag:'wx'});
  return {directory,images:images.length};
}
