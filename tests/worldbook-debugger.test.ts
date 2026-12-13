import assert from 'node:assert/strict';
import test from 'node:test';
import { debugWorldbook } from '../server/domain/card/worldbook-debugger.js';
const card=(entries:unknown[])=>({data:{character_book:{entries}}});
const probe=(before:unknown[],after=before,text='forest',options={})=>debugWorldbook(card(before),null,card(after),null,{text,client:'SillyTavern',...options});
test('worldbook probe labels original keys and additive aliases without changing source',()=>{
  const source=[{id:1,keys:['forest'],content:'Story'}],draft=[{...source[0],keys:['forest','森林']}];
  const result=probe(source,draft,'走进森林');
  assert.equal(result.rows[0].before.status,'miss');assert.equal(result.rows[0].after.status,'match');
  assert.deepEqual(result.rows[0].after.matches,[{key:'森林',group:'primary',kind:'alias'}]);
  assert.equal(result.version,'1.19.0');assert.deepEqual(source[0].keys,['forest']);
});
test('worldbook probe explains disabled, constant, absent keys and selective logic',()=>{
  const result=probe([{keys:['forest'],enabled:false},{keys:[],constant:true},{keys:[]},...[0,1,2,3].map(selectiveLogic=>({keys:['forest'],secondary_keys:['school','city'],selective:true,extensions:{selectiveLogic}}))],undefined,'forest school');
  assert.deepEqual(result.rows.map(r=>r.after.status),['disabled','match','miss','match','match','miss','miss']);
  assert.equal(result.rows[5].after.reason,'次触发词条件不满足');
});
test('ST overrides and Risu matching keep their distinct pinned semantics',()=>{
  assert.equal(probe([{keys:['cat'],extensions:{case_sensitive:true}}],undefined,'CAT').rows[0].after.status,'miss');
  assert.equal(probe([{keys:['cat']}],undefined,'catch',{wholeWords:true}).rows[0].after.status,'miss');
  const module={lorebook:[{key:'New York',secondkey:'school',selective:true,content:'Story'}]};
  const result=debugWorldbook(null,module,null,module,{client:'RisuAI',text:'NewYork school'});
  assert.equal(result.rows[0].after.status,'match');
  assert.equal(debugWorldbook(null,module,null,module,{client:'RisuAI',text:'NewYork'}).rows[0].after.status,'miss');
  const regex={lorebook:[{key:'/forest/i',useRegex:true}]};
  assert.equal(debugWorldbook(null,regex,null,regex,{client:'RisuAI',text:'forest'}).rows[0].after.status,'uncertain');
});
test('invalid regex, expensive regex and macros stay explicitly unresolved',()=>{
  const start=Date.now();
  const result=probe([{keys:['/(a+)+$/']},{keys:['/[bad/']},{keys:['{{getvar::place}}']}],undefined,'a'.repeat(2000)+'!');
  assert.ok(Date.now()-start<2000);assert.ok(result.rows.every(r=>r.after.status==='uncertain'));
  assert.equal(probe([{keys:['/^forest$/i']}],undefined,'FOREST').rows[0].after.status,'match');
});
