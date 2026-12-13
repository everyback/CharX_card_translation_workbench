import { runInNewContext } from 'node:vm';
export type DebugClient='SillyTavern'|'RisuAI';
type ObjectValue=Record<string,unknown>;
const object=(v:unknown):ObjectValue=>v&&typeof v==='object'&&!Array.isArray(v)?v as ObjectValue:{};
const keys=(v:unknown)=>Array.isArray(v)?v.filter((k):k is string=>typeof k==='string'):typeof v==='string'?v.split(',').map(k=>k.trim()).filter(Boolean):[];
export const DEBUG_RULES={
  SillyTavern:{version:'1.19.0',commit:'06bde939fb1e9c4c8d8641d810f0a916b5bce127'},
  RisuAI:{version:'2026.8.250',commit:'f9728b14c733d073168d8d0c6a8f34f8febf0304'},
};
export function collectWorldbookEntries(card:unknown,module:unknown) {
  const rows:{path:string;entry:ObjectValue}[]=[];
  function walk(value:unknown,path:string) {
    if(!value||typeof value!=='object')return;
    for(const [key,child] of Object.entries(value)) {
      const next=`${path}.${key}`;
      if(['lorebook','globalLore','localLore'].includes(key)||key==='entries'&&/(?:character_book|lorebook|world_info)$/.test(path)) {
        if(child&&typeof child==='object')for(const [index,entry]of Object.entries(child))rows.push({path:`${next}.${index}`,entry:object(entry)});
      }else if(typeof child==='object')walk(child,next);
    }
  }
  walk(card,'card');walk(module,'module');return rows;
}
export function debugWorldbook(sourceCard:unknown,sourceModule:unknown,draftCard:unknown,draftModule:unknown,input:{text:string;client:DebugClient;caseSensitive?:boolean;wholeWords?:boolean}) {
  const originals=collectWorldbookEntries(sourceCard,sourceModule),drafts=new Map(collectWorldbookEntries(draftCard,draftModule).map(r=>[r.path,r.entry]));
  const deadline=Date.now()+250;
  function evaluate(entry:ObjectValue,original:ObjectValue) {
    const ext=object(entry.extensions);
    const primary=keys(entry.keys??entry.key),secondary=keys(entry.secondary_keys??entry.keysecondary??entry.secondkey);
    const originalKeys=new Set([...keys(original.keys??original.key),...keys(original.secondary_keys??original.keysecondary??original.secondkey)]);
    const caseSensitive=input.client==='SillyTavern'?Boolean(entry.caseSensitive??ext.case_sensitive??input.caseSensitive):false;
    const wholeWords=input.client==='SillyTavern'?Boolean(entry.matchWholeWords??ext.match_whole_words??input.wholeWords):Boolean(input.wholeWords);
    const unresolved:string[]=[];
    function match(key:string) {
      if(/\{\{|\{#/.test(key)){unresolved.push(`运行时宏：${key}`);return false;}
      if(input.client==='RisuAI'&&(entry.useRegex===true||entry.use_regex===true)){
        unresolved.push('RisuAI 正则由客户端解析，本工具不模拟该运行时条件');return false;
      }
      const literal=input.client==='SillyTavern'?key.match(/^\/(.*)\/([dgimsuvy]*)$/s):null;
      if(literal||entry.useRegex===true||entry.use_regex===true) {
        if(Date.now()>deadline){unresolved.push('正则检查达到时间预算');return false;}
        try {return Boolean(runInNewContext('new RegExp(pattern,flags).test(text)',{pattern:literal?.[1]??key,flags:literal?.[2]??'',text:input.text},{timeout:15}));}
        catch {unresolved.push(`正则无效或超时：${key}`);return false;}
      }
      let haystack=caseSensitive?input.text:input.text.toLowerCase(),needle=caseSensitive?key:key.toLowerCase();
      if(input.client==='RisuAI') {
        haystack=haystack.replace(/\{\{\/\/(.+?)\}\}|\{\{comment:(.+?)\}\}/g,'');
        return wholeWords?haystack.split(' ').includes(needle):haystack.replace(/ /g,'').includes(needle.replace(/ /g,''));
      }
      if(!wholeWords||/\s/.test(needle))return haystack.includes(needle);
      return new RegExp(`(?:^|\\W)(${needle.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')})(?:$|\\W)`).test(haystack);
    }
    const primaryMatches=primary.filter(match),secondaryMatches=secondary.filter(match);
    const matches=[...primaryMatches.map(key=>({key,group:'primary',kind:originalKeys.has(key)?'original':'alias'})),...secondaryMatches.map(key=>({key,group:'secondary',kind:originalKeys.has(key)?'original':'alias'}))];
    const disabled=entry.enabled===false||entry.disable===true||entry.disabled===true;
    const constant=entry.constant===true||entry.alwaysActive===true;
    let status:'match'|'miss'|'uncertain'|'disabled'='miss',reason='主触发词均未命中';
    if(disabled){status='disabled';reason='条目已禁用';}
    else if(constant){status='match';reason='常驻条目，无需关键词';}
    else if(!primary.length)reason='没有主触发词';
    else if(primaryMatches.length){
      const selective=entry.selective===true&&secondary.length>0;
      const logic=input.client==='RisuAI'?0:Number(entry.selectiveLogic??ext.selectiveLogic??ext.selective_logic??0);
      const count=secondaryMatches.length;
      const pass=!selective||(logic===0?count>0:logic===1?count<secondary.length:logic===2?count===0:logic===3?count===secondary.length:false);
      status=pass?'match':'miss';reason=pass?'关键词条件满足':'次触发词条件不满足';
      if(selective&&![0,1,2,3].includes(logic)){status='uncertain';reason='不支持的次触发逻辑';}
    }
    if(!disabled&&!constant&&unresolved.length){status='uncertain';reason='存在尚未计算的触发条件';}
    const runtime:string[]=[];
    if(entry.useProbability===true||ext.useProbability===true||entry.probability!==undefined||ext.probability!==undefined)runtime.push('概率');
    if(entry.delay||entry.cooldown||entry.sticky||ext.delay||ext.cooldown||ext.sticky)runtime.push('延迟/冷却/持续');
    if(entry.group||ext.group)runtime.push('分组竞争');
    if(/\{\{|@@/.test(String(entry.content??'')))runtime.push('正文宏或指令');
    return {status,reason,matches,unresolved,runtime};
  }
  const rows=originals.map(({path,entry})=>{
    const before=evaluate(entry,entry),after=evaluate(drafts.get(path)??entry,entry);
    return {path,name:String(entry.comment||entry.name||entry.id||path),before,after,changed:before.status!==after.status||JSON.stringify(before.matches)!==JSON.stringify(after.matches)};
  });
  return {client:input.client,...DEBUG_RULES[input.client],mode:'static-keyword-probe',text:input.text,settings:{caseSensitive:input.caseSensitive??false,wholeWords:input.wholeWords??false},
    limitations:['仅检查输入文本的单轮关键词条件；未执行真实客户端。','最终激活还取决于聊天扫描深度、递归、token 预算、概率、分组、时间效果与宏；这些条件未模拟。','全局大小写/整词选项由下方设置提供，不代表你的客户端当前设置。'],
    summary:{total:rows.length,before:rows.filter(r=>r.before.status==='match').length,after:rows.filter(r=>r.after.status==='match').length,changed:rows.filter(r=>r.changed).length},rows};
}
