import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import {
  LocalAgentHostStateSource,
  readLocalAgentHostEndpoints,
} from '../dist/agent-host.js';

const SESSION_ID = '00000000-0000-4000-8000-000000000000';
const projectPath = (name = 'agentkeys-project') => path.join(os.tmpdir(), name);
const projectUri = (name) => pathToFileURL(projectPath(name)).href;
const ipcPath = (name) => process.platform === 'win32'
  ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);

async function waitFor(predicate, message) {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function endpoint(overrides = {}) {
  return {
    type: 'editor',
    schemaVersion: 1,
    pid: process.pid,
    instanceId: 'test-instance',
    endpointPath: ipcPath('agentkeys-unused'),
    connectionToken: 'test-token',
    protocolVersion: '0.9.0',
    ...overrides,
  };
}

test('reads live shared and per-instance Agent Host endpoint metadata', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentkeys-agent-host-registry-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entries = path.join(directory, 'entries');
  fs.mkdirSync(entries);
  fs.writeFileSync(path.join(directory, 'metadata.json'), JSON.stringify([
    endpoint({ instanceId: 'shared' }),
    endpoint({ instanceId: 'dead', pid: 999_999_999 }),
    { schemaVersion: 1, type: 'editor', pid: process.pid },
  ]));
  fs.writeFileSync(path.join(entries, 'current.json'), JSON.stringify({
    type: 'editor',
    schemaVersion: 2,
    pid: process.pid,
    instanceId: 'current',
    endpoint: { type: 'socket', path: ipcPath('agentkeys-current') },
    connectionToken: 'current-token',
    protocolVersion: '0.9.0',
  }));

  assert.deepEqual(
    readLocalAgentHostEndpoints(directory).map(({ instanceId }) => instanceId).sort(),
    ['current', 'shared']
  );
});

