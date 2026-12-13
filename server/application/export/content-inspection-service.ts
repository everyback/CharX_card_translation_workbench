import type { AsyncDatabase } from '../../async-db.js';
import { loadReviewedDraft } from './reviewed-draft.js';
import { debugWorldbook, type DebugClient } from '../../domain/card/worldbook-debugger.js';
const problem=(message:string,statusCode=400)=>Object.assign(new Error(message),{statusCode});
export function createContentInspectionService(database:AsyncDatabase) {
  async function pair(id:string) {
    const row=await database.prepare('SELECT original_json,original_module_json FROM projects WHERE id=?').get(id);
    if(!row)throw problem('项目不存在。',404);
    return {sourceCard:JSON.parse(String(row.original_json)),sourceModule:row.original_module_json?JSON.parse(String(row.original_module_json)):null,...await loadReviewedDraft(database,id)};
  }
  async function debug(id:string,input:Record<string,unknown>) {
    if(!['SillyTavern','RisuAI'].includes(String(input.client))||typeof input.text!=='string'||input.text.length>20000)throw problem('请选择客户端规则，并输入不超过 20000 字的测试文本。');
    return database.transaction(async()=>{const p=await pair(id);return debugWorldbook(p.sourceCard,p.sourceModule,p.draftCard,p.draftModule,{text:input.text as string,client:input.client as DebugClient,caseSensitive:input.caseSensitive===true,wholeWords:input.wholeWords===true});});
  }
  async function preview(id:string) {
    return database.transaction(async()=>{
      const p=await pair(id);
      const rows:{path:string;before:string;after:string}[]=[];
      let truncated=false;
      function walk(source:unknown,draft:unknown,path:string) {
        if(rows.length>=300){truncated=true;return;}
        if(typeof source==='string') {
          if(/<(?:html|div|span|button|style|p|img|table|details|a|section|h[1-6])\b/i.test(source)||/(?:description|first_mes|greeting|message|mes_example|content)$/.test(path)) rows.push({path,before:source.slice(0,100000),after:String(draft??source).slice(0,100000)});
          if(source.length>100000)truncated=true;
        }else if(source&&typeof source==='object')for(const [key,value]of Object.entries(source))walk(value,(draft as Record<string,unknown>|null)?.[key],`${path}.${key}`);
      }
      walk(p.sourceCard,p.draftCard,'card');walk(p.sourceModule,p.draftModule,'module');
      return {rows,truncated,mode:'static-preview',note:'只显示已审核文字；脚本、按钮动作、宏、外部网络及客户端主题不执行。资源替换仅采用已确认图片。'};
    });
  }
  return {debug,preview};
}
