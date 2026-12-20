import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { PrismaClient } from '../../../micro-messenger-service/src/core/prisma/client';
import type { MessengerPrismaService } from '../../../micro-messenger-service/src/core/prisma/prisma.service';
import { PrismaMessengerRepository } from '../../../micro-messenger-service/src/modules/messenger/infrastructure/messenger.repository';
import type { PrismaService } from '../../src/core/prisma/prisma.service';

type Statement = { database: string; query: string; calls: number };

export async function resetSql(prisma: PrismaService): Promise<void> {
  await prisma.$queryRaw`SELECT pg_stat_statements_reset()::text`;
}

export async function measureSql(input: { prisma: PrismaService; label: string }): Promise<void> {
  const statements = await input.prisma.$queryRaw<Statement[]>`
    SELECT database.datname AS "database", statement.query, statement.calls::int AS calls
    FROM pg_stat_statements statement JOIN pg_database database ON database.oid = statement.dbid
    WHERE database.datname IN ('postgres', 'messenger_fixture')
      AND statement.query NOT ILIKE '%pg_stat_statements%'
    ORDER BY database.datname, statement.query
  `;
  const counts = Object.fromEntries(
    ['postgres', 'messenger_fixture'].map((database) => {
      const commands: Record<string, number> = {};
      const relevant = statements.filter((statement) => statement.database === database);
      for (const statement of relevant) {
        const command = statement.query.trim().split(/\s+/)[0].toUpperCase();
        commands[command] = (commands[command] ?? 0) + statement.calls;
      }
      return [
        database,
        {
          commands,
          total: relevant.reduce((sum, statement) => sum + statement.calls, 0),
          forms: relevant.map((statement) => ({
            calls: statement.calls,
            query: statement.query.replace(/\s+/g, ' ').trim().slice(0, 100),
          })),
        },
      ];
    }),
  );
  console.log('MESSENGER_SQL ' + JSON.stringify({ label: input.label, ...counts }));
}

type PlanNode = {
  'Node Type': string;
  'Index Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  Plans?: PlanNode[];
};
type QueryPlan = {
  Plan: PlanNode;
  'Planning Time': number;
  'Execution Time': number;
  Planning?: { 'Shared Hit Blocks': number; 'Shared Read Blocks': number };
};

function planNodes(node: PlanNode): object[] {
  return [
    {
      type: node['Node Type'],
      index: node['Index Name'],
      rows: node['Actual Rows'],
      loops: node['Actual Loops'],
      removed: node['Rows Removed by Filter'],
      hit: node['Shared Hit Blocks'],
      read: node['Shared Read Blocks'],
    },
    ...(node.Plans ?? []).flatMap(planNodes),
  ];
}

export async function explainMessengerQueries(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const logged = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
    log: [{ emit: 'event', level: 'query' }],
  });
  const queries: { query: string; params: string }[] = [];
  logged.$on('query', (query) => queries.push({ query: query.query, params: query.params }));
  const repository = new PrismaMessengerRepository(logged as unknown as MessengerPrismaService);
  const viewer = 'm-audit-viewer';
  try {
    // 2,000 unrelated/active/empty conversations; one hot history of 1,000 messages.
    await client.query(`INSERT INTO "Conversation" ("id", "participantAId", "participantBId", "lastActivityAt", "lastSeq", "createdAt")
      SELECT md5('stage4-' || n)::uuid,
        CASE WHEN n <= 60 THEN 'a-audit-' || n WHEN n <= 120 THEN 'm-audit-viewer' ELSE 'b-audit-' || n END,
        CASE WHEN n <= 60 THEN 'm-audit-viewer' WHEN n <= 120 THEN 'z-audit-' || n ELSE 'y-audit-' || n END,
        '2026-12-19T12:00:00Z'::timestamptz - (n % 30) * interval '1 sec',
        CASE WHEN n = 1 THEN 1000 WHEN n % 10 = 0 THEN 0 ELSE 4 END,
        '2026-12-18T12:00:00Z'::timestamptz
      FROM generate_series(1, 2000) n`);
    await client.query(`INSERT INTO "Message" ("id", "conversationId", "senderId", "clientMessageId", "seq", "text", "createdAt")
      SELECT gen_random_uuid(), conversation."id", CASE WHEN seq % 2 = 0 THEN conversation."participantAId" ELSE conversation."participantBId" END,
        gen_random_uuid(), seq, 'synthetic stage4 message', conversation."lastActivityAt" - (conversation."lastSeq" - seq) * interval '1 millisecond'
      FROM "Conversation" conversation CROSS JOIN LATERAL generate_series(1, conversation."lastSeq") seq
      WHERE conversation."participantAId" LIKE 'a-audit-%' OR conversation."participantAId" LIKE 'b-audit-%' OR conversation."participantAId" = 'm-audit-viewer'`);
    await client.query('ANALYZE "Conversation"');
    await client.query('ANALYZE "Message"');
    const counts = await client.query(
      `SELECT (SELECT count(*)::int FROM "Conversation") AS conversations, (SELECT count(*)::int FROM "Message") AS messages, (SELECT count(*)::int FROM "Conversation" WHERE "lastSeq" = 0) AS empty, (SELECT count(*)::int FROM "Conversation" WHERE ("participantAId" = 'm-audit-viewer' OR "participantBId" = 'm-audit-viewer') AND "lastSeq" > 0) AS active_viewer`,
    );
    console.log('MESSENGER_DATA ' + JSON.stringify(counts.rows[0]));

    const explain = async (label: string): Promise<void> => {
      for (const [index, statement] of queries.splice(0).entries()) {
        // Prisma's query event records the actual driver SQL and bound parameters.
        const params = JSON.parse(statement.params) as unknown[];
        const result = await client.query<{ 'QUERY PLAN': QueryPlan[] }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.query}`,
          params,
        );
        const plan = result.rows[0]['QUERY PLAN'][0] as QueryPlan;
        console.log(
          'MESSENGER_PLAN ' +
            JSON.stringify({
              label,
              statement: index + 1,
              executionMs: plan['Execution Time'],
              planningMs: plan['Planning Time'],
              planning: plan.Planning,
              nodes: planNodes(plan.Plan),
            }),
        );
      }
    };
    const first = await repository.list({ actorId: viewer, pageSize: 20 });
    await explain('list-active-first');
    const last = first[19];
    await repository.list({
      actorId: viewer,
      pageSize: 20,
      after: { id: last.id, lastActivityAt: new Date(last.lastActivityAt) },
    });
    await explain('list-active-next');
    await repository.list({ actorId: 'b-audit-121', pageSize: 20 });
    await explain('list-rare-first');
    const hot = await client.query<{ id: string }>("SELECT md5('stage4-1')::uuid::text AS id");
    const conversationId = hot.rows[0].id;
    await repository.history({ actorId: viewer, conversationId, pageSize: 20 });
    await explain('history-latest');
    await repository.history({ actorId: viewer, conversationId, pageSize: 20, beforeSeq: '981' });
    await explain('history-before');
    await repository.history({
      actorId: viewer,
      conversationId,
      pageSize: 20,
      afterSeq: '500',
      throughSeq: '1000',
    });
    await explain('history-catch-up');
  } finally {
    await logged.$disconnect();
    await client.end();
  }
}
