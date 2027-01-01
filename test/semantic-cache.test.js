import test from 'node:test';
import assert from 'node:assert/strict';
import { SemanticCache } from '../dist/semantic-cache.js';

function fakeRedis() {
    const values = new Map();
    const entries = new Map();
    const commands = [];
    let searchResult = [0];
    const send = async (command) => {
        commands.push(command);
        const [name, script, , generationKey, lockKey, ...args] = command;
        if (name === 'FT.CREATE') return 'OK';
        if (name === 'FT.SEARCH') return searchResult;
        assert.equal(name, 'EVAL');
        if (script.includes("redis.call('HGET'")) {
            const [entryKey, generation] = args;
            return values.has(lockKey) || values.get(generationKey) !== generation
                ? null : entries.get(entryKey)?.reply ?? null;
        }
        if (script.includes("redis.call('HSET'")) {
            const [entryKey, generation, reply, vector, ttl] = args;
            if (values.has(lockKey) || values.get(generationKey) !== generation) return 0;
            entries.set(entryKey, { generation, reply, vector, ttl });
            return 1;
        }
        if (script.includes("redis.call('DEL'")) {
            const [token, generation] = args;
            if (values.get(lockKey) !== token) return 0;
            values.set(generationKey, generation);
            values.delete(lockKey);
            return 1;
        }
        if (script.includes("redis.call('SET', KEYS[2]")) {
            const [token, generation] = args;
            if (values.has(lockKey)) return 0;
            values.set(lockKey, token);
            values.set(generationKey, generation);
            return 1;
        }
        if (values.has(lockKey)) return null;
        if (!values.has(generationKey)) values.set(generationKey, args[0]);
        return values.get(generationKey);
    };
    return {
        send, commands, entries,
        setSearchResult: (result) => { searchResult = result; },
    };
}

const vector = () => Array.from({ length: 1536 }, (_, index) => index === 0 ? 1 : 0);

test('stores exact replies with a 24-hour TTL and preserves the message key', async () => {
    const redis = fakeRedis();
    const cache = new SemanticCache(redis.send, 'index');
    await cache.initialize();
    const generation = await cache.generation();
    await cache.store(generation, 'What is the role?', vector(), 'Engineering lead');

    assert.equal(await cache.exact(generation, 'What is the role?'), 'Engineering lead');
    assert.equal(await cache.exact(generation, 'What is the role'), undefined);
    const [entry] = redis.entries.values();
    assert.equal(entry.ttl, '86400');
    assert.equal(entry.vector.length, 1536 * 4);
});

test('returns only semantic matches at or above cosine similarity 0.95', async () => {
    const redis = fakeRedis();
    const cache = new SemanticCache(redis.send, 'index');
    const generation = await cache.generation();
    redis.setSearchResult([1, 'entry', ['reply', 'cached', 'distance', '0.05']]);
    assert.equal(await cache.similar(generation, vector()), 'cached');
    redis.setSearchResult([1, 'entry', ['reply', 'cached', 'distance', '0.0501']]);
    assert.equal(await cache.similar(generation, vector()), undefined);
    redis.setSearchResult([0]);
    assert.equal(await cache.similar(generation, vector()), undefined);
    await assert.rejects(() => cache.similar(generation, [1]), /1536-dimensional/);
});

test('reseeding blocks caching and invalidates in-flight and existing entries', async () => {
    const redis = fakeRedis();
    const cache = new SemanticCache(redis.send, 'index');
    const before = await cache.generation();
    await cache.store(before, 'question', vector(), 'old answer');
    const token = await cache.beginSeed();
    assert.equal(await cache.generation(), undefined);
    assert.equal(await cache.exact(before, 'question'), undefined);
    await cache.store(before, 'another question', vector(), 'old answer');
    await assert.rejects(() => cache.beginSeed(), /already in progress/);
    await cache.endSeed(token);
    const after = await cache.generation();
    assert.notEqual(after, before);
    assert.equal(await cache.exact(after, 'question'), undefined);
    assert.equal(await cache.exact(after, 'another question'), undefined);
    redis.setSearchResult([1, 'entry', ['reply', 'old answer', 'distance', '0']]);
    assert.equal(await cache.similar(before, vector()), undefined);
});

test('discards a semantic hit if seeding starts during the search', async () => {
    const redis = fakeRedis();
    let cache;
    let token;
    const send = async (command) => {
        const result = await redis.send(command);
        if (command[0] === 'FT.SEARCH') token = await cache.beginSeed();
        return result;
    };
    cache = new SemanticCache(send, 'index');
    const generation = await cache.generation();
    redis.setSearchResult([1, 'entry', ['reply', 'old answer', 'distance', '0']]);
    assert.equal(await cache.similar(generation, vector()), undefined);
    await cache.endSeed(token);
});

test('surfaces malformed search results and seed lock errors', async () => {
    const redis = fakeRedis();
    const cache = new SemanticCache(redis.send, 'index');
    const generation = await cache.generation();
    redis.setSearchResult([1, 'entry', ['reply', 'cached']]);
    await assert.rejects(() => cache.similar(generation, vector()), /Invalid semantic cache search result/);
    await assert.rejects(() => cache.endSeed('not-the-owner'), /release the seed cache lock/);
});
