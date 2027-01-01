import { createClient } from 'redis';

export type RedisSend = (command: (string | Buffer)[]) => Promise<unknown>;

export function createRedisSender(url: string): RedisSend {
    let client: ReturnType<typeof createClient> | undefined;
    let connecting: Promise<ReturnType<typeof createClient>> | undefined;

    return async (command) => {
        if (!client?.isOpen) {
            connecting ??= (async () => {
                const next = createClient({
                    url,
                    socket: { connectTimeout: 1000, reconnectStrategy: false },
                    disableOfflineQueue: true,
                });
                next.on('error', (error) => console.error('Redis error:', error.message));
                await next.connect();
                client = next;
                return next;
            })().finally(() => { connecting = undefined; });
            await connecting;
        }
        if (!client?.isReady) throw new Error('Redis is not ready');
        return client.sendCommand(command, { abortSignal: AbortSignal.timeout(2000) });
    };
}
