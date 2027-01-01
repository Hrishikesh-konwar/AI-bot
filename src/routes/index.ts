import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { DocumentUploadError, readDocument } from '../helper/document.js';
import { PineconeConfigurationError } from '../helper/index.js';
import { createRateLimiter, issueSeedToken, seedAuth, seedTokenAuth } from '../middleware/index.js';
import { chat, seed } from '../service/index.js';

const routes = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 + 1, files: 1 } });

routes.post('/getToken', /*createRateLimiter({ limit: 1, windowMs: 300_000 }),*/ seedTokenAuth, issueSeedToken);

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

routes.post('/uploadDoc', seedAuth, upload.single('file'), async (req, res) => {
    if (req.is('multipart/form-data') && !req.file) {
        res.status(400).json({ error: 'A file is required' });
        return;
    }
    if (req.file && req.file.size > 10 * 1024 * 1024) {
        res.status(413).json({ error: 'File too large' });
        return;
    }
    const document = req.file ? await readDocument(req.file) : undefined;
    const response = await seed(document);
    res.json({ count: response });
});

routes.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof DocumentUploadError) {
        res.status(400).json({ error: error.message });
        return;
    }
    if (error instanceof multer.MulterError) {
        res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: error.message });
        return;
    }
    if (error instanceof PineconeConfigurationError) {
        res.status(500).json({ error: error.message });
        return;
    }
    next(error);
});

export default routes;
