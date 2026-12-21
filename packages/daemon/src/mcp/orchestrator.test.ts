import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import {
  ORCHESTRATOR_PROMPTS,
  ORCHESTRATOR_TOOL_PARAMS,
  ORCHESTRATOR_TOOLS,
} from '@vm-swarm/shared';
import { ResourceLimitError } from '../runner/executor.js';
import {
  createOrchestratorMcpServer,
  type OrchestratorBackend,
} from './orchestrator.js';

const FAKE_CAPABILITIES = {
  generated_at: '2026-12-19T00:00:00.000Z',
  profiles: [{ id: 'prof_1', name: 'Codex Pro', provider: 'codex', ready: true }],
  shared_env: [{ name: 'DATABASE_URL', scope: 'global', target: 'sandbox', secret: true }],
};

function makeFakeBackend(): OrchestratorBackend {
  return {
    getContext: async () => ({
      capabilities: FAKE_CAPABILITIES as never,
      instructions: '# Live briefing\nDelegate to prof_1. Shared: DATABASE_URL',
    }),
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

  it('injects the orchestrator briefing at initialize and serves it live on demand', async () => {
    const backend = makeFakeBackend();
    const { instructions } = await backend.getContext();
    const server = createOrchestratorMcpServer(backend, { instructions });
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    expect(client.getInstructions()).toContain('Delegate to prof_1');

    const caps = await client.callTool({ name: 'get_capabilities', arguments: {} });
    const capsContent = caps.content as Array<{ text: string }>;
    expect(JSON.parse(capsContent[0].text)).toEqual(FAKE_CAPABILITIES);

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain('orchestrate');
    const prompt = await client.getPrompt({
      name: 'orchestrate',
      arguments: { goal: 'Add dark mode', repo_path: '/Users/dev/app' },
    });
    const text = (prompt.messages[0].content as { text: string }).text;
    expect(text).toContain('# Live briefing');
    expect(text).toContain('Goal: Add dark mode');
    expect(text).toContain('Repository: /Users/dev/app');

    await client.close();
    await server.close();
  });

  it('exposes exactly the tools, parameters and prompts the dashboard catalog lists', async () => {
    const server = createOrchestratorMcpServer(makeFakeBackend());
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(ORCHESTRATOR_TOOLS).sort());
    for (const tool of tools) {
      const name = tool.name as keyof typeof ORCHESTRATOR_TOOLS;
      expect(tool.description).toBe(ORCHESTRATOR_TOOLS[name]);
      const catalog = ORCHESTRATOR_TOOL_PARAMS[name];
      const props = (tool.inputSchema.properties ?? {}) as Record<
        string,
        { type?: string; description?: string }
      >;
      expect(Object.keys(props).sort()).toEqual(catalog.map((p) => p.name).sort());
      expect([...(tool.inputSchema.required ?? [])].sort()).toEqual(
        catalog.filter((p) => p.required).map((p) => p.name).sort(),
      );
      for (const param of catalog) {
        expect(props[param.name].type).toBe(param.type);
        expect(props[param.name].description).toBe(param.description);
      }
    }

    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(Object.keys(ORCHESTRATOR_PROMPTS));
    const orchestrate = prompts[0];
    expect(orchestrate.description).toBe(ORCHESTRATOR_PROMPTS.orchestrate.description);
    expect(orchestrate.arguments?.map((a) => [a.name, Boolean(a.required)])).toEqual(
      ORCHESTRATOR_PROMPTS.orchestrate.args.map((a) => [a.name, a.required]),
    );

    await client.close();
    await server.close();
  });

  it('falls back to static instructions pointing at get_capabilities', async () => {
    const server = createOrchestratorMcpServer(makeFakeBackend());
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    expect(client.getInstructions()).toContain('get_capabilities');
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
    const caps = await client.callTool({ name: 'get_capabilities', arguments: {} });
    expect(caps.isError).toBe(true);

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
