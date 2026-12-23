import {mkdtemp,cp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {toCSV,FIELDS} from '../../src/engine.mjs';
// Controlled input: changing the user's campaign table must not break engine tests.
export async function fixtureRoot(){
 const root=await mkdtemp(join(tmpdir(),'reverse-fixture-'));
 for(const folder of ['clients','public','src','studio','vendor'])await cp(join(process.cwd(),folder),join(root,folder),{recursive:true});
 await mkdir(join(root,'data'));
 const base=Object.fromEntries(FIELDS.map(k=>[k,'Test copy']));
 Object.assign(base,{enabled:'true',title:'Знайте свой остаток',hero_image:'/assets/asset04.jpg',hero_video:'',section_image:'/assets/asset06.jpg',blocks:'hero|how|closing'});
 await writeFile(join(root,'clients/reverse/landings/versions.csv'),toCSV(['budget','goals','admin'].map(code=>({...base,code,utm_campaign:'reverse_'+code}))));
 await writeFile(join(root,'data/settings.json'),JSON.stringify({baseUrl:'',analyticsId:'',demoMode:true}));
 return root;
}
