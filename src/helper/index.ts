import { OpenAIEmbeddings } from '@langchain/openai';
import { Pinecone } from '@pinecone-database/pinecone';
import { createSemanticCache } from '../semantic-cache.js';

export class PineconeConfigurationError extends Error {
    constructor() {
        super('Pinecone is not configured');
    }
}

export const cache = process.env.REDIS_URL && process.env.PINECONE_INDEX && process.env.PINECONE_API_KEY
    ? createSemanticCache(process.env.REDIS_URL, `${process.env.PINECONE_API_KEY}:${process.env.PINECONE_INDEX}`)
    : undefined;

export async function cacheAttempt<T>(operation: () => Promise<T>): Promise<T | undefined> {
    try {
        return await operation();
    } catch (error) {
        console.error('Semantic cache unavailable:', error);
        return undefined;
    }
}

// Seeding and retrieval must use the same embedding model
export function createEmbeddings() {
    return new OpenAIEmbeddings({
        model: 'text-embedding-3-small',
        apiKey: process.env.OPENAI_API_KEY,
    });
}

export function getPineconeIndex() {
    const { PINECONE_API_KEY, PINECONE_INDEX } = process.env;
    if (!PINECONE_API_KEY || !PINECONE_INDEX) {
        throw new PineconeConfigurationError();
    }
    return new Pinecone({ apiKey: PINECONE_API_KEY }).index({ name: PINECONE_INDEX });
}
