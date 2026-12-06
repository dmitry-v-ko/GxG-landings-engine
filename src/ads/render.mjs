import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { hash, parseCSV as landingCSV } from '../engine.mjs';
import { parseCSV, validateRow, rowFormats, META_FIELDS, STYLES } from './schema.mjs';
import { validateTemplate, renderAd } from './templates.mjs';
import { FORMATS, safeInsets } from './formats.mjs';
import { resolveBackground } from './backgrounds.mjs';
import { createStore, prune } from './store.mjs';

export function safeError(error,env=process.env) {
  let message=String(error.message || 'Ads operation failed');
  for (const name of ['OPENROUTER_API_KEY','AD_S3_ACCESS_KEY_ID','AD_S3_SECRET_ACCESS_KEY','AD_S3_BUCKET','AD_S3_ENDPOINT']) if (env[name]) message=message.replaceAll(env[name],'[redacted]');
  return message;
}
export async function loadProject(root) {
  const templates={};
  for (const item of await readdir(path.join(root,'templates/ads'),{withFileTypes:true})) if (item.isDirectory()) {
    const directory=path.join(root,'templates/ads',item.name);
    const layout=JSON.parse(await readFile(path.join(directory,'layout.json'),'utf8'));
    if (layout.id !== item.name) throw Error('template: folder and layout id differ');
    const template={layout,html:await readFile(path.join(directory,'template.html'),'utf8')};
    validateTemplate(template); templates[layout.id]=template;
  }
  const brand=JSON.parse(await readFile(path.join(root,'data/brand.json'),'utf8'));
  const rows=parseCSV(await readFile(path.join(root,'data/ads.csv'),'utf8'));
  return {templates,brand,rows};
}
export function validateAds(rows,templates) {
  if (!rows.length || rows.length > 500) throw Error('ads: expected 1–500 rows');
  const codes=new Set(),warnings=[];
  for (const row of rows) {
    if (codes.has(row.code)) throw Error('code: duplicate ad code'); codes.add(row.code);
    warnings.push(...validateRow(row,templates[row.template]?.layout).map(message => ({code:row.code,message})));
  }
  return warnings;
}

