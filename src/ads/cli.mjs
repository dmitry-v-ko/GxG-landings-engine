import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { loadProject, validateAds, renderBatch, safeError } from './render.mjs';
import { createStore, prune } from './store.mjs';
import { exportAds, buildGallery } from './export.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
try {
  const [command,...args]=process.argv.slice(2), options={};
  for (let i=0;i<args.length;i++) {
    const key=args[i];
    if (key==='--dry-run') options.dryRun=true;
    else if (['--ads','--formats','--out'].includes(key) && args[i+1] && !args[i+1].startsWith('--')) options[key.slice(2)]=args[++i];
    else throw Error('ads: unknown or incomplete argument');
  }
  if (command==='check') {
    const project=await loadProject(root);
    const warnings=validateAds(project.rows,project.templates);
    console.log(JSON.stringify({ads:project.rows.length,templates:Object.keys(project.templates),warnings}));
  } else if (['render','export','gallery','prune'].includes(command)) {
    const store=await createStore();
    if (command==='render') {
      const result=await renderBatch({root,store,ads:options.ads?.split(','),formats:options.formats?.split(',')});
      console.log(JSON.stringify({renders:result.renders.map(m => ({code:m.code,renderId:m.renderId,backgroundKey:m.backgroundKey})),errors:result.errors,warnings:result.warnings}));
      if (result.errors.length) process.exitCode=1;
    } else if (command==='export') {
      const csv=await exportAds(store);
      if (options.out) { await writeFile(path.resolve(options.out),csv,{flag:'wx'}); console.log(JSON.stringify({file:options.out})); }
      else process.stdout.write(csv);
    } else if (command==='gallery') {
      if (!options.out) throw Error('gallery: --out requires a new or empty directory');
      console.log(JSON.stringify(await buildGallery(store,path.resolve(options.out))));
    } else console.log(JSON.stringify({removed:await prune(store,{dryRun:options.dryRun})}));
  } else throw Error('Usage: ads check | render [--ads a,b] [--formats 1x1,4x5,9x16] | export [--out file.csv] | gallery --out directory | prune [--dry-run]');
} catch (error) { console.error(safeError(error)); process.exitCode=1; }
