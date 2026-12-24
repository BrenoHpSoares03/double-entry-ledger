import { KafkaPublishedBlocks } from './adapters/kafka/published-blocks.ts';
import { TOPICS } from './adapters/kafka/topics.ts';
import { PostgresChainReader } from './adapters/postgres/chain-reader.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { verifyChain } from './application/chain.ts';
import { verifyConfig } from './config.ts';

const { databaseUrl, databaseCa, kafka } = verifyConfig();
const pool = createPool(databaseUrl, { ca: databaseCa, max: 1, statementTimeoutMs: 0 });
try {
  const published = kafka && new KafkaPublishedBlocks(kafka, TOPICS.BlockSealed);
  const { blocks, transfers, waiting, unpublished, problem } = await verifyChain(
    new PostgresChainReader(pool),
    { published },
  );
  console.log(
    `${blocks} blocks with ${transfers} transfers are intact. ${waiting} transfers wait for a block.`,
  );
  if (unpublished) console.log(`${unpublished} of the blocks are too new to be published.`);
  if (!kafka) console.log('Without KAFKA_BROKERS, the hashes were not compared with the published ones.');
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
