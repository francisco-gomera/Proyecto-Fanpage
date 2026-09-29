import IORedis, { type RedisOptions } from 'ioredis';

export interface CreateRedisClientOptions extends RedisOptions {
  label?: string;
  enableLogging?: boolean;
}

export function createRedisClient(
  redisUrl: string,
  options: CreateRedisClientOptions = {},
): IORedis {
  const { label = 'Redis', enableLogging = true, ...redisOptions } = options;
  const url = new URL(redisUrl);

  const client = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: options.lazyConnect ?? false,
    ...redisOptions,
    ...(url.protocol === 'rediss:'
      ? {
          tls: {
            servername: url.hostname,
            ...redisOptions.tls,
          },
        }
      : {}),
  });

  if (enableLogging) {
    client.on('error', (err) => {
      console.warn(`[${label}] connection error:`, err.message);
    });

    client.on('ready', () => {
      console.log(`[${label}] connection ready`);
    });

    client.on('reconnecting', () => {
      console.warn(`[${label}] reconnecting`);
    });
  }

  return client;
}
