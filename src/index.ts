import express from 'express';
import routes from './routes/index.js';
import dotenv from 'dotenv';



const app = express();
const port = 3000;

dotenv.config();

if (process.env.TRUST_PROXY_HOPS) {
    const hops = Number(process.env.TRUST_PROXY_HOPS);
    if (!/^[1-9]\d*$/.test(process.env.TRUST_PROXY_HOPS) || !Number.isSafeInteger(hops)) {
        throw new Error('TRUST_PROXY_HOPS must be a positive integer');
    }
    app.set('trust proxy', hops);
}

app.use(routes);

app.listen(port, () => {
    console.log(`Server is running at http://localhost:${port}`);
});
