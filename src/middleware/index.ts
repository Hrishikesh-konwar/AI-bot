import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { errors, jwtVerify, SignJWT } from 'jose';



const seedJwtIssuer = process.env.JWT_ISSUER;
const seedJwtAudience = process.env.JWT_AUDIENCE;
const seedJwtSubject = process.env.JWT_SUBJECT;
const seedJwtLifetime = process.env.JWT_LIFETIME;

function seedJwtKey(): Uint8Array | undefined {
    const secret = process.env.SEED_JWT_SECRET;
    if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
        console.error('SEED_JWT_SECRET must contain at least 32 bytes');
        return undefined;
    }
    return Buffer.from(secret, 'utf8');
}

export const seedTokenAuth: RequestHandler = (req, res, next) => {
    const token = process.env.SEED_API_TOKEN;

    if (!token || /\s/.test(token)) {
        console.error('SEED_API_TOKEN is missing or contains whitespace');
        res.status(503).json({ error: 'Seed authentication is not configured' });
        return;
    }

    const match = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') ?? '');
    const provided = Buffer.from(match?.[1] ?? '');
    const expected = Buffer.from(token);
    if (!match || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        res.set('WWW-Authenticate', 'Bearer');
        res.status(401).json({ error: 'Unauthorized' });
        return;
    }
    next();
};

export const issueSeedToken: RequestHandler = async (_req, res) => {
    console.log("Issuing seed token");
    const key = seedJwtKey();
    if (!key || !seedJwtIssuer || !seedJwtAudience || !seedJwtSubject) {
        console.error('Issue in seeding token', key, seedJwtIssuer, seedJwtAudience, seedJwtSubject);

        res.status(503).json({ error : "issue in seeding token" });
        return;
    }

    const token = await new SignJWT()
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(seedJwtIssuer)
        .setAudience(seedJwtAudience)
        .setSubject(seedJwtSubject)
        .setIssuedAt()
        .setExpirationTime(`${seedJwtLifetime}s`)
        .sign(key);
    res.set('Cache-Control', 'no-store');
    res.json({ token, expires_in: seedJwtLifetime });
};

export const seedAuth: RequestHandler = async (req, res, next) => {
    const key = seedJwtKey();
    if (!key || !seedJwtIssuer || !seedJwtAudience || !seedJwtSubject) {
        res.status(503).json({ error: 'Seed authentication is not configured' });
        return;
    }
    const match = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') ?? '');
    if (match) {
        try {
            await jwtVerify(match[1], key, {
                algorithms: ['HS256'],
                issuer: seedJwtIssuer,
                audience: seedJwtAudience,
                subject: seedJwtSubject,
                requiredClaims: ['exp', 'iat'],
                maxTokenAge: seedJwtLifetime ? `${seedJwtLifetime}s` : undefined,
            });
            next();
            return;
        } catch (error) {
            if (!(error instanceof errors.JOSEError)) {
                next(error);
                return;
            }
        }
    }
    res.set('WWW-Authenticate', 'Bearer');
    res.status(401).json({ error: 'Unauthorized' });
};

export function createRateLimiter({ limit, windowMs }: { limit: number; windowMs: number }): RequestHandler {
    return rateLimit({
        windowMs,
        limit,
        standardHeaders: 'draft-6',
        legacyHeaders: false,
        message: { error: 'Too many requests' },
    });
}