export async function renderPage(page,html,format,layout,brand) {
  const {width,height}=FORMATS[format],insets=safeInsets(format,layout.safeZones?.[format]);
  let requests=0, blocked=false;
  const route=async route => { if (route.request().url().startsWith('data:')) return route.continue(); requests++; await route.abort(); };
  const consoleListener=message => { if (/Content Security Policy|violates.*directive/i.test(message.text())) blocked=true; };
  await page.route('**/*',route); page.on('console',consoleListener);
  try {
    await page.setViewportSize({width,height});
    await page.setContent(html,{waitUntil:'load'});
    await page.evaluate(async () => {
      await document.fonts.ready;
      try { await Promise.all([...document.images].map(img => img.decode())); }
      catch { throw Error('background or template image decode failed'); }
    });
    if (requests || blocked) throw Error(`network: external resource in ${format}`);
    const checks=await page.evaluate(async ({format,insets,width,height,minFontPx,families}) => {
      const results=[];
      for (const element of document.querySelectorAll('[data-style]')) {
        if (!element.getClientRects().length) continue;
        const style=element.dataset.style, computed=getComputedStyle(element);
        const family=computed.fontFamily.split(',')[0].replace(/["']/g,'').trim();
        if (!families.includes(family)) throw Error(`font: undeclared family for ${style} in ${format}`);
        const font=`${computed.fontWeight} ${computed.fontSize} "${family}"`;
        const loaded=await document.fonts.load(font,element.textContent);
        if (!loaded.length || loaded.some(face => face.status !== 'loaded') || !document.fonts.check(font,element.textContent)) throw Error(`font: failed for ${style} in ${format}`);
        const designed=parseFloat(computed.fontSize), floor=Math.max(designed*.75,minFontPx || 0,style==='disclaimer' ? 24 : 0);
        if (designed < floor) throw Error(`font: below minimum for ${style} in ${format}`);
        const fits=() => element.scrollHeight <= element.clientHeight+1 && element.scrollWidth <= element.clientWidth+1;
        let size=designed;
        while (!fits() && size > floor) { size=Math.max(floor,size*.95); element.style.fontSize=`${size}px`; }
        if (!fits()) throw Error(`text does not fit: ${style} in ${format}`);
        results.push({style,fontPx:size});
      }
      // Check again after all font changes: a shrink can move later grid/flex items.
      for (const element of document.querySelectorAll('[data-style],#brand-logo')) {
        if (!element.getClientRects().length) continue;
        const box=element.getBoundingClientRect();
        if (box.x < insets.left-.1 || box.y < insets.top-.1 || box.right > width-insets.right+.1 || box.bottom > height-insets.bottom+.1) throw Error(`safe-zone: ${element.dataset.style || 'logo'} in ${format}`);
      }
      return results;
    },{format,insets,width,height,minFontPx:layout.minFontPx,families:[...new Set(brand.fonts.map(f => f.family))]});
    if (requests || blocked) throw Error(`network: external resource in ${format}`);
    return {format,fit:true,safeZone:true,networkRequests:requests,styles:checks};
  } finally { await page.unroute('**/*',route); page.off('console',consoleListener); }
}

export async function renderBatch({root,store,browser,env=process.env,rows,ads,formats}={}) {
  store ||= await createStore(env);
  const project=await loadProject(root);
  rows ||= project.rows;
  validateAds(rows,project.templates);
  if (ads?.some(code => !rows.some(r => r.code===code && r.enabled==='true'))) throw Error('ads: unknown or disabled selection');
  rows=rows.filter(row => row.enabled==='true' && (!ads || ads.includes(row.code)));
  if (!rows.length) throw Error('ads: no enabled rows selected');
  const landings=landingCSV(await readFile(path.join(root,'data/versions.csv'),'utf8'));
  const settings=JSON.parse(await readFile(path.join(root,'data/settings.json'),'utf8'));
  const ownedBrowser=!browser;
  browser ||= await (await import('playwright')).chromium.launch();
  const result={renders:[],errors:[],warnings:[]};
  try {
    for (const original of rows) {
      const row={...original,...(formats ? {formats:formats.join('|')} : {})};
      try {
        const template=project.templates[row.template];
        const warnings=validateRow(row,template.layout);
        const landing=row.landing_code ? landings.find(r => r.code===row.landing_code) : null;
        if (row.landing_code && !landing) throw Error('landing_code: unknown landing');
        const background=await resolveBackground(row,{root,store,env});
        const page=await browser.newPage({deviceScaleFactor:1});
        const outputs=[],checks=[];
        try {
          for (const format of rowFormats(row)) {
            const html=await renderAd(template,row,project.brand,format,background,root);
            checks.push(await renderPage(page,html,format,template.layout,project.brand));
            for (const [extension,type] of [['png','png'],['jpg','jpeg']]) {
              const bytes=await page.screenshot({type,...(type==='jpeg' ? {quality:95} : {})});
              outputs.push({format,type,extension,bytes});
            }
          }
        } finally { await page.close(); }
        const renderId=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')+'-'+randomBytes(3).toString('hex');
        const base=`renders/${row.code}/${renderId}`;
        const manifest={code:row.code,renderId,template:row.template,brandHash:hash(JSON.stringify(project.brand)),backgroundKey:background.key,backgroundProvenance:background.provenance,meta:Object.fromEntries(Object.keys(META_FIELDS).map(k => [k,row[k]])),styles:Object.fromEntries(Object.keys(STYLES).filter(k => row[k]).map(k => [k,row[k]])),storage:store.storage,checks,warnings,outputs:[]};
        for (const output of outputs) {
          const key=`${base}/${output.format}.${output.extension}`;
          await store.put(key,output.bytes,{contentType:`image/${output.type}`});
          const record={key,format:output.format,type:output.type,size:output.bytes.length,sha256:hash(output.bytes),creativeId:`${row.code}-${output.format}`};
          if (landing && settings.baseUrl) {
            const url=new URL(`/v/${landing.code}/`,settings.baseUrl);
            for (const [k,v] of Object.entries({utm_source:'meta',utm_medium:'paid_social',utm_campaign:landing.utm_campaign,utm_content:record.creativeId})) url.searchParams.set(k,v);
            record.destinationUrl=url.href;
          }
          manifest.outputs.push(record);
        }
        // The manifest is the commit marker: every format must pass before any render object is stored.
        await store.put(`${base}/manifest.json`,Buffer.from(JSON.stringify(manifest,null,2)+'\n'),{contentType:'application/json'});
        result.renders.push(manifest);
      } catch (error) { result.errors.push({code:row.code,error:safeError(error,env)}); }
    }
    try { await prune(store); } catch { result.warnings.push('Retention failed; retry ads prune after checking storage'); }
    return result;
  } finally { if (ownedBrowser) await browser.close(); }
}
