import test from 'node:test';
import assert from 'node:assert/strict';
import { NetworkSimulator, PROFILES } from '../client/network-simulator.js';

test('normal mode delivers immediately and custom values are bounded',()=>{
  const simulator=new NetworkSimulator();
  let delivered=false;
  simulator.transmit('sent','chat.send',()=>{delivered=true;});
  assert.equal(delivered,true);
  assert.equal(simulator.active,false);
  for(const [name,config] of Object.entries(PROFILES)) {
    simulator.configure(name);
    assert.deepEqual(simulator.config,config);
  }
  simulator.configure('custom',{delay:10000,jitter:-10,loss:120});
  assert.deepEqual(simulator.config,{delay:2000,jitter:0,loss:100});
  assert.throws(()=>simulator.configure('invalid'));
});

test('jitter preserves direction ordering and cancel clears pending messages',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const values=[1,0,0];
  const simulator=new NetworkSimulator({clock:()=>Date.now(),random:()=>values.shift()});
  simulator.configure('custom',{delay:100,jitter:50});
  const delivered=[];
  simulator.transmit('sent','one',()=>delivered.push('one'));
  simulator.transmit('sent','two',()=>delivered.push('two'));
  simulator.transmit('received','three',()=>delivered.push('three'));
  t.mock.timers.tick(50);
  assert.deepEqual(delivered,['three']);
  t.mock.timers.tick(100);
  assert.deepEqual(delivered,['three','one','two']);
  simulator.configure('custom',{delay:100});
  simulator.transmit('sent','cancel',()=>delivered.push('cancel'));
  simulator.cancel();
  t.mock.timers.tick(1000);
  assert.deepEqual(delivered,['three','one','two']);
  assert.deepEqual(simulator.stats,{delayed:4,dropped:0,cancelled:1});
});

test('loss and offline drop messages without leaking their payloads',()=>{
  const messages=[];
  const simulator=new NetworkSimulator({random:()=>0.05,log:label=>messages.push(label)});
  simulator.configure('custom',{loss:10});
  let drops=0;
  const deliver=()=>assert.fail('Dropped message delivered');
  simulator.transmit('sent','chat.send',deliver,()=>drops++);
  simulator.configure('normal');
  simulator.offline=true;
  simulator.transmit('received','chat.message',deliver,()=>drops++);
  assert.equal(drops,2);
  assert.equal(simulator.stats.dropped,2);
  assert.equal(simulator.active,true);
  assert.match(messages.at(-1),/chat.message/);
});
