import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  objects: new Map<string, string>(),
  events: [] as { id: string }[],
  streams: new Map<string, object>(),
  picture: { file: 'p1_a.ts', last: 1, matchAnchors: [[1, 12000]], changes: [[0, 'own', 0], [0, 'opponent', 8], [0, 'synced', true]] },
}));

vi.mock('../auth.js', () => ({
  requireBroadcasterAuth: async (request: { headers: Record<string, unknown> }, reply: { code: (status: number) => { send: () => void } }) => {
    if (typeof request.headers['x-fixture-camera'] === 'string') return true;
    reply.code(401).send();
    return false;
  },
  broadcasterOf: async (request: { headers: Record<string, string> }) => `device:${request.headers['x-fixture-camera']}`,
  requireViewerAuth: () => true,
}));

vi.mock('../state.js', () => ({
  streamMeta: fixture.streams,
  collectors: { get: () => ({ getPartNumber: () => 1, getScoreboard: () => [fixture.picture] }) },
  matches: { summary: async (id: string) => id === 'match' ? { id } : null },
  minio: {
    readFileIfExists: async (key: string) => fixture.objects.get(key) ?? null,
    uploadBuffer: async (key: string, body: string) => { fixture.objects.set(key, body); },
  },
}));

vi.mock('../films.js', () => ({
  readFilmOgrafHistory: async () => [...fixture.events],
  appendFilmOgrafEvent: async (_streamId: string, _matchId: string, event: { id: string }) => { fixture.events.push(event); },
  recordingsOfFilm: () => [],
}));

import ografCameraRoutes, { saveConfirmedStopGraphic } from '../routes/ograf-camera-routes.js';
import scoreboardRoutes from '../routes/scoreboard-routes.js';

it('binds commands to the proven camera, acknowledges duplicates and accepts only a timed, confirmed end', async () => {
  const app = Fastify();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  vi.stubEnv('OGRAF_PI_PUBLIC_KEYS', JSON.stringify({ board: publicKey.export({ type: 'spki', format: 'pem' }) }));
  fixture.streams.set('primary', { matchId: 'match', cameraId: 'one', graphics: { cameraControlled: true }, partNumber: 1 });
  fixture.streams.set('secondary', { matchId: 'match', cameraId: 'two', graphics: { cameraControlled: true }, partNumber: 1 });
  await app.register(ografCameraRoutes);
  const send = (action: string, payload: object, stream = 'primary', camera: string | null = 'one') => app.inject({
    method: 'POST', url: `/api/streams/${stream}/ograf/${action}`, payload,
    ...(camera && { headers: { 'x-fixture-camera': camera } }),
  });
  try {
    expect((await send('challenge', { piId: 'board' }, 'primary', null)).statusCode).toBe(401);
    expect((await send('authority', { piId: 'board' })).statusCode).toBe(403);
    const { nonce } = (await send('challenge', { piId: 'board' })).json();
    const signed = Buffer.from(JSON.stringify({ version: 1, nonce, deviceId: 'board', timebaseId: 'boot', sampleTimeMs: 1000, replyTimeMs: 1010 }));
    const proof = { piId: 'board', nonce, payload: signed.toString('base64'), signature: sign(null, signed, privateKey).toString('base64') };
    expect((await send('authority', proof, 'secondary', 'two')).statusCode).toBe(403);
    expect((await send('authority', proof)).json().controlling).toBe(true);
    expect((await send('authority', proof)).statusCode).toBe(403);

    const secondaryNonce = (await send('challenge', { piId: 'board' }, 'secondary', 'two')).json().nonce;
    const secondarySigned = Buffer.from(JSON.stringify({ version: 1, nonce: secondaryNonce, deviceId: 'board', timebaseId: 'boot', sampleTimeMs: 1000, replyTimeMs: 1010 }));
    const secondaryProof = { piId: 'board', nonce: secondaryNonce, payload: secondarySigned.toString('base64'), signature: sign(null, secondarySigned, privateKey).toString('base64') };
    expect((await send('authority', secondaryProof, 'secondary', 'two')).json().controlling).toBe(false);

    const show = { version: 1, id: 'show', matchId: 'match', cameraId: 'one', type: 'show-panel', matchTimeMs: 12000, timebaseId: 'boot' };
    expect((await send('events', { ...show, cameraId: 'two' }, 'secondary', 'two')).statusCode).toBe(403);
    expect((await send('events', { ...show, timebaseId: 'wrong' })).statusCode).toBe(403);
    expect((await send('events', { ...show, timebaseId: undefined })).statusCode).toBe(403);
    const restarted = Fastify();
    await restarted.register(ografCameraRoutes);
    expect((await restarted.inject({ method: 'POST', url: '/api/streams/primary/ograf/events', headers: { 'x-fixture-camera': 'one' }, payload: show })).statusCode).toBe(403);
    await restarted.close();
    expect((await send('events', show)).json()).toEqual({ id: 'show', endsAtMs: 17000 });
    expect((await send('events', { ...show, unrelated: 'discarded' })).json()).toEqual({ id: 'show', endsAtMs: 17000 });
    expect(fixture.events).toEqual([expect.not.objectContaining({ timebaseId: 'boot' })]);
    const metaState = fixture.streams.get('primary') as Record<string, unknown>;
    Object.assign(metaState, { pausedAt: '2026-01-01T00:00:00Z', pauseType: 'period' });
    const pause = { ...show, id: 'pause', type: 'pause' };
    expect((await send('events', pause)).statusCode).toBe(200);
    expect((await send('events', pause)).statusCode).toBe(200);
    expect((await send('events', { ...show, id: 'during-pause' })).statusCode).toBe(409);
    Object.assign(metaState, { pausedAt: null, partNumber: 2, pauses: [{ n: 1, resumedAt: '2026-01-01T00:00:01Z' }] });
    const resume = { ...show, id: 'resume', type: 'resume', matchTimeMs: 14000 };
    const firstFrame = { ...resume, id: 'first-frame', type: 'first-frame' };
    expect((await send('events', resume)).statusCode).toBe(409);
    expect((await send('events', firstFrame)).statusCode).toBe(409);
    fixture.picture.matchAnchors = [[1, 14000]];
    expect((await send('events', resume)).statusCode).toBe(200);
    expect((await send('events', firstFrame)).statusCode).toBe(200);
    expect((await send('events', firstFrame)).statusCode).toBe(200);
    expect((await send('events', { ...firstFrame, matchTimeMs: 14001 })).statusCode).toBe(409);
    fixture.picture.matchAnchors = [[1, 12000]];
    const final = { ...show, id: 'final', type: 'final' };
    expect((await send('events', final)).statusCode).toBe(400);
    expect((await send('events', { ...final, reason: 'confirmed', matchTimeMs: 24000 })).statusCode).toBe(409);
    const confirmed = { ...final, reason: 'confirmed' };
    const meta = fixture.streams.get('primary') as Parameters<typeof saveConfirmedStopGraphic>[2];
    expect(await saveConfirmedStopGraphic(app, 'primary', meta, 'device:two', confirmed)).toBe(false);
    expect(await saveConfirmedStopGraphic(app, 'primary', meta, 'device:one', { ...confirmed, timebaseId: 'wrong' })).toBe(false);
    expect(await saveConfirmedStopGraphic(app, 'primary', meta, 'device:one', { ...confirmed, matchTimeMs: 24000 })).toBe(false);
    expect(await saveConfirmedStopGraphic(app, 'primary', meta, 'device:one', { ...confirmed, reason: 'automatic' })).toBe(false);
    fixture.picture.changes = [[0, 'synced', false]];
    expect(await saveConfirmedStopGraphic(app, 'primary', meta, 'device:one', confirmed)).toBe(true);
    expect(await saveConfirmedStopGraphic(app, 'primary', meta, 'device:one', confirmed)).toBe(true);
    expect(await saveConfirmedStopGraphic(app, 'primary', meta, 'device:one', { ...confirmed, id: 'another-final' })).toBe(false);
    expect((await send('events', confirmed)).json()).toEqual({ id: 'final' });
    expect((await send('events', { ...show, id: 'reopen' })).statusCode).toBe(409);
  } finally {
    await app.close();
    vi.unstubAllEnvs();
  }
});

