import { mkdir, readFile, writeFile, readdir, lstat, unlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hash } from '../engine.mjs';

export function safeKey(key, empty = false) {
  if ((empty && key === '') || (typeof key === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(key) && !key.split('/').some(p => !p || p === '.' || p === '..'))) return key;
  throw Error('store key: invalid relative path');
}
export function loadStoreConfig(env = process.env) {
  const mode = env.AD_STORAGE || 's3';
  const keep = Number(env.AD_RETENTION_RENDERS || 3);
  if (!Number.isSafeInteger(keep) || keep < 1) throw Error('AD_RETENTION_RENDERS: expected positive integer');
  if (mode === 'local') {
    if (env.NODE_ENV === 'production') throw Error('AD_STORAGE=local is forbidden in production');
    if (!env.AD_LOCAL_REASON?.trim()) throw Error('AD_LOCAL_REASON: explain why S3 is not used');
    const directory = env.AD_LOCAL_DIR || path.resolve('ads-output/store');
    if (!path.isAbsolute(directory)) throw Error('AD_LOCAL_DIR: must be absolute');
    return { mode, directory, reason:env.AD_LOCAL_REASON, keep };
  }
  if (mode !== 's3') throw Error('AD_STORAGE: expected s3 or local');
  const required = ['AD_S3_ENDPOINT','AD_S3_BUCKET','AD_S3_ACCESS_KEY_ID','AD_S3_SECRET_ACCESS_KEY'];
  const missing = required.filter(k => !env[k]);
  if (missing.length) throw Error(`Missing storage variables: ${missing.join(', ')}`);
  let endpoint;
  try { endpoint = new URL(env.AD_S3_ENDPOINT); } catch { throw Error('AD_S3_ENDPOINT: invalid URL'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw Error('AD_S3_ENDPOINT: requires HTTPS without credentials or query');
  if ((env.AD_S3_FORBIDDEN_BUCKETS || '').split(',').map(s => s.trim()).includes(env.AD_S3_BUCKET)) throw Error('AD_S3_BUCKET: forbidden bucket');
  const prefix = safeKey(env.AD_S3_PREFIX || 'ad-creatives');
  return { mode, endpoint:endpoint.href, region:env.AD_S3_REGION || 'auto', bucket:env.AD_S3_BUCKET, prefix, keep,
    forcePathStyle:env.AD_S3_FORCE_PATH_STYLE === 'true', credentials:{ accessKeyId:env.AD_S3_ACCESS_KEY_ID, secretAccessKey:env.AD_S3_SECRET_ACCESS_KEY } };
}

export class LocalAdStore {
  constructor(config) { this.config=config; this.storage={ mode:'local',reason:config.reason }; }
  async filename(key) {
    safeKey(key);
    await mkdir(this.config.directory,{recursive:true});
    const root=await realpath(this.config.directory);
    const pieces=key.split('/'); let current=root;
    for (const piece of pieces) {
      current=path.join(current,piece);
      const stat=await lstat(current).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (stat?.isSymbolicLink()) throw Error('store key: symlinks are forbidden');
    }
    return current;
  }
  async put(key,bytes) {
    if (key.startsWith('renders/') && await this.get(key.split('/').slice(0,3).join('/')+'/manifest.json')) throw Error('render is immutable after its manifest is committed');
    const filename=await this.filename(key); await mkdir(path.dirname(filename),{recursive:true});
    await writeFile(filename,bytes,{flag:key.startsWith('renders/') ? 'wx' : 'w'});
    return { key,size:bytes.length,etag:hash(bytes) };
  }
  async get(key) { return readFile(await this.filename(key)).catch(e => { if (e.code === 'ENOENT') return null; throw e; }); }
  async delete(key) { await unlink(await this.filename(key)).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  async url(key) { return pathToFileURL(await this.filename(key)).href; }
  async *list(prefix='') {
    safeKey(prefix,true);
    await mkdir(this.config.directory,{recursive:true});
    const root=await realpath(this.config.directory);
    async function* walk(directory,base='') {
      for (const item of await readdir(directory,{withFileTypes:true})) {
        if (item.isSymbolicLink()) throw Error('store key: symlinks are forbidden');
        const key=base+item.name, file=path.join(directory,item.name);
        if (item.isDirectory()) yield* walk(file,key+'/');
        else if (item.isFile() && key.startsWith(prefix)) { const stat=await lstat(file); yield {key,size:stat.size,lastModified:stat.mtime}; }
      }
    }
    yield* walk(root);
  }
}

export class S3AdStore {
  constructor(config, sdk, client, sign) { this.config=config; this.sdk=sdk; this.client=client; this.sign=sign; this.storage={mode:'s3'}; }
  key(key) { return this.config.prefix+'/'+safeKey(key); }
  async request(command) {
    try { return await this.client.send(command); }
    catch (e) { if (e.$metadata?.httpStatusCode === 404 || e.name === 'NoSuchKey') return null; throw Error('S3 operation failed; verify storage access or prune capacity'); }
  }
  async put(key,bytes,{contentType='application/octet-stream'}={}) {
    if (key.startsWith('renders/') && await this.get(key.split('/').slice(0,3).join('/')+'/manifest.json')) throw Error('render is immutable after its manifest is committed');
    const response=await this.request(new this.sdk.PutObjectCommand({Bucket:this.config.bucket,Key:this.key(key),Body:bytes,ContentType:contentType,...(key.startsWith('renders/') ? {IfNoneMatch:'*'} : {})}));
    if (!response) throw Error('S3 write failed');
    return {key,size:bytes.length,etag:response.ETag};
  }
  async get(key) {
    const response=await this.request(new this.sdk.GetObjectCommand({Bucket:this.config.bucket,Key:this.key(key)}));
    if (!response) return null;
    try { return Buffer.from(await response.Body.transformToByteArray()); } catch { throw Error('S3 read failed'); }
  }
  async delete(key) { await this.request(new this.sdk.DeleteObjectCommand({Bucket:this.config.bucket,Key:this.key(key)})); }
  async url(key,{expiresIn=3600}={}) {
    if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 604800) throw Error('expiresIn: invalid duration');
    return this.sign(this.client,new this.sdk.GetObjectCommand({Bucket:this.config.bucket,Key:this.key(key)}),{expiresIn});
  }
  async *list(prefix='') {
    safeKey(prefix,true); let token;
    do {
      const response=await this.request(new this.sdk.ListObjectsV2Command({Bucket:this.config.bucket,Prefix:this.config.prefix+'/'+prefix,ContinuationToken:token}));
      if (!response) throw Error('S3 list failed');
      for (const item of response.Contents || []) {
        if (!item.Key.startsWith(this.config.prefix+'/')) throw Error('S3 list escaped prefix');
        yield {key:safeKey(item.Key.slice(this.config.prefix.length+1)),size:item.Size,lastModified:item.LastModified};
      }
      token=response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (token);
  }
}
export async function createStore(env=process.env) {
  const config=loadStoreConfig(env);
  if (config.mode === 'local') return new LocalAdStore(config);
  const sdk=await import('@aws-sdk/client-s3');
  const {getSignedUrl}=await import('@aws-sdk/s3-request-presigner');
  return new S3AdStore(config,sdk,new sdk.S3Client({endpoint:config.endpoint,region:config.region,forcePathStyle:config.forcePathStyle,credentials:config.credentials,maxAttempts:2}),getSignedUrl);
}

export async function manifests(store) {
  const result=[];
  for await (const item of store.list('renders')) if (item.key.endsWith('/manifest.json')) {
    const manifest=JSON.parse(await store.get(item.key));
    result.push({...manifest,manifestKey:item.key});
  }
  return result.sort((a,b) => a.renderId.localeCompare(b.renderId));
}
export async function prune(store,{keep=store.config.keep,now=Date.now(),dryRun=false}={}) {
  if (!Number.isInteger(keep) || keep < 1) throw Error('retention: keep must be positive');
  const items=[]; for await (const item of store.list('')) items.push(item);
  const all=await manifests(store), retained=new Set(), byCode=new Map();
  for (const manifest of all) { const group=byCode.get(manifest.code) || []; group.push(manifest); byCode.set(manifest.code,group); }
  for (const group of byCode.values()) for (const manifest of group.slice(-keep)) retained.add(manifest.manifestKey.replace('/manifest.json',''));
  const referenced=new Set(all.filter(m => retained.has(m.manifestKey.replace('/manifest.json',''))).map(m => m.backgroundKey));
  const remove=[];
  for (const item of items) {
    if (item.key.startsWith('renders/') && !retained.has(item.key.split('/').slice(0,3).join('/'))) {
      // shortcut: allow an hour for another renderer to finish; use a lease if concurrent renders become long-lived.
      const complete=all.some(m => m.manifestKey.replace('/manifest.json','') === item.key.split('/').slice(0,3).join('/'));
      const stamp=item.key.split('/')[2];
      const created=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/.exec(stamp);
      const age=created ? now-Date.parse(`${created[1]}-${created[2]}-${created[3]}T${created[4]}:${created[5]}:${created[6]}Z`) : 0;
      if (complete || age > 3600000) remove.push(item.key);
    }
    if (item.key.startsWith('backgrounds/') && !item.key.endsWith('.json') && !referenced.has(item.key)) {
      const sidecar=item.key.replace(/\.[^.]+$/,'.json'), bytes=await store.get(sidecar);
      const date=bytes ? Date.parse(JSON.parse(bytes).retrievedAt) : new Date(item.lastModified).getTime();
      if (now-date > 30*86400000) remove.push(item.key,...(bytes ? [sidecar] : []));
    }
  }
  if (!dryRun) for (const key of new Set(remove)) await store.delete(key);
  return [...new Set(remove)];
}
