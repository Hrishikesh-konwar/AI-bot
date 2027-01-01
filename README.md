# AI-bot

## Roadmap
https://docs.google.com/document/d/1QFlkKf2WqUJthtW9tI4VHdfkamsQCWxfxVCdZY1Uv3M/edit?tab=t.0

Build a portfolio chatbot using retrieval-augmented generation (RAG):

1. **Prepare content:** Split the portfolio document into overlapping chunks.
2. **Generate embeddings:** Use OpenAI's `text-embedding-3-small` model to
   embed document chunks; add question embeddings when retrieval is implemented.
3. **Store vectors:** Set up a Pinecone Starter index and store the chunk
   embeddings with their text and metadata.
4. **Retrieve and answer:** Search Pinecone for relevant chunks and supply
   them as context to the chat model when answering questions.
5. **Validate and deploy:** Test ingestion and retrieval, handle errors, and
   deploy the backend to Google Cloud Run with securely managed credentials.
   Monitor Pinecone, OpenAI, and GCP usage and costs.

Pinecone's free tier has usage limits and no uptime SLA. OpenAI and GCP usage
may incur separate charges.

## Source layout

`src/index.ts` starts the server. Routes, chat and seed operations, and shared
helpers live in `src/routes/index.ts`, `src/service/index.ts`,
and `src/helper/index.ts`, respectively. Redis cache implementation
remains in `src/semantic-cache.ts`; authentication and rate limiting are in
`src/middleware/index.ts`.

## Seed Pinecone

1. In the Pinecone console, create a dense index with **1536** dimensions and
   the **cosine** metric, supplying your own vectors.
2. Add the settings to `.env`:

   ```
   OPENAI_API_KEY=
   PINECONE_API_KEY=
   PINECONE_INDEX=
   SEED_API_TOKEN=
   SEED_JWT_SECRET=
   JWT_ISSUER=ai-bot
   JWT_AUDIENCE=ai-bot-seed
   JWT_SUBJECT=seed-client
   JWT_LIFETIME=3600
   REDIS_URL=redis://localhost:6379
   ```

   Set `SEED_API_TOKEN` to a long, random secret without whitespace. Set
   `SEED_JWT_SECRET` to a separate, randomly generated secret of at least
   32 bytes. Keep both server-side and use the same signing secret on all
   instances.

3. Run `npm run build && npm start`. Exchange the seed secret for a JWT:

   ```
   curl -X POST http://localhost:3000/getToken \
     -H 'Authorization: Bearer <SEED_API_TOKEN>'
   ```

   The response contains `token` and `expires_in` (3600 seconds). Use that JWT
   to seed the index with a PDF, UTF-8 text, or Markdown file:

   ```
   curl -X POST http://localhost:3000/uploadDoc \
     -H 'Authorization: Bearer <JWT>' \
     -F 'file=@/path/to/document.pdf'
   ```

   Alternatively, run `SEED_JWT_TOKEN=<JWT> node ../Apis/upload-doc.js /path/to/document.pdf`
   from the backend directory. Set `API_URL` to use a different server.

Uploads are limited to one file of 10 MiB. PDFs must contain extractable text;
scanned images and password-protected PDFs are not supported. The response
contains the number of chunks stored. Each record holds the vector, the chunk
text, and its source filename. An upload **replaces** the previously indexed
document and removes leftover chunks. For compatibility, a request without
multipart data still seeds `src/doc.md`. Missing or invalid tokens receive HTTP
401; missing seed authentication configuration receives HTTP 503. Use HTTPS for
both endpoints.
The JWT can be used by anyone who obtains it until it expires. The exchange
secret does not expire: if exposed, it can be used to obtain new JWTs, so never
put it in browser code or expose it to untrusted clients. Rotate a compromised
exchange secret and signing secret; rotating the signing secret invalidates all
outstanding JWTs. Restrict access to the token endpoint as appropriate.
`/getToken` permits one POST per client IP every five minutes, including
failed requests. Further attempts return HTTP 429 with a `Retry-After` header.
The limit is stored in memory: it resets on restart and is separate for each
server instance. Clients behind the same IP share a limit. The trusted-proxy
configuration below applies to this limit too.

## Chat

After seeding, ask a question:

```
curl -X POST http://localhost:3000/chat \
  -H 'Content-Type: application/json' \
  -d '{"message": "What AI experience is listed?"}'
```

The question is embedded, the five closest chunks are retrieved from Pinecone,
and the chat model answers using them as context. The reply is returned as
`reply`. Chat is limited to 10 POST requests per client IP in a 60-second
window, including invalid requests. Excess requests receive HTTP 429 and a
`Retry-After` header. Like the token limiter, this limit is in memory, resets
on restart, and is separate for each server instance.

Express does not trust forwarded IP headers by default. If deployed behind
trusted proxies, set `TRUST_PROXY_HOPS` to the exact number of trusted hops.
Only do this when direct access and shorter untrusted paths are blocked;
incorrect proxy configuration can allow clients to spoof their IP.

## Semantic cache

Use Redis with Redis Search and vector search support (for example Redis Stack).
`REDIS_URL` enables the semantic cache.

The cache checks the exact message first, then embeds it and looks for a cached
question with cosine similarity of at least 0.95. A hit returns the cached
`reply`; a miss runs the usual Pinecone and model calls. Cached entries expire
after 24 hours. Semantic similarity is not a guarantee of equivalent meaning:
check answer quality for your questions before relying on this threshold.

Cache entries are scoped to the Pinecone credentials and index. Use a dedicated,
access-controlled Redis instance: it stores user questions' embeddings and
model replies. Use Redis's `noeviction` policy so it cannot evict the seed lock
or the generation key. Cache-specific failures are logged and bypass the cache.
When Redis is configured,
seeding requires it to be available: caching is disabled during seeding and
previous answers are invalidated, including if seeding fails.

If the process crashes during seeding, the cache remains locked to prevent stale
answers. Keep chat traffic stopped and confirm no seed is running; then an
administrator can find the
`portfolio-cache:v1:*:seed-lock` key with `redis-cli --scan --pattern` and
delete that specific key with `redis-cli DEL`. Re-run seeding before resuming
traffic. All servers sharing a Pinecone index must use the same Redis instance
and Pinecone API key; otherwise their caches cannot invalidate each other.
Changes made to the index outside `/uploadDoc` are not automatically invalidated.

## Data and security

Seeding sends the portfolio document to OpenAI and Pinecone and may incur
charges. Review its contents first and keep the seed token secure.