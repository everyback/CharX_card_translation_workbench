import type { FastifyInstance } from 'fastify';
import type { createBatchWorkflowService } from '../application/translation/batch-workflow-service.js';
import type { createContentInspectionService } from '../application/export/content-inspection-service.js';
const object=(v:unknown)=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
export function registerWorkflowTools(app:FastifyInstance,deps:{batch:ReturnType<typeof createBatchWorkflowService>;inspection:ReturnType<typeof createContentInspectionService>}) {
  let timer:ReturnType<typeof setInterval>|undefined;
  app.addHook('onReady',async()=>{
    await deps.batch.recover();
    timer=setInterval(()=>void deps.batch.tick().catch(()=>app.log.error('批量队列检查失败，将在下次检查重试。')),750);timer.unref();
  });
  app.addHook('onClose',async()=>{clearInterval(timer);await deps.batch.close();});
  app.register(async scope=>{
    scope.setErrorHandler((error,_request,reply)=>{
      const e=error as Error&{statusCode?:number};const status=e.statusCode&&e.statusCode>=400&&e.statusCode<500?e.statusCode:500;
      reply.code(status).send({error:status===500?'操作失败，请刷新后重试。':e.message});
    });
    scope.get('/api/batches',async()=>deps.batch.list());
    scope.post('/api/batches',async(request,reply)=>reply.code(201).send(await deps.batch.create(object(request.body))));
    scope.post<{Params:{id:string;action:string}}>('/api/batches/:id/:action',request=>deps.batch.action(request.params.id,request.params.action,String(object(request.body).itemId||'')));
    scope.get<{Params:{id:string}}>('/api/batches/:id/export',async(request,reply)=>reply.type('application/zip').header('Content-Disposition',"attachment; filename=reviewed-batch.zip").send(await deps.batch.exportBatch(request.params.id)));
    scope.post<{Params:{id:string}}>('/api/projects/:id/worldbook-debug',request=>deps.inspection.debug(request.params.id,object(request.body)));
    scope.get<{Params:{id:string}}>('/api/projects/:id/content-preview',request=>deps.inspection.preview(request.params.id));
  });
}
