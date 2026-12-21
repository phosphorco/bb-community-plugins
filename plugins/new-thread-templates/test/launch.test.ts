import { test, expect } from 'bun:test';
import { deferred, personFixture } from '@phosphorco/bb-identity/testing';
import { LaunchService } from '../launch';
import { databaseFixture, definition, launchActor, launchRequest, nativeFixture, published } from './backend-fixtures';
import type { LaunchRequest } from '../rpc-contract';
function setup(def=definition()) {const f=databaseFixture();published(f,def);const n=nativeFixture();let changes=0;const service=new LaunchService(f.store,n.native,()=>changes++);return {f,n,service,get changes(){return changes;},request:launchRequest() as LaunchRequest};}

test('an empty reasoning catalog preserves the explicit level from preview through spawn',async()=>{
  const d=definition({execution:{kind:'explicit',providerId:'codex',model:'model-a',reasoningLevel:'high'}});
  const s=setup(d);
  try{
    s.n.models[0]!.supportedReasoningEfforts=[];
    const preview=await s.n.native.preview(d,s.request.inputs);
    expect(preview.issues).toEqual([]);
    expect(preview.effects?.execution.reasoningLevel).toBe('high');
    expect(preview.effects?.warnings.join()).toContain('may use its own setting');
    expect((await s.service.launch(s.request,launchActor())).phase).toBe('succeeded');
    const expected={reasoningLevel:'high',executionInputSources:{reasoningLevel:'explicit'}};
    expect(s.f.store.launch(s.request.operationId)!.nativeRequest).toMatchObject(expected);
    expect(s.n.harness.callsTo('threads.spawn')[0]![0]).toMatchObject(expected);
  }finally{s.service.dispose();s.f.close();}
});

test('a populated reasoning catalog rejects unlisted levels before spawn',async()=>{
  const d=definition({execution:{kind:'explicit',providerId:'codex',model:'model-a',reasoningLevel:'high'}});
  const s=setup(d);
  try{
    s.n.models[0]!.supportedReasoningEfforts=[{reasoningEffort:'medium',description:''}];
    const preview=await s.n.native.preview(d,s.request.inputs);
    expect(preview.effects).toBeNull();
    expect(preview.issues[0]?.message).toContain('reasoning level');
    expect((await s.service.launch(s.request,launchActor())).phase).toBe('failed');
    expect(s.n.spawned).toBe(0);
  }finally{s.service.dispose();s.f.close();}
});

