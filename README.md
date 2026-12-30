# AI-bot

## Roadmap

Build a portfolio chatbot using retrieval-augmented generation (RAG):

1. **Prepare content:** Split the portfolio document into overlapping chunks.
   The existing `/seed` endpoint currently returns chunks without storing them.
2. **Generate embeddings:** Use OpenAI's `text-embedding-3-small` model to
   embed document chunks and user questions.
3. **Store vectors:** Set up a Pinecone Starter index and store the chunk
   embeddings with their text and metadata.
4. **Retrieve and answer:** Search Pinecone for relevant chunks and supply
   them as context to the chat model when answering questions.
5. **Validate and deploy:** Test ingestion and retrieval, handle errors, and
   deploy the backend to Google Cloud Run with securely managed credentials.
   Monitor Pinecone, OpenAI, and GCP usage and costs.

Pinecone's free tier has usage limits and no uptime SLA. OpenAI and GCP usage
may incur separate charges.