async function hostFixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentkeys-agent-host-source-'));
  const socketPath = ipcPath(`ak-${randomUUID().slice(0, 8)}`);
  const token = 'source-test-token';
  const server = http.createServer();
  const webSockets = new WebSocketServer({ noServer: true });
  const requests = [];
  const states = [];
  const unavailable = [];
  const logs = [];
  let rejectedConnections = 0;
  const channel = 'ahp-chat:/11111111-1111-4111-8111-111111111111';
  let state = {
    resource: channel, title: '', modifiedAt: '2026-10-14T09:00:00Z', status: 8,
    activeTurn: { id: 'turn-1', responseParts: [] }, turns: [],
  };
  let catalog = options.catalog ?? (options.discoveryOnly ? [] : [{
    resource: `ahp-session:/${SESSION_ID}`, provider: 'copilotcli',
    workingDirectories: [projectUri()], defaultChat: channel,
    title: '', status: 8, createdAt: '', modifiedAt: '',
  }]);
  let replay = [];
  let seq = 10;

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.searchParams.get('tkn') !== token) {
      rejectedConnections++;
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    webSockets.handleUpgrade(request, socket, head, (webSocket) => {
      webSockets.emit('connection', webSocket, request);
    });
  });
  webSockets.on('connection', (webSocket) => {
    webSocket.on('message', (data) => {
      const request = JSON.parse(data.toString());
      requests.push(request);
      if (request.method === 'initialize') {
        webSocket.send(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { protocolVersion: '0.9.0', serverSeq: seq, snapshots: [] },
        }));
      } else if (request.method === 'reconnect') {
        webSocket.send(JSON.stringify({
          jsonrpc: '2.0', id: request.id,
          result: options.snapshotReconnect
            ? { type: 'snapshot', snapshots: [
                { resource: 'ahp-root://', fromSeq: seq, state: { agents: [] } },
                { resource: channel, fromSeq: seq, state },
              ] }
            : { type: 'replay', actions: replay, missing: [] },
        }));
      } else if (request.method === 'listSessions') {
        const first = !request.params.cursor;
        webSocket.send(JSON.stringify({
          jsonrpc: '2.0', id: request.id,
          result: options.paginated && first
            ? { items: [], nextCursor: 'page-2' } : { items: catalog },
        }));
      } else if (request.method === 'subscribe') {
        if (options.actionDuringSubscribe) {
          webSocket.send(JSON.stringify({
            jsonrpc: '2.0', method: 'action',
            params: { channel, serverSeq: seq + 1, action: questionAction() },
          }));
        }
        webSocket.send(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            snapshot: {
              resource: request.params.channel,
              state: options.snapshotState ?? { ...state, resource: request.params.channel },
              fromSeq: seq,
            },
          },
        }));
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  fs.writeFileSync(path.join(directory, 'metadata.json'), JSON.stringify([
    endpoint({
      schemaVersion: options.schemaVersion ?? 2,
      endpointPath: socketPath,
      endpoint: { type: 'socket', path: socketPath },
      connectionToken: options.invalidToken ? 'wrong-token' : token,
    }),
  ]));

  const source = new LocalAgentHostStateSource({
    registryPath: directory,
    retryMs: 20,
    requestTimeoutMs: 1_000,
    log: (...values) => logs.push(values.join(' ')),
  });
  t.after(async () => {
    source.stop();
    for (const client of webSockets.clients) client.terminate();
    await new Promise((resolve) => webSockets.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
    if (process.platform !== 'win32') fs.rmSync(socketPath, { force: true });
  });
  source.start(
    (sessionId, state, descriptor) => states.push({ sessionId, state, descriptor }),
    (sessionIds) => unavailable.push(...sessionIds)
  );
  if (!options.discoveryOnly) source.setSessions([SESSION_ID]);
  return {
    source, requests, states, unavailable, logs, channel, webSockets,
    rejectedConnections: () => rejectedConnections,
    action(action, serverSeq = ++seq) {
      for (const client of webSockets.clients) client.send(JSON.stringify({
        jsonrpc: '2.0', method: 'action', params: { channel, serverSeq, action },
      }));
    },
    setReplay(actions) { replay = actions; },
    setState(value) { state = { ...state, ...value }; },
    setCatalog(value) {
      catalog = value;
      for (const client of webSockets.clients) client.send(JSON.stringify({
        jsonrpc: '2.0', method: 'root/sessionAdded',
        params: { channel: 'ahp-root://', summary: value[0] },
      }));
    },
    summaryChanged(session, changes) {
      for (const client of webSockets.clients) client.send(JSON.stringify({
        jsonrpc: '2.0', method: 'root/sessionSummaryChanged',
        params: { channel: 'ahp-root://', session, changes },
      }));
    },
    removeSession(session) {
      catalog = catalog.filter((entry) => entry.resource !== session);
      for (const client of webSockets.clients) client.send(JSON.stringify({
        jsonrpc: '2.0', method: 'root/sessionRemoved',
        params: { channel: 'ahp-root://', session },
      }));
    },
  };
}

test('rejects empty Agent Host chat snapshots', async (t) => {
  const host = await hostFixture(t, { snapshotState: {} });
  await waitFor(() => host.logs.some((log) => log.includes('subscription')), 'empty snapshot was not rejected');
  assert.equal(host.states.length, 0);
});

function questionAction() {
  return {
    type: 'chat/inputRequested',
    request: { id: 'question-1', purpose: 'askUser', questions: [] },
  };
}

test('subscribes once and applies ordered actions using the shared chat reducer', async (t) => {
  const host = await hostFixture(t);
  const { requests, states, source, channel } = host;
  await waitFor(() => states.length === 1, 'initial snapshot was not delivered');
  const initialize = requests.find((request) => request.method === 'initialize');
  assert.deepEqual(initialize.params, {
    channel: 'ahp-root://',
    protocolVersions: ['0.9.0', '1.0.0'],
    clientId: initialize.params.clientId,
    initialSubscriptions: ['ahp-root://'],
  });
  assert.equal(requests.find((request) => request.method === 'subscribe').params.channel, channel);
  assert.equal(states[0].sessionId, SESSION_ID);
  assert.equal(states[0].state.activeTurn.id, 'turn-1');

  host.action(questionAction());
  host.action(questionAction(), 10);
  host.action(questionAction(), 11);
  await waitFor(() => states.length === 2, 'action was not reduced');
  assert.equal(requests.filter((request) => request.method === 'subscribe').length, 1);
  assert.equal(states[1].state.activeTurn.responseParts[0].request.id, 'question-1');
  assert.equal(states[1].state.status, 24);
  host.action({ type: 'chat/inputCompleted', requestId: 'question-1', response: 'cancel' });
  await waitFor(() => states.length === 3, 'input completion was not reduced');
  assert.equal(states[2].state.status, 8);

  source.setSessions([]);
  host.removeSession(`ahp-session:/${SESSION_ID}`);
  await waitFor(
    () => requests.some((request) => request.method === 'unsubscribe'),
    'removing a bound session did not unsubscribe its chat channel'
  );
  assert.equal(
    requests.find((request) => request.method === 'unsubscribe').params.channel,
    channel
  );
});

