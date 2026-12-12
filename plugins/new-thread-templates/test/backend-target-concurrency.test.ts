import { test, expect } from 'bun:test';
import { definition, nativeFixture } from './backend-fixtures';
import { createRenderContext } from '../model';
const clock = createRenderContext('UTC', 1790000000000);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const discovery = ['projects.defaultExecutionOptions', 'providers.list', 'providers.catalog'] as const;

test('target starts independent discovery together after admission, without waiting on defaults', async () => {
  const n = nativeFixture();
  const expected = await nativeFixture().native.resolve(definition(), { task: 'fix' }, undefined, undefined, clock);
  const defaults = deferred<typeof n.defaults>();
  const providers = deferred<typeof n.providers>();
  const catalog = deferred<Array<{ id: string; enabled: boolean }>>();
  n.harness.stub('projects.defaultExecutionOptions', () => defaults.promise);
  n.harness.stub('providers.list', () => providers.promise);
  n.harness.stub('providers.catalog', () => catalog.promise);
  const pending = n.native.resolve(definition(), { task: 'fix' }, undefined, undefined, clock);
  try {
    await turn();
    expect(discovery.map(path => n.harness.callsTo(path).length)).toEqual([1, 1, 1]);
    expect(n.harness.callsTo('providers.models')).toHaveLength(0);
    catalog.resolve([{ id: 'codex', enabled: true }]);
    providers.resolve(n.providers);
    await turn();
    expect(n.harness.callsTo('providers.models')).toHaveLength(0);
  } finally {
    defaults.resolve(n.defaults);
    providers.resolve(n.providers);
    catalog.resolve([{ id: 'codex', enabled: true }]);
    expect(await pending).toEqual(expected);
  }
  expect(n.harness.callsTo('providers.models')).toHaveLength(1);
  expect(n.harness.callsTo('threads.spawn')).toHaveLength(0);
});

test('discovery failures retain original precedence even when later reads reject first', async () => {
  const n = nativeFixture();
  const defaults = deferred<typeof n.defaults>();
  n.harness.stub('projects.defaultExecutionOptions', () => defaults.promise);
  n.harness.stub('providers.list', async () => { throw Error('providers failed'); });
  n.harness.stub('providers.catalog', async () => { throw Error('catalog failed'); });
  const pending = n.native.resolve(definition(), { task: 'fix' }, undefined, undefined, clock);
  // Attach before rejecting: every independent failure must be observed.
  const failed = pending.then(() => null, error => error);
  await turn();
  defaults.reject(Error('defaults failed'));
  expect((await failed)?.message).toBe('defaults failed');
  expect(n.harness.callsTo('providers.models')).toHaveLength(0);
  expect(n.harness.callsTo('threads.spawn')).toHaveLength(0);
});

for (const path of discovery) test(`${path} failure is surfaced and next target read recovers with fresh data`, async () => {
  const n = nativeFixture();
  let fail = true;
  n.harness.stub(path, async () => {
    if (fail) throw Error(`${path} unavailable`);
    return path === 'projects.defaultExecutionOptions' ? n.defaults
      : path === 'providers.list' ? n.providers : [{ id: 'codex', enabled: true }];
  });
  const first = await n.native.preview(definition(), { task: 'fix' });
  expect(first.effects).toBeNull();
  expect(first.issues[0]?.message).toBe(`${path} unavailable`);
  expect(n.harness.callsTo('providers.models')).toHaveLength(0);
  fail = false;
  n.defaults.model = 'fresh-model';
  n.models[0]!.model = 'fresh-model';
  const recovered = await n.native.preview(definition(), { task: 'fix' });
  expect(recovered.issues).toEqual([]);
  expect(recovered.effects?.execution.model).toBe('fresh-model');
  expect(n.harness.callsTo(path)).toHaveLength(2);
  expect(n.harness.callsTo('threads.spawn')).toHaveLength(0);
});

test('host and path rejection still precede all discovery', async () => {
  for (const guard of ['hosts.get', 'hosts.directory'] as const) {
    const n = nativeFixture();
    n.harness.stub(guard, async () => { throw Error(`${guard} rejected`); });
    const d = definition({ destination: { kind: 'existing-project', projectId: 'project-1', hostId: 'host-main', environment: { kind: 'local-source' } } });
    const result = await n.native.preview(d, { task: 'fix' });
    expect(result.effects).toBeNull();
    expect(result.issues[0]?.message).toBe(`${guard} rejected`);
    for (const path of discovery) expect(n.harness.callsTo(path)).toHaveLength(0);
    expect(n.harness.callsTo('providers.models')).toHaveLength(0);
  }
});

test('an earlier failure is reported while later discovery is still pending', async () => {
  const n = nativeFixture();
  const providers = deferred<typeof n.providers>();
  const catalog = deferred<Array<{ id: string; enabled: boolean }>>();
  n.harness.stub('projects.defaultExecutionOptions', async () => { throw Error('defaults failed immediately'); });
  n.harness.stub('providers.list', () => providers.promise);
  n.harness.stub('providers.catalog', () => catalog.promise);
  let result: Awaited<ReturnType<typeof n.native.preview>> | undefined;
  const pending = n.native.preview(definition(), { task: 'fix' }).then(value => { result = value; });
  try {
    await turn();
    expect(result?.issues[0]?.message).toBe('defaults failed immediately');
    expect(result?.effects).toBeNull();
  } finally {
    // Late failures must also be observed, even after returning the earlier error.
    providers.reject(Error('late providers failure'));
    catalog.reject(Error('late catalog failure'));
    await pending;
    await turn();
  }
  expect(n.harness.callsTo('providers.models')).toHaveLength(0);
});