it('returns the delayed HLS timeline created by accepted camera commands', async () => {
  const app = Fastify();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  vi.stubEnv('OGRAF_PI_PUBLIC_KEYS', JSON.stringify({ hls: publicKey.export({ type: 'spki', format: 'pem' }) }));
  const stream = { matchId: 'match', cameraId: 'one', graphics: { cameraControlled: true }, partNumber: 1,
    pausedAt: null as string | null, pauseType: 'timeout', pauses: [] as { n: number; resumedAt: string }[] };
  fixture.events.length = 0;
  fixture.objects.clear();
  fixture.streams.set('browser', stream);
  fixture.picture.changes = [[0, 'own', 0], [0, 'opponent', 8], [0, 'synced', true]];
  await app.register(ografCameraRoutes);
  await app.register(scoreboardRoutes);
  const path = '/api/streams/browser';
  const send = (action: string, payload: object) => app.inject({
    method: 'POST', url: `${path}/ograf/${action}`, headers: { 'x-fixture-camera': 'one' }, payload,
  });
  try {
    const nonce = (await send('challenge', { piId: 'hls' })).json().nonce;
    const sample = Buffer.from(JSON.stringify({ version: 1, nonce, deviceId: 'hls', timebaseId: 'boot', sampleTimeMs: 1000, replyTimeMs: 1010 }));
    expect((await send('authority', { piId: 'hls', nonce, payload: sample.toString('base64'),
      signature: sign(null, sample, privateKey).toString('base64') })).json().controlling).toBe(true);
    const event = async (id: string, type: string, matchTimeMs: number, payload = {}) => {
      fixture.picture.matchAnchors = [[1, matchTimeMs]];
      const response = await send('events', { id, type, matchTimeMs, version: 1, timebaseId: 'boot', matchId: 'match', cameraId: 'one', ...payload });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    expect(await event('large', 'show-scoreboard', 500, { durationMs: 1800 })).toEqual({ id: 'large', endsAtMs: 2300 });
    const panel = { durationMs: 3000 };
    expect(await event('panel', 'show-panel', 3500, panel)).toEqual(await event('panel', 'show-panel', 3500, panel));
    await event('stop', 'close', 4500, { targetId: 'panel' });
    stream.pausedAt = new Date().toISOString();
    await event('timeout', 'timeout', 5000);
    stream.pausedAt = null;
    stream.partNumber = 2;
    stream.pauses.push({ n: 1, resumedAt: new Date().toISOString() });
    await event('resume', 'resume', 5500);
    await event('picture', 'first-frame', 5800);
    await event('end', 'final', 12000, { reason: 'confirmed' });
    const response = await app.inject({ url: `${path}/scoreboard` });
    expect(response.statusCode).toBe(200);
    const { matchId, events } = response.json();
    expect(events).toHaveLength(7);
    const output = process.env.COURTSIDE_OGRAF_TEST_TIMELINE_FILE;
    if (output) await writeFile(output, JSON.stringify({ matchId, events }));
  } finally {
    await app.close();
    vi.unstubAllEnvs();
  }
});