test('native snapshot, attribution, final model route and success survive publication edits and unpublish',async()=>{
  const s=setup();try{const result=await s.service.launch(s.request,launchActor());expect(result.phase).toBe('succeeded');expect(s.n.spawned).toBe(1);const row=s.f.store.launch(s.request.operationId)!;expect(row.capturedActor).toEqual(launchActor().actor);expect(row.nativeRequest!.pluginMetadata).toMatchObject({operationId:s.request.operationId,actor:{identity:{key:s.request.expectedActor}}});expect(row.nativeRequest).not.toHaveProperty('permissionMode');s.f.store.saveDraft({...definition(),promptTemplate:'NEW {{task}}'},1,{key:'bob',name:'Bob'});s.f.store.unpublish('test-template',1);expect((await s.service.launch(s.request,launchActor())).threadId).toBe(result.threadId);expect(s.n.spawned).toBe(1);expect(s.f.store.launch(s.request.operationId)!.effects!.prompt).toBe('Do repair bug');expect(s.f.store.recentLaunches(s.request.expectedActor).launches[0]!.revision.definition.promptTemplate).toBe('Do {{task}}');}finally{s.service.dispose();s.f.close();}
});
test('same operation immutable business fingerprint rejects changed inputs, project and actor',async()=>{
  const s=setup();try{await s.service.launch(s.request,launchActor());await expect(s.service.launch({...s.request,inputs:{task:'other'}},launchActor())).rejects.toThrow('different immutable');await expect(s.service.launch({...s.request,projectId:'other'},launchActor())).rejects.toThrow('different immutable');const bob=personFixture({subject:'bob',name:'Bob'});await expect(s.service.launch(s.request,{actor:bob,expected:{actor:bob.identity.key,session:'s'},validate(){}})).rejects.toThrow('different captured actor');expect(s.n.spawned).toBe(1);}finally{s.service.dispose();s.f.close();}
});
test('atomic durable claim prevents simultaneous submissions while native spawn is unresolved',async()=>{
  const s=setup();const hold=deferred<{id:string}>();const reached=deferred<void>();s.n.harness.stub('threads.spawn',async()=>{reached.resolve();return hold.promise;});
  try{const first=s.service.launch(s.request,launchActor());await reached.promise;expect(s.f.store.launch(s.request.operationId)!.status.phase).toBe('spawn-claimed');const duplicate=await s.service.launch(s.request,launchActor());expect(duplicate.phase).toBe('indeterminate');expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);hold.resolve({id:'known-thread'});expect((await first).threadId).toBe('known-thread');expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);}finally{s.service.dispose();s.f.close();}
});
test('spawn commit then response loss reopens storage and reconciles seeded native metadata without resend',async()=>{
  const s=setup();s.n.harness.stub('threads.spawn',async (...args)=>{const request=args[0] as unknown as {pluginMetadata:Record<string,unknown>};s.n.metadata.set('committed-thread',request.pluginMetadata);throw new Error('response lost');});
  try{const unknown=await s.service.launch(s.request,launchActor());expect(unknown.phase).toBe('indeterminate');s.service.dispose();const fresh=new LaunchService(s.f.reopen(),s.n.native);expect((await fresh.status(s.request.operationId))!.threadId).toBe('committed-thread');expect((await fresh.launch(s.request,launchActor())).phase).toBe('succeeded');expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);fresh.dispose();}finally{s.f.close();}
});
test('unknown spawn with absent receipt remains check-only after restart and repeated lookup stays idle',async()=>{
  const s=setup();s.n.harness.stub('threads.spawn',async()=>{throw new Error('lost before response');});
  try{await s.service.launch(s.request,launchActor());await s.service.status(s.request.operationId);const before=s.changes;const stamp=s.f.store.launch(s.request.operationId)!.status.updatedAt;for(let i=0;i<5;i++)expect((await s.service.status(s.request.operationId))!.retryable).toBe(false);expect(s.changes).toBe(before);expect(s.f.store.launch(s.request.operationId)!.status.updatedAt).toBe(stamp);s.service.dispose();const fresh=new LaunchService(s.f.reopen(),s.n.native);expect((await fresh.launch({...s.request,expectedSession:'session-2'},launchActor('session-2'))).phase).toBe('indeterminate');expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);fresh.dispose();}finally{s.f.close();}
});
test('exact late spawn receipt survives service replacement; stable claim does not grant another spawn',async()=>{
  const s=setup();const hold=deferred<{id:string}>();const reached=deferred<void>();s.n.harness.stub('threads.spawn',async()=>{reached.resolve();return hold.promise;});
  try{const pending=s.service.launch(s.request,launchActor());await reached.promise;s.service.dispose();const fresh=new LaunchService(s.f.store,s.n.native);hold.resolve({id:'late-thread'});expect((await pending).threadId).toBe('late-thread');expect(s.f.store.launch(s.request.operationId)!.status.phase).toBe('succeeded');expect((await fresh.status(s.request.operationId))!.threadId).toBe('late-thread');expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);fresh.dispose();}finally{s.f.close();}
});
test('project commit response loss preserves project, discovers source irrespective of name and explicitly resumes once',async()=>{
  const def=definition({destination:{kind:'new-project',nameTemplate:'Requested name',hostId:'host-main',path:'/new/source/',environment:{kind:'local-source'}}});const s=setup(def);
  s.n.harness.stub('projects.create',async(...args)=>{const {source}=args[0] as unknown as {source:{hostId:string;path:string}};s.n.projects.push({id:'created-project',name:'Native winning name',kind:'standard',sources:[{hostId:source.hostId,path:source.path,isDefault:true}]});throw new Error('response lost after commit');});
  try{const unknown=await s.service.launch(s.request,launchActor());expect(unknown.phase).toBe('project-unknown');expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(0);s.service.dispose();const fresh=new LaunchService(s.f.reopen(),s.n.native);const recovered=await fresh.status(s.request.operationId);expect(recovered).toMatchObject({phase:'failed',projectId:'created-project',retryable:true});const done=await fresh.launch({...s.request,expectedSession:'session-2'},launchActor('session-2'));expect(done.phase).toBe('succeeded');expect(s.n.harness.callsTo('projects.create')).toHaveLength(1);expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);expect(s.f.store.launch(s.request.operationId)!.request.expectedSession).toBe('session-1');expect(s.f.store.launch(s.request.operationId)!.effects!.projectName).toBe('Native winning name');fresh.dispose();}finally{s.f.close();}
});
test('late project receipt after replacement is retained but disposed owner cannot spawn',async()=>{
  const def=definition({destination:{kind:'new-project',nameTemplate:'Requested',hostId:'host-main',path:'/new/source',environment:{kind:'local-source'}}});const s=setup(def);const hold=deferred<{id:string}>();const reached=deferred<void>();s.n.harness.stub('projects.create',async()=>{reached.resolve();return hold.promise;});
  try{const pending=s.service.launch(s.request,launchActor());await reached.promise;s.service.dispose();const fresh=new LaunchService(s.f.store,s.n.native);s.n.projects.push({id:'late-project',name:'Created',kind:'standard',sources:[{hostId:'host-main',path:'/new/source',isDefault:true}]});hold.resolve({id:'late-project'});expect(await pending).toMatchObject({phase:'failed',projectId:'late-project',retryable:true});expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(0);expect((await fresh.launch(s.request,launchActor())).phase).toBe('succeeded');expect(s.n.harness.callsTo('projects.create')).toHaveLength(1);fresh.dispose();}finally{s.f.close();}
});
test('pre-effect failed preparation reuses same operation with a fresh current session and original actor evidence',async()=>{
  const s=setup();s.n.harness.stub('providers.models',async()=>{throw new Error('host offline');});
  try{expect(await s.service.launch(s.request,launchActor())).toMatchObject({phase:'failed',retryable:true});s.n.harness.stub('providers.models',async()=>({models:s.n.models,selectedOnlyModels:[],modelLoadError:null}));expect(await s.service.launch({...s.request,expectedSession:'session-2'},launchActor('session-2'))).toMatchObject({phase:'succeeded'});expect(s.f.store.launch(s.request.operationId)!.request.expectedSession).toBe('session-1');expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);}finally{s.service.dispose();s.f.close();}
});
test('shared commit validator rechecks after awaited preparation and before native effect',async()=>{
  const s=setup();let valid=true;s.n.harness.stub('providers.models',async()=>{valid=false;return {models:s.n.models,selectedOnlyModels:[],modelLoadError:null};});const actor=launchActor();actor.validate=()=>{if(!valid)throw new Error('stale owner at commit');};
  try{expect(await s.service.launch(s.request,actor)).toMatchObject({phase:'failed',retryable:true,message:'stale owner at commit'});expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(0);}finally{s.service.dispose();s.f.close();}
});
test('unpublished, stale actor and invalid inputs return definite normal rejection before any native effect',async()=>{
  const s=setup();try{s.f.store.unpublish('test-template',1);expect(await s.service.launch(s.request,launchActor())).toMatchObject({phase:'rejected',retryable:false});expect(s.f.store.launch(s.request.operationId)!.status.phase).toBe('rejected');expect(await s.service.launch({...s.request,operationId:crypto.randomUUID(),expectedSession:'stale'},launchActor())).toMatchObject({phase:'rejected'});expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(0);}finally{s.service.dispose();s.f.close();}
});
test('optional blank title is omitted before native claim; oversized metadata fails locally before claim',async()=>{
  const s=setup(definition({titleTemplate:''}));try{expect((await s.service.launch(s.request,launchActor())).phase).toBe('succeeded');expect(s.n.harness.callsTo('threads.spawn')[0]![0]).not.toHaveProperty('title');const actor=launchActor();actor.actor={...actor.actor,presentation:{...actor.actor.presentation,displayName:'x'.repeat(260000)}};expect(await s.service.launch({...s.request,operationId:crypto.randomUUID()},actor)).toMatchObject({phase:'failed',retryable:true});expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);}finally{s.service.dispose();s.f.close();}
});
test('render expansion budget fails before native spawn, leaving immutable inputs recoverable',async()=>{
  const s=setup(definition({promptTemplate:'{{task}}'.repeat(10),titleTemplate:''}));try{const req={...s.request,inputs:{task:'x'.repeat(60000)}};expect(await s.service.launch(req,launchActor())).toMatchObject({phase:'failed',retryable:true});expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(0);expect(s.f.store.launch(req.operationId)!.status.inputs.task).toHaveLength(60000);}finally{s.service.dispose();s.f.close();}
});

