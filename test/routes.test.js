import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Pinecone } from '@pinecone-database/pinecone';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';

test('routes preserve validation, chat, and seed behavior', async (t) => {
    const previousEnv = {
        REDIS_URL: process.env.REDIS_URL,
        PINECONE_API_KEY: process.env.PINECONE_API_KEY,
        PINECONE_INDEX: process.env.PINECONE_INDEX,
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
        SEED_API_TOKEN: process.env.SEED_API_TOKEN,
        SEED_JWT_SECRET: process.env.SEED_JWT_SECRET,
    };
    delete process.env.REDIS_URL;
    delete process.env.PINECONE_API_KEY;
    delete process.env.PINECONE_INDEX;
    process.env.SEED_API_TOKEN = 'test-seed-token';
    process.env.SEED_JWT_SECRET = 'a'.repeat(32);
    t.after(() => {
        for (const [key, value] of Object.entries(previousEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });

    const { default: routes } = await import('../dist/routes/index.js');
    const app = express();
    app.use(routes);
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (path, body, token) => fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
    });

    assert.equal(await (await fetch(`${base}/`)).text(), 'Hello World!');
    assert.equal(await (await fetch(`${base}/health`)).text(), 'Up and running');
    const tokenResponse = await post('/getToken', {}, 'test-seed-token');
    assert.equal(tokenResponse.status, 200);
    const { token } = await tokenResponse.json();
    const limited = await post('/getToken', {});
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: 'Too many requests' });
    const invalid = await post('/chat', { message: '  ' });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'message is required' });
    for (const path of ['/chat', '/uploadDoc']) {
        const response = await post(path, { message: 'question' }, token);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { error: 'Pinecone is not configured' });
    }

    process.env.PINECONE_API_KEY = 'test-key';
    process.env.PINECONE_INDEX = 'test-index';
    process.env.OPENAI_API_KEY = 'test-key';
    const queryVector = [0.1, 0.2];
    let upserted;
    const deleted = [];
    const index = {
        async query(request) {
            assert.deepEqual(request, { vector: queryVector, topK: 5, includeMetadata: true });
            return { matches: [{ metadata: { text: 'portfolio context' } }] };
        },
        async upsert({ records }) { upserted = records; },
        async listPaginated({ paginationToken }) {
            return paginationToken
                ? { vectors: [{ id: 'doc-99999' }] }
                : { vectors: [{ id: 'doc-0' }], pagination: { next: 'next-page' } };
        },
        async deleteMany({ ids }) { deleted.push(...ids); },
    };
    t.mock.method(Pinecone.prototype, 'index', () => index);
    t.mock.method(OpenAIEmbeddings.prototype, 'embedQuery', async (message) => {
        assert.equal(message, 'question');
        return queryVector;
    });
    t.mock.method(OpenAIEmbeddings.prototype, 'embedDocuments', async (chunks) => chunks.map(() => queryVector));
    t.mock.method(ChatOpenAI.prototype, 'invoke', async (messages) => {
        assert.match(messages[0].content, /portfolio context/);
        assert.equal(messages[1].content, 'question');
        return { content: 'answer' };
    });

    const chat = await post('/chat', { message: 'question' });
    assert.equal(chat.status, 200);
    assert.deepEqual(await chat.json(), { reply: 'answer' });
    const seed = await post('/uploadDoc', {}, token);
    assert.equal(seed.status, 200);
    assert.ok(upserted.length > 0);
    assert.deepEqual(await seed.json(), { count: upserted.length });
    assert.deepEqual(deleted, ['doc-99999']);
});

test('route rate limits are independent per IP and reset at their configured windows', async (t) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const previousToken = process.env.SEED_API_TOKEN;
    process.env.SEED_API_TOKEN = 'test-seed-token';
    t.after(() => {
        if (previousToken === undefined) delete process.env.SEED_API_TOKEN;
        else process.env.SEED_API_TOKEN = previousToken;
    });
    const { default: routes } = await import('../dist/routes/index.js');
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(routes);
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (path, ip) => fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ message: '' }),
    });

    const token = await post('/getToken', '192.0.2.1');
    assert.equal(token.status, 401);
    const tokenLimited = await post('/getToken', '192.0.2.1');
    assert.equal(tokenLimited.status, 429);
    assert.equal(tokenLimited.headers.get('retry-after'), '300');
    assert.deepEqual(await tokenLimited.json(), { error: 'Too many requests' });
    assert.equal((await post('/getToken', '192.0.2.2')).status, 401);

    for (let count = 1; count <= 10; count++) {
        const response = await post('/chat', '192.0.2.1');
        assert.equal(response.status, 400);
        assert.equal(response.headers.get('ratelimit-remaining'), String(10 - count));
    }
    const limited = await post('/chat', '192.0.2.1');
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    assert.deepEqual(await limited.json(), { error: 'Too many requests' });
    assert.equal((await post('/chat', '192.0.2.2')).status, 400);
    now += 59_999;
    assert.equal((await post('/chat', '192.0.2.1')).status, 429);
    now++;
    assert.equal((await post('/chat', '192.0.2.1')).status, 400);
    assert.equal((await post('/getToken', '192.0.2.1')).status, 429);
    now += 239_999;
    assert.equal((await post('/getToken', '192.0.2.1')).status, 429);
    now++;
    assert.equal((await post('/getToken', '192.0.2.1')).status, 401);
});
