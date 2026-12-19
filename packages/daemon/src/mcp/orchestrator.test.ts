import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { ResourceLimitError } from '../runner/executor.js';
import {
  createOrchestratorMcpServer,
  type OrchestratorBackend,
} from './orchestrator.js';

function makeFakeBackend(): OrchestratorBackend {
  return {
    listProfiles: async () => [{ id: 'prof_1', name: 'Codex Pro', provider: 'codex' }],
    delegateTask: async (input) => ({ id: 'task_abc', status: 'completed', ...input }),
    getTaskStatus: async (taskId) => ({ task: { id: taskId, status: 'running' } }),
    getTaskResult: async (taskId) => ({ task_id: taskId, branch_name: `agent/${taskId}` }),
    cancelTask: async (taskId) => ({ id: taskId, status: 'cancelled' }),
    createWorktree: async (taskId) => ({ id: taskId, worktree_path: `/repo/.vm-swarm-worktrees/${taskId}` }),
    cleanupTask: async (taskId) => ({ id: taskId, sandbox_name: null }),
  };
}

describe('Orchestrator MCP server', () => {
  it('exposes orchestration tools and returns profile & task payloads', async () => {
    const server = createOrchestratorMcpServer(makeFakeBackend());
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const listRes = await client.callTool({ name: 'list_profiles', arguments: {} });
    const content = listRes.content as Array<{ text: string }>;
    expect(JSON.parse(content[0].text)).toEqual([
      { id: 'prof_1', name: 'Codex Pro', provider: 'codex' },
    ]);

    const delRes = await client.callTool({
      name: 'delegate_task',
      arguments: {
        profile_id: 'prof_1',
        repo_path: '/Users/dev/app',
        prompt: 'Write tests',
      },
    });
    const delContent = delRes.content as Array<{ text: string }>;
    expect(JSON.parse(delContent[0].text).id).toBe('task_abc');

    await client.close();
    await server.close();
  });

  it('rejects recursive calls when invoked from a worker context', async () => {
    const server = createOrchestratorMcpServer(makeFakeBackend(), {
      isWorkerContext: true,
    });
    const client = new Client({ name: 'worker-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const res = await client.callTool({ name: 'list_profiles', arguments: {} });
    expect(res.isError).toBe(true);
    const content = res.content as Array<{ text: string }>;
    expect(content[0].text).toMatch(/Recursive isomer delegation is forbidden/i);

    await client.close();
    await server.close();
  });

  it('returns resource limit errors directly to the MCP orchestrator via isError', async () => {
    const backend = makeFakeBackend();
    backend.delegateTask = async () => {
      throw new ResourceLimitError(
        'Resource limit exceeded: cannot start a new container for "project-two".',
      );
    };
    const server = createOrchestratorMcpServer(backend);
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const res = await client.callTool({
      name: 'delegate_task',
      arguments: {
        profile_id: 'prof_1',
        repo_path: '/Users/dev/project-two',
        prompt: 'Run task over budget',
      },
    });
    expect(res.isError).toBe(true);
    const content = res.content as Array<{ text: string }>;
    expect(content[0].text).toMatch(/Resource limit exceeded.*project-two/);

    await client.close();
    await server.close();
  });
});
