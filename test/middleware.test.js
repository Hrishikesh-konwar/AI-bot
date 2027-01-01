import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { issueSeedToken, seedAuth, seedTokenAuth } from '../dist/middleware/index.js';

async function serve(t, app) {
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    return `http://127.0.0.1:${server.address().port}`;
}

test('seed token exchange issues JWTs and seed authentication validates them', async (t) => {
    const previous = {
        SEED_API_TOKEN: process.env.SEED_API_TOKEN,
        SEED_JWT_SECRET: process.env.SEED_JWT_SECRET,
    };
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    delete process.env.SEED_API_TOKEN;
    delete process.env.SEED_JWT_SECRET;
    const app = express();
    app.use(express.json());
    app.post('/getToken', seedTokenAuth, issueSeedToken);
    app.post('/protected', seedAuth, (_req, res) => res.sendStatus(204));
    const base = await serve(t, app);
    const post = (path, authorization) => fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(authorization ? { authorization } : {}),
        },
        body: '{}',
    });
    assert.equal((await post('/getToken', 'Bearer anything')).status, 503);
    assert.equal((await post('/protected', 'Bearer anything')).status, 503);
    process.env.SEED_API_TOKEN = 'correct-secret';
    process.env.SEED_JWT_SECRET = 'short';
    assert.equal((await post('/getToken', 'Bearer correct-secret')).status, 503);
    process.env.SEED_JWT_SECRET = 'a'.repeat(32);
    for (const header of [undefined, 'Basic correct-secret', 'Bearer wrong', 'Bearer correct-secret-extra']) {
        const response = await post('/getToken', header);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get('www-authenticate'), 'Bearer');
    }
    const exchange = await post('/getToken', 'Bearer correct-secret');
    assert.equal(exchange.status, 200);
    assert.equal(exchange.headers.get('cache-control'), 'no-store');
    const { token, expires_in: expiresIn } = await exchange.json();
    assert.equal(expiresIn, 3600);
    const key = Buffer.from(process.env.SEED_JWT_SECRET);
    const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
    assert.equal(payload.exp - payload.iat, 3600);
    assert.equal((await post('/protected', `Bearer ${token}`)).status, 204);

    const makeToken = (signingKey, subject, issuedAt, expiresAt) => new SignJWT()
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer('ai-bot')
        .setAudience('ai-bot-seed')
        .setSubject(subject)
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAt)
        .sign(signingKey);
    const now = Math.floor(Date.now() / 1000);
    const invalidTokens = [
        'correct-secret',
        'invalid',
        await makeToken(Buffer.from('b'.repeat(32)), 'seed', now, now + 3600),
        await makeToken(key, 'seed', now - 3601, now - 1),
        await makeToken(key, 'seed', now - 3601, now + 3600),
        await makeToken(key, 'other', now, now + 3600),
        await new SignJWT().setProtectedHeader({ alg: 'HS256' })
            .setIssuer('ai-bot').setAudience('ai-bot-seed').setSubject('seed').setIssuedAt().sign(key),
    ];
    for (const invalid of invalidTokens) {
        const response = await post('/protected', `Bearer ${invalid}`);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get('www-authenticate'), 'Bearer');
    }
});

