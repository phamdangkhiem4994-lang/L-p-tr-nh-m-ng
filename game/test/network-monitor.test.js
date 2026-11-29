import test from 'node:test';
import assert from 'node:assert/strict';
import {NetworkMetrics,monitoredFetch} from '../client/network-monitor.js';
import {createGameServer} from '../server/http.js';

test('network metrics count UTF-8 payloads, expire rates and retain only event metadata',()=>{
  let now=0;
  const meter=new NetworkMetrics(()=>now);
  meter.record('WS','sent','session.attach','{"token":"private"}');
  meter.record('WS','received','chat.message','{"text":"Tiếng Việt"}');
  assert.equal(meter.totals.receivedBytes,Buffer.byteLength('{"text":"Tiếng Việt"}'));
  assert.equal(meter.rates().sent,meter.totals.sentBytes/5120);
  assert.equal(JSON.stringify(meter.events).includes('private'),false);
  assert.equal(JSON.stringify(meter.events).includes('Tiếng Việt'),false);
  now=5000;
  assert.deepEqual(meter.rates(),{sent:0,received:0});
  meter.setStatus('online');
  for(let i=0;i<50;i++){meter.latency(i);meter.record('WS','received','network.pong','{}');}
  assert.equal(meter.latencies.length,30);
  assert.equal(meter.events.length,40);
  meter.setStatus('reconnecting');
  assert.equal(meter.ping,null);
  assert.equal(meter.totals.received,51);
});

test('monitored HTTP preserves JSON and counts real request and response bodies',async t=>{
  const app=createGameServer();
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(()=>app.close());
  const url=`http://127.0.0.1:${app.server.address().port}`;
  const meter=new NetworkMetrics();
  const body=JSON.stringify({name:'Kiểm thử'});
  const {response,data}=await monitoredFetch(url+'/api/rooms',{method:'POST',headers:{'content-type':'application/json'},body},meter);
  assert.equal(response.status,201);
  assert.ok(data.token);
  assert.equal(meter.totals.sentBytes,Buffer.byteLength(body));
  assert.equal(meter.totals.received,1);
  assert.match(meter.http,/^201/);
  assert.equal(JSON.stringify(meter.events).includes(data.token),false);
  const health=await monitoredFetch(url+'/api/health',{},meter);
  assert.deepEqual(health.data,{ok:true});
  assert.equal(meter.totals.sent,2);
  await assert.rejects(monitoredFetch(url+'/api/health',{signal:AbortSignal.abort()},meter));
  assert.equal(meter.http,'Lỗi kết nối');
});
