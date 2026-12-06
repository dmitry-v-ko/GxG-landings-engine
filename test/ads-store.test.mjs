import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import * as sdk from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3AdStore, loadStoreConfig } from '../src/ads/store.mjs';

test('S3 contract over a loopback HTTP fixture: put/get/list/url/delete, prefix and redacted errors', async () => {
  const objects=new Map(), seen=[];
  const server=createServer(async (request,response) => {
    const url=new URL(request.url,'http://localhost'),key=decodeURIComponent(url.pathname.slice('/test-bucket/'.length));
    seen.push({method:request.method,key,headers:request.headers});
    if (url.searchParams.has('list-type')) {
      const prefix=url.searchParams.get('prefix');
      response.setHeader('Content-Type','application/xml');
      response.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${[...objects].filter(([k])=>k.startsWith(prefix)).map(([k,v])=>`<Contents><Key>${k}</Key><Size>${v.length}</Size><LastModified>2026-12-06T00:00:00.000Z</LastModified></Contents>`).join('')}</ListBucketResult>`);return;
    }
    if (key.endsWith('fail.txt')) { response.writeHead(403,{'Content-Type':'application/xml'}); response.end('<Error><Code>AccessDenied</Code><Message>DO_NOT_LEAK_SECRET</Message></Error>');return; }
    if (request.method==='PUT') {
      if (request.headers['if-none-match']==='*' && objects.has(key)) { response.writeHead(412);response.end();return; }
      const chunks=[];for await(const chunk of request)chunks.push(chunk);objects.set(key,Buffer.concat(chunks));response.setHeader('ETag','"fixture-etag"');response.end();
    } else if (request.method==='GET') {
      if (!objects.has(key)) {response.writeHead(404,{'Content-Type':'application/xml'});response.end('<Error><Code>NoSuchKey</Code></Error>');}
      else response.end(objects.get(key));
    } else if (request.method==='DELETE') {objects.delete(key);response.writeHead(204);response.end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const endpoint=`http://127.0.0.1:${server.address().port}`;
  const config={mode:'s3',endpoint,region:'us-east-1',bucket:'test-bucket',prefix:'ad-creatives',forcePathStyle:true,credentials:{accessKeyId:'TEST_ACCESS',secretAccessKey:'TEST_SECRET'},keep:3};
  const client=new sdk.S3Client({...config,maxAttempts:1});
  const store=new S3AdStore(config,sdk,client,getSignedUrl);
  try {
    const put=await store.put('backgrounds/test.png',Buffer.from('image'),{contentType:'image/png'});
    assert.equal(put.size,5);assert.equal((await store.get('backgrounds/test.png')).toString(),'image');
    assert.equal(await store.get('backgrounds/missing.png'),null);
    const listed=[];for await(const item of store.list('backgrounds'))listed.push(item);
    assert.deepEqual(listed.map(i=>[i.key,i.size]),[['backgrounds/test.png',5]]);
    const url=new URL(await store.url('backgrounds/test.png',{expiresIn:60}));
    assert.equal(url.pathname,'/test-bucket/ad-creatives/backgrounds/test.png');assert.equal(url.searchParams.get('X-Amz-Expires'),'60');
    assert.ok(url.searchParams.has('X-Amz-Signature'));
    await assert.rejects(()=>store.put('backgrounds/fail.txt',Buffer.from('bad')),error=>error.message==='S3 operation failed; verify storage access or prune capacity');
    await store.delete('backgrounds/test.png');assert.equal(await store.get('backgrounds/test.png'),null);
    await assert.rejects(()=>store.delete('../outside'),/key/);
    assert.ok(seen.every(r=>r.key.startsWith('ad-creatives/') || r.key===''));
    const render='renders/example-ad/20261206T000000Z-abcdef';
    await store.put(`${render}/manifest.json`,Buffer.from('{}'),{contentType:'application/json'});
    await assert.rejects(()=>store.put(`${render}/manifest.json`,Buffer.from('{}')));
    await assert.rejects(()=>store.put(`${render}/1x1.png`,Buffer.from('late')),/immutable/);
  } finally {client.destroy();await new Promise(resolve=>server.close(resolve));}
});

test('S3 configuration refuses another system bucket and insecure endpoints without revealing values', () => {
  const env={AD_S3_ENDPOINT:'https://storage.example.org',AD_S3_BUCKET:'other-system',AD_S3_ACCESS_KEY_ID:'access',AD_S3_SECRET_ACCESS_KEY:'secret',AD_S3_FORBIDDEN_BUCKETS:'other-system'};
  assert.throws(()=>loadStoreConfig(env),error=>error.message==='AD_S3_BUCKET: forbidden bucket');
  assert.throws(()=>loadStoreConfig({...env,AD_S3_FORBIDDEN_BUCKETS:'',AD_S3_ENDPOINT:'http://storage.example.org'}),/HTTPS/);
  assert.throws(()=>loadStoreConfig({...env,AD_S3_FORBIDDEN_BUCKETS:'',AD_S3_PREFIX:'../escape'}),/key/);
});
