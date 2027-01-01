import { createHash, randomUUID } from 'node:crypto';
import { createRedisSender, type RedisSend } from './helper/redis.js';

const dimensions = 1536;
const ttlSeconds = 24 * 60 * 60;
const maxDistance = 0.05;

const currentGeneration = `
if redis.call('EXISTS', KEYS[2]) == 1 then return nil end
redis.call('SET', KEYS[1], ARGV[1], 'NX')
return redis.call('GET', KEYS[1])
`;
const readExact = `
if redis.call('EXISTS', KEYS[2]) == 1 or redis.call('GET', KEYS[1]) ~= ARGV[1] then return nil end
return redis.call('HGET', KEYS[3], 'reply')
`;
const writeEntry = `
if redis.call('EXISTS', KEYS[2]) == 1 or redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[3], 'generation', ARGV[1], 'reply', ARGV[2], 'embedding', ARGV[3])
redis.call('EXPIRE', KEYS[3], ARGV[4])
return 1
`;
const beginSeed = `
if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
redis.call('SET', KEYS[2], ARGV[1])
redis.call('SET', KEYS[1], ARGV[2])
return 1
`;
const endSeed = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('DEL', KEYS[2])
return 1
`;

function hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
}

function newToken() {
    return randomUUID().replaceAll('-', '');
}

function vectorBuffer(vector: number[]) {
    if (vector.length !== dimensions || vector.some((value) => !Number.isFinite(value))) {
        throw new Error(`Expected a ${dimensions}-dimensional finite embedding`);
    }
    return Buffer.from(new Float32Array(vector).buffer);
}

export class SemanticCache {
    private readonly prefix: string;
    private readonly index: string;
    private readonly generationKey: string;
    private readonly lockKey: string;

    constructor(private readonly send: RedisSend, namespace: string) {
        this.prefix = `portfolio-cache:v1:${hash(namespace)}:`;
        this.index = `${this.prefix}index`;
        this.generationKey = `${this.prefix}generation`;
        this.lockKey = `${this.prefix}seed-lock`;
    }

    async initialize() {
        try {
            await this.send([
                'FT.CREATE', this.index, 'ON', 'HASH', 'PREFIX', '1', `${this.prefix}entry:`,
                'SCHEMA', 'generation', 'TAG', 'reply', 'TEXT', 'NOINDEX',
                'embedding', 'VECTOR', 'FLAT', '6', 'TYPE', 'FLOAT32', 'DIM', String(dimensions),
                'DISTANCE_METRIC', 'COSINE',
            ]);
        } catch (error) {
            if (!(error instanceof Error) || !error.message.includes('Index already exists')) throw error;
        }
    }

    async generation(): Promise<string | undefined> {
        const result = await this.send([
            'EVAL', currentGeneration, '2', this.generationKey, this.lockKey, newToken(),
        ]);
        if (result === null) return undefined;
        if (typeof result !== 'string') throw new Error('Invalid cache generation response');
        return result;
    }

    private entryKey(generation: string, message: string) {
        return `${this.prefix}entry:${generation}:${hash(message)}`;
    }

    async exact(generation: string, message: string): Promise<string | undefined> {
        const result = await this.send([
            'EVAL', readExact, '3', this.generationKey, this.lockKey,
            this.entryKey(generation, message), generation,
        ]);
        if (result === null) return undefined;
        if (typeof result !== 'string') throw new Error('Invalid cached reply');
        return result;
    }

    async similar(generation: string, vector: number[]): Promise<string | undefined> {
        const result = await this.send([
            'FT.SEARCH', this.index,
            `@generation:{${generation}}=>[KNN 1 @embedding $vector AS distance]`,
            'PARAMS', '2', 'vector', vectorBuffer(vector), 'SORTBY', 'distance',
            'RETURN', '2', 'reply', 'distance', 'LIMIT', '0', '1', 'DIALECT', '2',
        ]);
        if (!Array.isArray(result) || typeof result[0] !== 'number') {
            throw new Error('Invalid semantic cache search response');
        }
        if (result[0] === 0) return undefined;
        const fields = result[2];
        if (!Array.isArray(fields)) throw new Error('Invalid semantic cache search fields');
        const replyIndex = fields.indexOf('reply');
        const distanceIndex = fields.indexOf('distance');
        const reply = fields[replyIndex + 1];
        const distance = Number(fields[distanceIndex + 1]);
        if (replyIndex < 0 || distanceIndex < 0 || typeof reply !== 'string' || !Number.isFinite(distance)) {
            throw new Error('Invalid semantic cache search result');
        }
        if (distance > maxDistance || await this.generation() !== generation) return undefined;
        return reply;
    }

    async store(generation: string, message: string, vector: number[], reply: string) {
        await this.send([
            'EVAL', writeEntry, '3', this.generationKey, this.lockKey,
            this.entryKey(generation, message), generation, reply, vectorBuffer(vector), String(ttlSeconds),
        ]);
    }

    async beginSeed(): Promise<string> {
        const token = newToken();
        const result = await this.send([
            'EVAL', beginSeed, '2', this.generationKey, this.lockKey, token, newToken(),
        ]);
        if (result !== 1) throw new Error('A seed operation is already in progress or its cache lock requires recovery');
        return token;
    }

    async endSeed(token: string) {
        const result = await this.send([
            'EVAL', endSeed, '2', this.generationKey, this.lockKey, token, newToken(),
        ]);
        if (result !== 1) throw new Error('Could not release the seed cache lock');
    }
}

export function createSemanticCache(url: string, namespace: string): SemanticCache {
    const send = createRedisSender(url);

    const cache = new SemanticCache(send, namespace);
    let initialized: Promise<void> | undefined;
    // All operations share index initialization, including the first concurrent requests.
    const initializedCache = new SemanticCache(async (command) => {
        initialized ??= cache.initialize().catch((error) => {
            initialized = undefined;
            throw error;
        });
        await initialized;
        try {
            return await send(command);
        } catch (error) {
            initialized = undefined;
            throw error;
        }
    }, namespace);
    return initializedCache;
}
