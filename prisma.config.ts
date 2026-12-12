import { defineConfig, env } from 'prisma/config'
import dotenv from 'dotenv'

// Load .env.dev for dev/CLI usage (migrate, db seed, studio) so hand-run
// prisma commands never point at the prod DB by accident. Production uses
// .env (see the header in .env); deploys set variables directly and env vars
// always win over both files (dotenv never overrides already-set variables).
// An explicit DOTENV_CONFIG_PATH overrides the default below.
dotenv.config({
    path:
        process.env.DOTENV_CONFIG_PATH ??
        (process.env.NODE_ENV === 'production' ? '.env' : '.env.dev'),
})

export default defineConfig({
    schema: 'prisma/schema.prisma',
    migrations: {
        path: 'prisma/migrations',
        seed: 'tsx prisma/seed.ts',
    },
    datasource: {
        url: (process.env.DIRECT_URL ?? process.env.DATABASE_URL)!,
    },
})