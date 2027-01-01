import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { Pinecone } from '@pinecone-database/pinecone';
import { OpenAIEmbeddings } from '@langchain/openai';
import { SignJWT } from 'jose';

function makePdf(text) {
    const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const [i, object] of objects.entries()) {
        offsets.push(Buffer.byteLength(pdf));
        pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    }
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
    for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf);
}

test('authenticated document uploads replace indexed content', async (t) => {
    const env = {
        REDIS_URL: undefined,
        PINECONE_API_KEY: 'test-key',
        PINECONE_INDEX: 'test-index',
        OPENAI_API_KEY: 'test-key',
        SEED_JWT_SECRET: 'a'.repeat(32),
        JWT_ISSUER: 'test-issuer',
        JWT_AUDIENCE: 'test-audience',
        JWT_SUBJECT: 'test-subject',
        JWT_LIFETIME: '3600',
    };
    const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });

    let upserted;
    const deleted = [];
    t.mock.method(Pinecone.prototype, 'index', () => ({
        async upsert({ records }) { upserted = records; },
        async listPaginated() { return { vectors: [{ id: 'doc-0' }, { id: 'doc-9' }] }; },
        async deleteMany({ ids }) { deleted.push(...ids); },
    }));
    t.mock.method(OpenAIEmbeddings.prototype, 'embedDocuments', async (chunks) => chunks.map(() => [0.1, 0.2]));

    const { default: routes } = await import('../dist/routes/index.js');
    const app = express();
    app.use(routes);
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const url = `http://127.0.0.1:${server.address().port}/uploadDoc`;
    const token = await new SignJWT()
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(env.JWT_ISSUER)
        .setAudience(env.JWT_AUDIENCE)
        .setSubject(env.JWT_SUBJECT)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(Buffer.from(env.SEED_JWT_SECRET));
    const upload = (data, name, auth = true) => {
        const form = new FormData();
        if (data !== undefined) form.append('file', new Blob([data]), name);
        else form.append('other', 'value');
        return fetch(url, { method: 'POST', headers: auth ? { authorization: `Bearer ${token}` } : {}, body: form });
    };

    assert.equal((await upload('private content', 'doc.txt', false)).status, 401);
    assert.equal((await upload(undefined)).status, 400);
    assert.equal((await upload('invalid', 'doc.pdf')).status, 400);
    assert.equal((await upload('invalid', 'doc.exe')).status, 400);
    assert.equal((await upload('   ', 'empty.txt')).status, 400);
    assert.equal((await upload(new Uint8Array([0xff]), 'invalid.txt')).status, 400);
    assert.equal((await upload(new Uint8Array(10 * 1024 * 1024), 'large.exe')).status, 400);
    assert.equal((await upload(new Uint8Array(10 * 1024 * 1024 + 1), 'large.txt')).status, 413);
    assert.equal(upserted, undefined);

    const textResponse = await upload('Uploaded text document', 'portfolio.txt');
    assert.equal(textResponse.status, 200);
    assert.deepEqual(await textResponse.json(), { count: 1 });
    assert.equal(upserted[0].metadata.text, 'Uploaded text document');
    assert.equal(upserted[0].metadata.source, 'portfolio.txt');
    assert.deepEqual(deleted, ['doc-9']);

    const pdfResponse = await upload(makePdf('Uploaded PDF document'), 'portfolio.pdf');
    assert.equal(pdfResponse.status, 200);
    assert.match(upserted[0].metadata.text, /Uploaded PDF document/);
    assert.equal(upserted[0].metadata.source, 'portfolio.pdf');

    const legacy = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
    assert.equal(legacy.status, 200);
    assert.equal(upserted[0].metadata.source, 'doc.md');

    const directory = await mkdtemp(join(tmpdir(), 'upload-doc-test-'));
    const file = join(directory, 'client.txt');
    await writeFile(file, 'Uploaded by the API script');
    t.after(async () => {
        await unlink(file);
        await rmdir(directory);
    });
    const script = new URL('../../Apis/upload-doc.js', import.meta.url);
    const { stdout } = await promisify(execFile)(process.execPath, [script.pathname, file], {
        env: { ...process.env, API_URL: url.slice(0, -'/uploadDoc'.length), SEED_JWT_TOKEN: token },
    });
    assert.deepEqual(JSON.parse(stdout), { count: 1 });
    assert.equal(upserted[0].metadata.text, 'Uploaded by the API script');
    assert.equal(upserted[0].metadata.source, 'client.txt');
});
