import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { hash } from '../engine.mjs';
import { localAsset } from './templates.mjs';

const MAX_BYTES=20*1024*1024;
function imageType(bytes) {
  if (!bytes.length || bytes.length > MAX_BYTES) throw Error('background: image size must be 1–20 MiB');
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return ['png','image/png'];
  if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return ['jpg','image/jpeg'];
  if (bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP') return ['webp','image/webp'];
  throw Error('background: expected PNG, JPEG or WebP bytes');
}
export function validateProvenance(p) {
  if (!p || !p.source || !p.license || !Number.isFinite(Date.parse(p.retrievedAt))) throw Error('background provenance: source, license and retrieval date required');
  if (p.commercialUse !== true) throw Error('background provenance: commercialUse must be true');
  if (p.source === 'reverse-landing') {
    if (!/^public\/assets\/[a-zA-Z0-9_.-]+$/.test(p.assetPath) || !/^[a-f0-9]{7,40}$/.test(p.commit) || p.license !== "brand's own asset") throw Error('background provenance: brand asset path, commit and license required');
  } else {
    if (!/^https:\/\//.test(p.licenseUrl || '')) throw Error('background provenance: licenseUrl required');
    if (p.source === 'generated') { if (p.provider !== 'OpenRouter' || !p.model || !p.prompt) throw Error('background provenance: provider, model and prompt required'); }
    else if (p.source !== 'Unsplash') throw Error('background provenance: unknown stock source');
  }
}
async function boundedBody(response) {
  if (Number(response.headers.get('content-length')) > MAX_BYTES) throw Error('background: response too large');
  const chunks=[]; let length=0;
  for await (const chunk of response.body) { length+=chunk.length; if (length > MAX_BYTES*1.5) throw Error('background: response too large'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
export async function resolveBackground(row,{root,store,env=process.env,fetchImpl=fetch}) {
  if (row.background_asset.startsWith('backgrounds/')) {
    if (!/^backgrounds\/[a-f0-9]{64}\.(png|jpg|webp)$/.test(row.background_asset)) throw Error('background_asset: invalid key');
    const sidecar=await store.get(row.background_asset.replace(/\.[^.]+$/,'.json'));
    if (!sidecar) throw Error('background provenance: missing sidecar');
    let provenance; try { provenance=JSON.parse(sidecar); } catch { throw Error('background provenance: invalid JSON'); }
    validateProvenance(provenance);
    const bytes=await store.get(row.background_asset);
    if (!bytes) throw Error('background_asset: missing bytes');
    const [ext,mime]=imageType(bytes);
    if (row.background_asset !== `backgrounds/${hash(bytes)}.${ext}`) throw Error('background_asset: hash mismatch');
    return {key:row.background_asset,provenance,dataUrl:`data:${mime};base64,${bytes.toString('base64')}`};
  }
  let bytes,provenance;
  if (row.background_source === 'reverse-landing') {
    const catalog=JSON.parse(await readFile(path.join(root,'data/ads-backgrounds.json'),'utf8'));
    const entry=catalog.find(e => e.id === row.background_asset);
    if (!entry) throw Error('background_asset: unknown brand catalog entry');
    provenance={...entry.provenance}; validateProvenance(provenance);
    bytes=await localAsset(root,provenance.assetPath);
  } else if (row.background_source === 'clipart') {
    const catalog=JSON.parse(await readFile(path.join(root,'data/ads-clipart.json'),'utf8'));
    const entry=catalog.find(e => e.id === row.background_asset);
    if (!entry) throw Error('background_asset: unknown clipart catalog entry');
    provenance={source:entry.source,license:entry.license,licenseUrl:entry.licenseUrl,attribution:entry.attribution,commercialUse:entry.commercialUse,retrievedAt:new Date().toISOString()};
    validateProvenance(provenance);
    let url; try { url=new URL(entry.url); } catch { throw Error('clipart catalog: invalid URL'); }
    if (url.protocol !== 'https:' || url.hostname !== 'images.unsplash.com' || url.username || url.password || url.hash) throw Error('clipart catalog: only images.unsplash.com is allowed');
    try {
      const response=await fetchImpl(url.href,{redirect:'error',signal:AbortSignal.timeout(60000)});
      if (!response.ok) throw Error('status');
      bytes=await boundedBody(response);
    } catch { throw Error('clipart background fetch failed'); }
  } else if (row.background_source === 'generated') {
    for (const name of ['OPENROUTER_API_KEY','AD_IMAGE_MODEL','AD_IMAGE_LICENSE','AD_IMAGE_LICENSE_URL']) if (!env[name]) throw Error(`Missing ${name}`);
    if (env.AD_IMAGE_COMMERCIAL_USE !== 'true') throw Error('AD_IMAGE_COMMERCIAL_USE: confirm the selected model license before generation');
    const prompt=`Idea: ${row.background_prompt}\nStyle: atmospheric photographic background. Format: vertical 9:16, at least 1080x1920. Text: none. Avoid: no text, no letters, no logos, no identifiable people, brands or named artists.`;
    provenance={source:'generated',provider:'OpenRouter',model:env.AD_IMAGE_MODEL,prompt,license:env.AD_IMAGE_LICENSE,licenseUrl:env.AD_IMAGE_LICENSE_URL,commercialUse:true,retrievedAt:new Date().toISOString()};
    validateProvenance(provenance);
    try {
      const response=await fetchImpl('https://openrouter.ai/api/v1/images',{method:'POST',headers:{Authorization:`Bearer ${env.OPENROUTER_API_KEY}`,'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(180000),body:JSON.stringify({model:env.AD_IMAGE_MODEL,prompt,response_format:'b64_json',aspect_ratio:'9:16',resolution:'2K'})});
      if (!response.ok) throw Error('status');
      const result=JSON.parse(await boundedBody(response));
      const b64=result.data?.[0]?.b64_json;
      if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw Error('inline bytes required');
      bytes=Buffer.from(b64,'base64');
    } catch { throw Error('OpenRouter background generation failed; check model, quota and image API support'); }
  } else throw Error('background_source: unsupported source');
  const [ext,mime]=imageType(bytes), key=`backgrounds/${hash(bytes)}.${ext}`;
  if (!await store.get(key)) await store.put(key,bytes,{contentType:mime});
  const sidecar=key.replace(/\.[^.]+$/,'.json');
  if (!await store.get(sidecar)) await store.put(sidecar,Buffer.from(JSON.stringify(provenance,null,2)+'\n'),{contentType:'application/json'});
  else { provenance=JSON.parse(await store.get(sidecar)); validateProvenance(provenance); }
  return {key,provenance,dataUrl:`data:${mime};base64,${bytes.toString('base64')}`};
}
