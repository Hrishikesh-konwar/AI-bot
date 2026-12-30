# AI-bot

## Roadmap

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

## Seed Pinecone

1. In the Pinecone console, create a dense index with **1536** dimensions and
   the **cosine** metric, supplying your own vectors.
2. Add the settings to `.env`:

   ```
   OPENAI_API_KEY=
   PINECONE_API_KEY=
   PINECONE_INDEX=
   ```

3. Run `npm run build && npm start`, then `curl -X POST http://localhost:3000/seed`.

The response contains the number of chunks stored. Each record holds the vector,
the chunk text, and its source. Re-seeding overwrites existing records and
removes leftover ones.

## Chat

After seeding, ask a question:

```
curl -X POST http://localhost:3000/chat \
  -H 'Content-Type: application/json' \
  -d '{"message": "What AI experience is listed?"}'
```

The question is embedded, the five closest chunks are retrieved from Pinecone,
and the chat model answers using them as context. The reply is returned as
`reply`.

## Data and security

Seeding sends the portfolio document to OpenAI and Pinecone and may incur
charges. Review its contents first, and protect this endpoint before deploying
the server publicly.