test('paged personal launch history retains old unpublished operations beyond the first50 rows',async()=>{
  const s=setup();try{s.f.store.unpublish('test-template',1);for(let i=0;i<55;i++)expect((await s.service.launch({...s.request,operationId:crypto.randomUUID()},launchActor())).phase).toBe('rejected');const first=s.f.store.recentLaunches(s.request.expectedActor);expect(first.launches).toHaveLength(50);expect(first.nextOffset).toBe(50);const second=s.f.store.recentLaunches(s.request.expectedActor,first.nextOffset!);expect(second.launches).toHaveLength(5);expect(second.nextOffset).toBeNull();expect(new Set([...first.launches,...second.launches].map(l=>l.status.operationId)).size).toBe(55);expect(s.f.store.recentLaunches('other-actor').launches).toEqual([]);expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(0);}finally{s.service.dispose();s.f.close();}
});

test('unknown project creation with no source receipt never creates again or spawns',async()=>{
  const s=setup(definition({destination:{kind:'new-project',nameTemplate:'New project',hostId:'host-main',path:'/new/source',environment:{kind:'local-source'}}}));s.n.harness.stub('projects.create',async()=>{throw new Error('unknown network outcome');});
  try{expect((await s.service.launch(s.request,launchActor())).phase).toBe('project-unknown');for(let i=0;i<3;i++)expect((await s.service.launch(s.request,launchActor())).phase).toBe('project-unknown');expect(s.n.harness.callsTo('projects.create')).toHaveLength(1);expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(0);}finally{s.service.dispose();s.f.close();}
});
test('new project launch resolves inherited execution again against final native project',async()=>{
  const s=setup(definition({titleTemplate:'',destination:{kind:'new-project',nameTemplate:'New project',hostId:'host-main',path:'/new/source',environment:{kind:'local-source'}}}));s.n.harness.stub('projects.create',async()=>{s.n.projects.push({id:'final-project',name:'Created',kind:'standard',sources:[{hostId:'host-main',path:'/new/source',isDefault:true}]});s.n.defaults.model='final-model';s.n.models[0]!.model='final-model';return {id:'final-project'};});
  try{expect((await s.service.launch(s.request,launchActor())).phase).toBe('succeeded');const saved=s.f.store.launch(s.request.operationId)!;expect(saved.effects!.execution.model).toBe('final-model');expect(saved.status.projectId).toBe('final-project');expect(s.n.harness.callsTo('projects.defaultExecutionOptions').some(args=>(args[0] as {projectId:string}).projectId==='final-project')).toBe(true);expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);}finally{s.service.dispose();s.f.close();}
});

test('stable late native rejection revokes unacknowledged lifecycle success after generation replacement',async()=>{
  const s=setup();const hold=deferred<{id:string}>(),reached=deferred<void>();s.n.harness.stub('threads.spawn',async()=>{reached.resolve();return hold.promise;});
  try{const pending=s.service.launch(s.request,launchActor());await reached.promise;s.service.dispose();const fresh=new LaunchService(s.f.store,s.n.native);fresh.observeNativeReceipt('temporarily-active',s.f.store.launch(s.request.operationId)!.nativeRequest!.pluginMetadata,'accepted');expect(s.f.store.launch(s.request.operationId)!.status.phase).toBe('succeeded');hold.reject(new Error('native creation rejected; deletion event unavailable'));expect(await pending).toMatchObject({phase:'indeterminate',threadId:null,retryable:false,candidate:{threadId:'temporarily-active',state:'failed'}});expect(s.n.harness.callsTo('threads.spawn')).toHaveLength(1);fresh.dispose();}finally{s.f.close();}
});
