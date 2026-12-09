import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../server/app.ts';
import {
  AGENT_TOOLS,
  type AgentModel,
  type ModelMessage,
  type ModelTurn,
} from '../server/agent.ts';
import { providerTools, providerToolDefinitions } from '../server/agent-provider-tools.ts';
import { strictOutputSchema } from '../server/codex-cli.ts';
import { readFloorPlan } from '../server/floor-plan-reader.ts';
import { newProject } from '../shared/model.ts';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const reading = {
  units: 'metric',
  north: 'unknown',
  level: 'Ground floor',
  otherLevels: [],
  rooms: [
    {
      id: 'studio',
      name: 'Studio',
      kind: 'living',
      left: 0.1,
      top: 0.1,
      right: 0.9,
      bottom: 0.9,
      widthM: 6,
    },
  ],
  openings: [{ id: 'entry', kind: 'door', x: 0.5, y: 0.9 }],
  stairs: [],
  uncertainties: [],
};
const turn = (name: string, args: unknown): ModelTurn => ({
  calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  content: null,
  usage: { inputTokens: 900, outputTokens: 300, cost: 0.002 },
  truncated: false,
});

test('the reading tool is offered only on request and fits Codex structured output', () => {
  assert.ok(!providerTools(AGENT_TOOLS).some((tool) => tool.name === 'submit_floor_plan_reading'));
  const [definition] = providerToolDefinitions(
    providerTools(AGENT_TOOLS, ['submit_floor_plan_reading']),
  );
  assert.equal(definition.function.name, 'submit_floor_plan_reading');
  assert.doesNotThrow(() => strictOutputSchema(definition.function.parameters));
});

test('a malformed reading gets one corrective retry with the image still attached', async () => {
  const seen: ModelMessage[][] = [];
  const replies = [
    turn('submit_floor_plan_reading', {
      ...reading,
      rooms: [{ ...reading.rooms[0], right: 0.05 }],
    }),
    turn('submit_floor_plan_reading', reading),
  ];
  const client: AgentModel = {
    async complete(messages, _signal, toolNames) {
      assert.deepEqual(toolNames, ['submit_floor_plan_reading']);
      seen.push(messages);
      return replies.shift()!;
    },
  };
  const result = await readFloorPlan({ client, image: PNG, floor: 'Upper floor' });
  assert.equal(result.rooms[0].id, 'studio');
  assert.equal(seen.length, 2);
  assert.match(JSON.stringify(seen[0][1]), /Read only the floor labelled \\"Upper floor\\"/);
  assert.match(JSON.stringify(seen[1].at(-1)), /right\/bottom not greater/);
  assert.ok(JSON.stringify(seen[1]).includes(PNG));
});

test('two unusable readings fail without a third paid call', async () => {
  let calls = 0;
  const client: AgentModel = {
    async complete() {
      calls++;
      return turn('finish_design', { mode: 'question', reply: 'What is this?' });
    },
  };
  await assert.rejects(readFloorPlan({ client, image: PNG }), /could not produce a usable reading/);
  assert.equal(calls, 2);
});

test('the HTTP route returns the reading and usage without touching the saved house', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'terrain-plan-'));
  const application = await createApplication({
    directory,
    env: { AI_GATEWAY_API_KEY: 'test-only' },
    modelClient: { complete: async () => turn('submit_floor_plan_reading', reading) },
  });
  const saved = await application.store.save(newProject());
  const server = application.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/floor-plan/read`;
  const post = (body: unknown) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const response = await post({ image: PNG });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.reading.rooms[0].name, 'Studio');
  assert.equal(body.usage.calls, 1);
  assert.equal((await application.store.read()).revision, saved.revision);
  assert.equal((await post({ image: 'data:image/gif;base64,AAAA' })).status, 400);
});
