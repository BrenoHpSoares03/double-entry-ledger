import { KafkaPublishedBlocks } from './adapters/kafka/published-blocks.ts';
import { TOPICS } from './adapters/kafka/topics.ts';
import { PostgresChainReader } from './adapters/postgres/chain-reader.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { verifyChain } from './application/chain.ts';
import { verifyConfig } from './config.ts';

const { databaseUrl, brokers } = verifyConfig();
const pool = createPool(databaseUrl, { max: 1, statementTimeoutMs: 0 });
try {
  const published = brokers && new KafkaPublishedBlocks(brokers, TOPICS.BlockSealed);
  const { blocks, transfers, waiting, problem } = await verifyChain(new PostgresChainReader(pool), published);
  console.log(
    `${blocks} blocks with ${transfers} transfers are intact. ${waiting} transfers wait for a block.`,
  );
  if (!brokers) console.log('Without KAFKA_BROKERS, the hashes were not compared with the published ones.');
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