test('buffers actions arriving before the subscription snapshot response', async (t) => {
  const host = await hostFixture(t, { actionDuringSubscribe: true });
  await waitFor(() => host.states.length === 2, 'buffered action was lost');
  assert.equal(host.states[0].state.status, 8);
  assert.equal(host.states[1].state.status, 24);
});

test('reconnects with the same client identity and replays missed actions', async (t) => {
  const host = await hostFixture(t);
  await waitFor(() => host.states.length === 1, 'initial snapshot missing');
  host.setReplay([{ channel: host.channel, serverSeq: 11, action: questionAction() }]);
  for (const client of host.webSockets.clients) client.terminate();
  await waitFor(() => host.states.length === 2, 'reconnect replay missing');
  assert.ok(host.unavailable.includes(SESSION_ID));
  assert.equal(host.states[1].state.status, 24);
  const reconnect = host.requests.find((request) => request.method === 'reconnect');
  assert.equal(reconnect.params.clientId, host.requests[0].params.clientId);
  assert.equal(reconnect.params.lastSeenServerSeq, 10);
  assert.deepEqual(reconnect.params.subscriptions, ['ahp-root://', host.channel]);
  assert.equal(host.requests.filter((request) => request.method === 'subscribe').length, 1);
});

test('accepts authoritative reconnect snapshots when replay is unavailable', async (t) => {
  const host = await hostFixture(t, { snapshotReconnect: true });
  await waitFor(() => host.states.length === 1, 'initial snapshot missing');
  host.setState({ status: 24, activeTurn: {
    id: 'turn-1', responseParts: [{ kind: 'inputRequest', request: questionAction().request }],
  } });
  for (const client of host.webSockets.clients) client.terminate();
  await waitFor(() => host.states.length === 2, 'reconnect snapshot missing');
  assert.equal(host.states[1].state.status, 24);
});

test('discovers catalog sessions and follows root notifications', async (t) => {
  const host = await hostFixture(t, { discoveryOnly: true, paginated: true });
  await waitFor(() => host.requests.some((request) => request.params.cursor === 'page-2'), 'catalog pagination missing');
  host.setCatalog([{
    resource: `copilotcli:/${SESSION_ID}`, provider: 'copilotcli',
    workingDirectories: [projectUri()], defaultChat: host.channel,
    title: '', status: 8, createdAt: '', modifiedAt: '',
  }]);
  await waitFor(() => host.states.length === 1, 'catalog session was not subscribed');
  assert.deepEqual(host.states[0].descriptor, {
    id: SESSION_ID, cwd: projectPath(),
    resource: `agent-host-copilotcli:/${SESSION_ID}`, chatResource: host.channel,
  });
  assert.equal(host.requests.filter((request) => request.method === 'listSessions').length, 2);
});

test('idle catalog entries subscribe only when activity starts and advertised chat URIs are used', async (t) => {
  const resource = `ahp-session:/${SESSION_ID}`;
  const catalog = [{
    resource, provider: 'claude', workingDirectories: [projectUri()],
    defaultChat: 'ahp-chat:/advertised-chat', title: '', status: 1, createdAt: '', modifiedAt: '',
  }];
  const host = await hostFixture(t, { discoveryOnly: true, catalog });
  await waitFor(() => host.requests.some((request) => request.method === 'listSessions'), 'catalog request missing');
  assert.equal(host.requests.filter((request) => request.method === 'subscribe').length, 0);
  host.summaryChanged(resource, { status: 8 });
  await waitFor(() => host.states.length === 1, 'active catalog entry missing');
  assert.equal(host.requests.find((request) => request.method === 'subscribe').params.channel, 'ahp-chat:/advertised-chat');
  assert.equal(host.states[0].descriptor.resource, `agent-host-claude:/${SESSION_ID}`);
  host.summaryChanged(resource, { workingDirectories: [projectUri('new-project')] });
  await waitFor(() => host.states.length === 2, 'working-directory update missing');
  assert.equal(host.states[1].descriptor.cwd, projectPath('new-project'));
  assert.equal(host.requests.filter((request) => request.method === 'listSessions').length, 1);
});

