import express from 'express';
import OpenAI from 'openai';
import { ChatOpenAI } from '@langchain/openai';


import cors from 'cors';


const app = express();
const port = 3000;

app.get('/', (req, res) => {
    res.send('Hello World!');
});

app.get('/health', (req, res) => {
    res.send('Up and running');
});

app.use(express.json());
app.use(cors());

app.post('/chat', async (req, res) => {
    if (typeof req.body?.message !== 'string' || !req.body.message.trim()) {
        res.status(400).json({ error: 'message is required' });
        return;
    }

    // const openai = new OpenAI();
    // const response = await openai.responses.create({
    //     model: 'gpt-4.1-mini',
    //     input: req.body.message,
    // });
    // res.json(response);


    const model = new ChatOpenAI({
        model: 'gpt-4.1-mini',
        apiKey: process.env.OPENAI_API_KEY
    });

    const response = await model.invoke([
        { role: 'system', content: 'You are a helpful chat assistant.' },
        { role: 'user', content: req.body.message },
    ])
    res.json({ reply: response.content });

});


import { readFile } from 'node:fs/promises';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';

app.post('/seed', async (_req, res) => {
    const text = await readFile(new URL('../src/doc.md', import.meta.url), 'utf8');
    const splitter = new RecursiveCharacterTextSplitter({
        chunkSize: 500,
        chunkOverlap: 100,
    });

    const chunks = await splitter.splitText(text);
    res.json({ count: chunks.length, chunks });
});



app.listen(port, () => {
    console.log(`Server is running at http://localhost:${port}`);
});