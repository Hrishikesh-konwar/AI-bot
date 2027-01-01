import express from 'express';
import cors from 'cors';
import { PineconeConfigurationError } from '../helper/index.js';
import { createRateLimiter, issueSeedToken, seedAuth, seedTokenAuth } from '../middleware/index.js';
import { chat, seed } from '../service/index.js';

const routes = express.Router();

routes.post('/getToken', createRateLimiter({ limit: 1, windowMs: 300_000 }), seedTokenAuth, issueSeedToken);

routes.use(express.json());

routes.get('/', (_req, res) => {
    res.send('Hello World!');
});

routes.get('/health', (_req, res) => {
    res.send('Up and running');
});

routes.use(cors());

routes.post('/chat', createRateLimiter({ limit: 10, windowMs: 60_000 }), async (req, res) => {
    if (typeof req.body?.message !== 'string' || !req.body.message.trim()) {
        res.status(400).json({ error: 'message is required' });
        return;
    }

    res.json({ reply: await chat(req.body.message) });
});

routes.post('/uploadDoc', seedAuth, async (_req, res) => {
    res.json({ count: await seed() });
});

routes.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof PineconeConfigurationError) {
        res.status(500).json({ error: error.message });
        return;
    }
    next(error);
});

export default routes;