for (const stage of ['initial catalog', 'root update']) {
  test(`sessions without a default chat do not disrupt other sessions during ${stage}`, async (t) => {
    const pendingId = '00000000-0000-4000-8000-000000000001';
    const pending = {
      resource: `ahp-session:/${pendingId}`, provider: 'copilotcli',
      workingDirectories: [projectUri('pending-project')],
      title: '', status: 8, createdAt: '', modifiedAt: '',
    };
    const valid = {
      ...pending, resource: `ahp-session:/${SESSION_ID}`,
      defaultChat: 'ahp-chat:/11111111-1111-4111-8111-111111111111',
    };
    const host = await hostFixture(t, {
      discoveryOnly: true,
      catalog: stage === 'initial catalog' ? [pending, valid] : [valid],
    });
    await waitFor(() => host.states.length === 1, 'valid session was not tracked');
    assert.equal(host.states[0].sessionId, SESSION_ID);
    if (stage === 'root update') host.setCatalog([pending, valid]);

    // A subsequent root update confirms the catalog consumer survived the incomplete entry.
    host.summaryChanged(valid.resource, { workingDirectories: [projectUri('updated-project')] });
    await waitFor(
      () => host.states.some(({ descriptor }) => descriptor.cwd === projectPath('updated-project')),
      'valid session stopped receiving catalog updates'
    );
    assert.equal(host.requests.filter(({ method }) => method === 'subscribe').length, 1);
    assert.ok(host.states.every(({ sessionId }) => sessionId === SESSION_ID));
    host.action(questionAction());
    await waitFor(() => host.states.some(({ state }) => state.status === 24), 'valid chat action was lost');

    host.summaryChanged(pending.resource, { defaultChat: 'ahp-chat:/newly-advertised-chat' });
    await waitFor(
      () => host.states.some(({ sessionId }) => sessionId === pendingId),
      'session was not tracked after advertising its chat'
    );
    assert.equal(
      host.states.find(({ sessionId }) => sessionId === pendingId).descriptor.chatResource,
      'ahp-chat:/newly-advertised-chat'
    );
    assert.equal(host.requests.filter(({ method }) => method === 'initialize').length, 1);
    assert.equal(host.requests.filter(({ method }) => method === 'reconnect').length, 0);
    assert.deepEqual(host.unavailable, []);
    assert.deepEqual(host.logs, []);
  });
}

test('unknown chat actions fail closed without logging payloads or endpoint credentials', async (t) => {
  const host = await hostFixture(t);
  await waitFor(() => host.states.length === 1, 'initial snapshot missing');
  host.action({ type: 'chat/futureState', secret: 'private-input' });
  await waitFor(() => host.unavailable.includes(SESSION_ID), 'unknown action did not invalidate state');
  assert.ok(host.logs.some((line) => line.includes('state failed')));
  assert.ok(host.logs.every((line) => !line.includes('private-input') && !line.includes('source-test-token')));
});

test('does not subscribe to a target absent from the host catalog', async (t) => {
  const host = await hostFixture(t, { catalog: [] });
  await waitFor(() => host.requests.some((request) => request.method === 'listSessions'), 'catalog request missing');
  assert.equal(host.requests.some((request) => request.method === 'subscribe'), false);
  assert.equal(host.states.length, 0);
});

for (const schemaVersion of [1, 2]) {
  test(`authenticates over native IPC using endpoint schema ${schemaVersion}`, async (t) => {
    const host = await hostFixture(t, { schemaVersion });
    await waitFor(() => host.states.length === 1, 'authenticated native IPC snapshot missing');
    assert.equal(host.rejectedConnections(), 0);
    assert.equal(host.states[0].descriptor.cwd, projectPath());
  });
}

test('invalid IPC credentials cannot discover or subscribe to sessions', async (t) => {
  const host = await hostFixture(t, { invalidToken: true });
  await waitFor(() => host.logs.length > 0, 'authentication failure not reported');
  assert.ok(host.rejectedConnections() > 0);
  assert.deepEqual(host.requests, []);
  assert.deepEqual(host.states, []);
  assert.ok(host.logs.every((line) => !line.includes('wrong-token')));
});
